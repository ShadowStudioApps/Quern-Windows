// Pure, unit-testable skip segment resolution, chapter classification (EN + AR),
// IntroDB parsing/borrowing helpers, and per-series local skip memory.
// Mirrors Android: MkvChapterReader.kt, IntroDbClient.kt, SeriesSkipStore.kt, SkipSegmentPolicy.kt.

export type ChapterSegmentKind = "RECAP" | "INTRO" | "OUTRO";
export type PlayerSegmentLabel = "RECAP" | "INTRO" | "CREDITS" | "MAIN";

export interface MediaChapter {
  startMs: number;
  endMs: number | null;
  title: string | null;
}

export interface DetectedSkipSegments {
  recapStartMs: number | null;
  recapEndMs: number | null;
  introStartMs: number | null;
  introEndMs: number | null;
  outroStartMs: number | null;
  outroEndMs: number | null;
  isFallbackOutro: boolean;
  noRecap: boolean;
  noIntro: boolean;
  noOutro: boolean;
}

export interface SeriesSkipTimings {
  recapStartMs?: number | null;
  recapEndMs?: number | null;
  introStartMs?: number | null;
  introEndMs?: number | null;
  outroFromEndMs?: number | null;
}

export interface SegmentDisplay {
  customChapterName: string | null;
  label: PlayerSegmentLabel | null;
}

export const EMPTY_SKIP_SEGMENTS: DetectedSkipSegments = {
  recapStartMs: null,
  recapEndMs: null,
  introStartMs: null,
  introEndMs: null,
  outroStartMs: null,
  outroEndMs: null,
  isFallbackOutro: false,
  noRecap: false,
  noIntro: false,
  noOutro: false,
};

const SEEK_EOF_GUARD_MS = 2_000;
const FALLBACK_OUTRO_MIN_DURATION_MS = 10 * 60 * 1_000;
const FALLBACK_OUTRO_LEAD_MS = 45_000;
const FALLBACK_OUTRO_RATIO = 0.95;
const SERIES_INTRO_MAX_END_RATIO = 0.2;
const MAX_CHAPTER_LABEL_CHARS = 24;
const SIBLING_TOLERANCE_MS = 3_000;
const MAX_SERIES_SKIP_ENTRIES = 200;

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/g;
const OP_WORD_RE = /(?:^|[\s\-:_(\[])op(?:$|[\s\-:_)\]\d])/i;
const ED_WORD_RE = /(?:^|[\s\-:_(\[])ed(?:$|[\s\-:_)\]\d])/i;
const GENERIC_CHAPTER_NAME_RE =
  /^(?:chapter|ch\.?|part|scene|track|title|فصل|الفصل)?\s*\d+(?:\s*[:.\-]\s*\d+)*$/i;
const SEASON_EPISODE_COLON_RE = /:(\d+):(\d+)$/;
const SEASON_EPISODE_LABEL_RE =
  /(?:^|[^a-zA-Z0-9])S0*(\d+)\s*[.\-_ ]?\s*E0*(\d+)(?:$|[^a-zA-Z0-9])/i;
const IMDB_ID_RE = /\b(tt\d{5,})\b/i;

export function normalizeArabic(text: string): string {
  const stripped = text.replace(ARABIC_DIACRITICS_RE, "");
  let out = "";
  for (const ch of stripped) {
    switch (ch) {
      case "أ":
      case "إ":
      case "آ":
      case "ٱ":
        out += "ا";
        break;
      case "ة":
        out += "ه";
        break;
      case "ى":
        out += "ي";
        break;
      case "ؤ":
        out += "و";
        break;
      case "ئ":
        out += "ي";
        break;
      default:
        out += ch.toLowerCase();
        break;
    }
  }
  return out.trim();
}

export function extractImdbId(...candidates: Array<string | null | undefined>): string | null {
  for (const raw of candidates) {
    if (!raw) continue;
    const m = IMDB_ID_RE.exec(raw.trim());
    if (m) return m[1].toLowerCase();
  }
  return null;
}

export function parseSeasonEpisode(
  episodeId: string | null | undefined,
  contentId: string,
  subtitle?: string | null
): { season: number; episode: number } | null {
  const idCandidates = [episodeId, contentId].filter(
    (s): s is string => typeof s === "string" && s.trim().length > 0
  );
  for (const raw of idCandidates) {
    const m = SEASON_EPISODE_COLON_RE.exec(raw.trim());
    if (m) {
      const s = Number.parseInt(m[1], 10);
      const e = Number.parseInt(m[2], 10);
      if (s > 0 && e > 0) return { season: s, episode: e };
    }
  }
  const labelCandidates =
    subtitle && subtitle.trim().length > 0
      ? [...idCandidates, subtitle]
      : idCandidates;
  for (const raw of labelCandidates) {
    const m = SEASON_EPISODE_LABEL_RE.exec(raw);
    if (m) {
      const s = Number.parseInt(m[1], 10);
      const e = Number.parseInt(m[2], 10);
      if (s > 0 && e > 0) return { season: s, episode: e };
    }
  }
  return null;
}

export function classifyChapterTitle(rawTitle: string | null | undefined): ChapterSegmentKind | null {
  const lower = rawTitle?.trim().toLowerCase();
  if (!lower) return null;
  const arNorm = normalizeArabic(lower);
  if (
    lower.includes("recap") ||
    lower.includes("previously") ||
    lower.includes("summary") ||
    arNorm.includes("ملخص")
  ) {
    return "RECAP";
  }
  if (
    arNorm.includes("شاره البدايه") ||
    arNorm.includes("تتر البدايه") ||
    arNorm.includes("مقدمه")
  ) {
    return "INTRO";
  }
  if (arNorm.includes("شاره النهايه") || arNorm.includes("تتر النهايه")) {
    return "OUTRO";
  }
  // A bare "شارة" / "تتر" is the opening theme in Arabic releases.
  if (arNorm.includes("شاره") || arNorm.includes("تتر")) {
    return "INTRO";
  }
  if (
    lower.includes("intro") ||
    lower.includes("opening") ||
    lower.includes("title sequence") ||
    lower.includes("theme song") ||
    OP_WORD_RE.test(lower)
  ) {
    return "INTRO";
  }
  if (
    lower.includes("outro") ||
    lower.includes("credits") ||
    lower.includes("ending") ||
    lower.includes("preview") ||
    ED_WORD_RE.test(lower)
  ) {
    return "OUTRO";
  }
  return null;
}

export function normalizeChapters(chapters: MediaChapter[]): MediaChapter[] {
  const sorted = chapters
    .filter((ch) => Number.isFinite(ch.startMs) && ch.startMs >= 0)
    .slice()
    .sort((a, b) => a.startMs - b.startMs);
  return sorted.map((ch, idx) => {
    const nextStart = sorted[idx + 1]?.startMs ?? null;
    const endMs =
      ch.endMs != null && ch.endMs > ch.startMs
        ? ch.endMs
        : nextStart != null && nextStart > ch.startMs
        ? nextStart
        : null;
    return {
      startMs: ch.startMs,
      endMs,
      title: ch.title?.trim() ? ch.title.trim() : null,
    };
  });
}

export function classifyChaptersToSegments(chapters: MediaChapter[]): DetectedSkipSegments | null {
  let recapStartMs: number | null = null;
  let recapEndMs: number | null = null;
  let introStartMs: number | null = null;
  let introEndMs: number | null = null;
  let outroStartMs: number | null = null;
  let outroEndMs: number | null = null;

  for (const ch of normalizeChapters(chapters)) {
    const kind = classifyChapterTitle(ch.title);
    if (kind === "RECAP") {
      if (recapStartMs === null && ch.endMs !== null && ch.endMs > ch.startMs) {
        recapStartMs = ch.startMs;
        recapEndMs = ch.endMs;
      }
    } else if (kind === "INTRO") {
      if (introStartMs === null && ch.endMs !== null && ch.endMs > ch.startMs) {
        introStartMs = ch.startMs;
        introEndMs = ch.endMs;
      }
    } else if (kind === "OUTRO") {
      if (outroStartMs === null && (ch.endMs === null || ch.endMs > ch.startMs)) {
        outroStartMs = ch.startMs;
        outroEndMs = ch.endMs;
      }
    }
  }

  if (recapStartMs === null && introStartMs === null && outroStartMs === null) {
    return null;
  }
  return {
    recapStartMs,
    recapEndMs,
    introStartMs,
    introEndMs,
    outroStartMs,
    outroEndMs,
    isFallbackOutro: false,
    noRecap: false,
    noIntro: false,
    noOutro: false,
  };
}

export function siblingEpisodeCandidates(episode: number): number[] {
  if (episode <= 0) return [];
  const out: number[] = [];
  const push = (n: number) => {
    if (out.length < 3 && !out.includes(n)) out.push(n);
  };
  if (episode > 1) push(episode - 1);
  push(episode + 1);
  if (episode !== 1) push(1);
  let extra = episode + 2;
  while (out.length < 2) {
    push(extra++);
  }
  return out.slice(0, 3);
}

export function computeBorrowedIntro(
  intros: Array<[number, number]>
): [number, number] | null {
  const valid = intros.filter(([s, e]) => s >= 0 && e > s);
  if (valid.length < 2) return null;

  let bestCluster: Array<[number, number]> = [];
  for (const anchor of valid) {
    const cluster = valid.filter(
      ([s, e]) =>
        Math.abs(s - anchor[0]) <= SIBLING_TOLERANCE_MS &&
        Math.abs(e - anchor[1]) <= SIBLING_TOLERANCE_MS
    );
    if (cluster.length >= 2) {
      const minS = Math.min(...cluster.map((p) => p[0]));
      const maxS = Math.max(...cluster.map((p) => p[0]));
      const minE = Math.min(...cluster.map((p) => p[1]));
      const maxE = Math.max(...cluster.map((p) => p[1]));
      if (
        maxS - minS <= SIBLING_TOLERANCE_MS &&
        maxE - minE <= SIBLING_TOLERANCE_MS &&
        cluster.length > bestCluster.length
      ) {
        bestCluster = cluster;
      }
    }
  }
  if (bestCluster.length < 2) {
    for (let i = 0; i < valid.length; i++) {
      for (let j = i + 1; j < valid.length; j++) {
        const a = valid[i];
        const b = valid[j];
        if (
          Math.abs(a[0] - b[0]) <= SIBLING_TOLERANCE_MS &&
          Math.abs(a[1] - b[1]) <= SIBLING_TOLERANCE_MS
        ) {
          bestCluster = [a, b];
          break;
        }
      }
      if (bestCluster.length >= 2) break;
    }
  }
  if (bestCluster.length < 2) return null;
  const starts = bestCluster.map((p) => p[0]).sort((a, b) => a - b);
  const ends = bestCluster.map((p) => p[1]).sort((a, b) => a - b);
  const median = (arr: number[]) => {
    const mid = Math.floor(arr.length / 2);
    return arr.length % 2 === 1 ? arr[mid] : Math.floor((arr[mid - 1] + arr[mid]) / 2);
  };
  const ms = median(starts);
  const me = median(ends);
  return ms >= 0 && me > ms ? [ms, me] : null;
}

export function fallbackOutroWindow(
  mediaType: string,
  durationMs: number,
  hasNextEpisode: boolean
): [number, number] | null {
  if (
    mediaType.toLowerCase() === "movie" ||
    !hasNextEpisode ||
    durationMs < FALLBACK_OUTRO_MIN_DURATION_MS
  ) {
    return null;
  }
  const startMs = Math.max(
    0,
    Math.min(
      durationMs - 1,
      Math.min(durationMs - FALLBACK_OUTRO_LEAD_MS, Math.floor(durationMs * FALLBACK_OUTRO_RATIO))
    )
  );
  return [startMs, durationMs];
}

export function canMarkManualIntroPosition(positionMs: number, durationMs: number): boolean {
  return (
    positionMs >= 0 &&
    durationMs > SEEK_EOF_GUARD_MS &&
    positionMs <= durationMs - SEEK_EOF_GUARD_MS
  );
}

export function canMarkManualIntroEnd(
  startMs: number | null | undefined,
  endMs: number | null | undefined,
  durationMs: number
): boolean {
  return (
    startMs != null &&
    startMs >= 0 &&
    endMs != null &&
    endMs > startMs &&
    canMarkManualIntroPosition(endMs, durationMs)
  );
}

export function isValidSeriesIntroMark(
  startMs: number | null | undefined,
  endMs: number | null | undefined,
  durationMs: number
): boolean {
  if (startMs == null || endMs == null || startMs < 0 || endMs <= startMs || durationMs <= 0) {
    return false;
  }
  const maxAllowedEndMs = Math.floor(durationMs * SERIES_INTRO_MAX_END_RATIO);
  return endMs <= maxAllowedEndMs && canMarkManualIntroPosition(endMs, durationMs);
}

function firstValidRange(
  candidates: Array<[number | null | undefined, number | null | undefined]>,
  durationMs: number
): [number, number] | null {
  for (const [rawStart, rawEnd] of candidates) {
    if (rawStart == null || rawStart < 0 || rawEnd == null || rawEnd <= rawStart) continue;
    if (durationMs > 0) {
      if (rawStart >= durationMs) continue;
      const clampedEnd = Math.min(rawEnd, durationMs);
      if (clampedEnd <= rawStart) continue;
      return [rawStart, clampedEnd];
    }
    return [rawStart, rawEnd];
  }
  return null;
}

function firstValidOutro(
  candidates: Array<[number | null | undefined, number | null | undefined]>,
  durationMs: number
): [number, number | null] | null {
  for (const [rawStart, rawEnd] of candidates) {
    if (rawStart == null || rawStart < 0) continue;
    if (durationMs > 0 && rawStart >= durationMs) continue;
    const validEnd =
      rawEnd != null && rawEnd > rawStart
        ? durationMs > 0
          ? Math.min(rawEnd, durationMs) > rawStart
            ? Math.min(rawEnd, durationMs)
            : null
          : rawEnd
        : null;
    return [rawStart, validEnd];
  }
  return null;
}

export function resolveEffectiveSegments(params: {
  requestIntroStartMs?: number | null;
  requestIntroEndMs?: number | null;
  requestOutroStartMs?: number | null;
  requestOutroEndMs?: number | null;
  chapterSegments: DetectedSkipSegments | null;
  introDbSegments: DetectedSkipSegments | null;
  mediaType: string;
  durationMs: number;
  episodeIntroTimings?: SeriesSkipTimings | null;
  seriesIntroTimings?: SeriesSkipTimings | null;
  hasNextEpisode?: boolean;
}): DetectedSkipSegments {
  const {
    requestIntroStartMs = null,
    requestIntroEndMs = null,
    requestOutroStartMs = null,
    requestOutroEndMs = null,
    chapterSegments,
    introDbSegments,
    mediaType,
    durationMs,
    episodeIntroTimings = null,
    seriesIntroTimings = null,
    hasNextEpisode = false,
  } = params;

  const isSeries = mediaType.toLowerCase() !== "movie";
  const suppressRecap = Boolean(introDbSegments?.noRecap);
  const suppressIntro = Boolean(introDbSegments?.noIntro);
  const suppressOutro = Boolean(introDbSegments?.noOutro);

  const recap = firstValidRange(
    [
      [chapterSegments?.recapStartMs, chapterSegments?.recapEndMs],
      suppressRecap ? [null, null] : [introDbSegments?.recapStartMs, introDbSegments?.recapEndMs],
    ],
    durationMs
  );

  const savedManualIntro: [number, number] | null =
    isSeries &&
    episodeIntroTimings &&
    canMarkManualIntroEnd(
      episodeIntroTimings.introStartMs,
      episodeIntroTimings.introEndMs,
      durationMs
    )
      ? [episodeIntroTimings.introStartMs!, episodeIntroTimings.introEndMs!]
      : isSeries &&
        seriesIntroTimings &&
        isValidSeriesIntroMark(
          seriesIntroTimings.introStartMs,
          seriesIntroTimings.introEndMs,
          durationMs
        )
      ? [seriesIntroTimings.introStartMs!, seriesIntroTimings.introEndMs!]
      : null;

  const intro =
    savedManualIntro ??
    firstValidRange(
      [
        [chapterSegments?.introStartMs, chapterSegments?.introEndMs],
        [requestIntroStartMs, requestIntroEndMs],
        suppressIntro ? [null, null] : [introDbSegments?.introStartMs, introDbSegments?.introEndMs],
      ],
      durationMs
    );

  const realOutro = firstValidOutro(
    [
      [chapterSegments?.outroStartMs, chapterSegments?.outroEndMs],
      [requestOutroStartMs, requestOutroEndMs],
      suppressOutro ? [null, null] : [introDbSegments?.outroStartMs, introDbSegments?.outroEndMs],
    ],
    durationMs
  );
  const fallbackOutro =
    realOutro === null && !suppressOutro
      ? fallbackOutroWindow(mediaType, durationMs, hasNextEpisode)
      : null;
  const outro = realOutro ?? (fallbackOutro ? [fallbackOutro[0], fallbackOutro[1]] : null);

  return {
    recapStartMs: recap?.[0] ?? null,
    recapEndMs: recap?.[1] ?? null,
    introStartMs: intro?.[0] ?? null,
    introEndMs: intro?.[1] ?? null,
    outroStartMs: outro?.[0] ?? null,
    outroEndMs: outro?.[1] ?? null,
    isFallbackOutro: realOutro === null && fallbackOutro !== null,
    noRecap: suppressRecap,
    noIntro: suppressIntro,
    noOutro: suppressOutro,
  };
}

export function isGenericChapterName(rawTitle: string | null | undefined): boolean {
  const trimmed = rawTitle?.trim();
  if (!trimmed) return true;
  return GENERIC_CHAPTER_NAME_RE.test(trimmed);
}

export function formatChapterDisplayName(rawTitle: string | null | undefined): string | null {
  const trimmed = rawTitle?.trim();
  if (!trimmed || isGenericChapterName(trimmed)) return null;
  return trimmed.length > MAX_CHAPTER_LABEL_CHARS
    ? trimmed.slice(0, MAX_CHAPTER_LABEL_CHARS).trimEnd()
    : trimmed;
}

export function hasRealSegments(segments: DetectedSkipSegments): boolean {
  const hasRecap =
    segments.recapStartMs != null &&
    segments.recapEndMs != null &&
    segments.recapEndMs > segments.recapStartMs;
  const hasIntro =
    segments.introStartMs != null &&
    segments.introEndMs != null &&
    segments.introEndMs > segments.introStartMs;
  const hasRealOutro =
    !segments.isFallbackOutro &&
    segments.outroStartMs != null &&
    (segments.outroEndMs == null || segments.outroEndMs > segments.outroStartMs);
  return hasRecap || hasIntro || hasRealOutro;
}

export function computeSegmentMarkerFractions(
  durationMs: number,
  segments: DetectedSkipSegments,
  chapters: MediaChapter[] = []
): number[] {
  if (durationMs <= 0) return [];
  const boundaries: number[] = [];
  if (
    segments.recapStartMs != null &&
    segments.recapEndMs != null &&
    segments.recapEndMs > segments.recapStartMs
  ) {
    boundaries.push(segments.recapEndMs);
  }
  if (
    segments.introStartMs != null &&
    segments.introEndMs != null &&
    segments.introEndMs > segments.introStartMs
  ) {
    boundaries.push(segments.introStartMs, segments.introEndMs);
  }
  if (
    !segments.isFallbackOutro &&
    segments.outroStartMs != null &&
    (segments.outroEndMs == null || segments.outroEndMs > segments.outroStartMs)
  ) {
    boundaries.push(segments.outroStartMs);
  }
  const hasNamedChapters = chapters.some((ch) => formatChapterDisplayName(ch.title) !== null);
  if (hasNamedChapters) {
    for (const ch of chapters) boundaries.push(ch.startMs);
  }
  const uniqueMs = Array.from(
    new Set(boundaries.filter((ms) => ms > 0 && ms < durationMs))
  ).sort((a, b) => a - b);
  return Array.from(new Set(uniqueMs.map((ms) => Math.max(0, Math.min(1, ms / durationMs)))));
}

export function isInRange(
  positionMs: number,
  startMs: number | null | undefined,
  endMs: number | null | undefined
): boolean {
  if (startMs == null || endMs == null || endMs <= startMs) return false;
  return positionMs >= startMs && positionMs <= endMs;
}

export function isInOutroWindow(
  positionMs: number,
  outroStartMs: number | null | undefined,
  outroEndMs: number | null | undefined
): boolean {
  if (outroStartMs == null) return false;
  if (outroEndMs != null && outroEndMs <= outroStartMs) return false;
  return positionMs >= outroStartMs && (outroEndMs == null || positionMs <= outroEndMs);
}

export function resolveSegmentLabel(
  positionMs: number,
  segments: DetectedSkipSegments
): PlayerSegmentLabel | null {
  if (!hasRealSegments(segments)) return null;
  if (isInRange(positionMs, segments.recapStartMs, segments.recapEndMs)) return "RECAP";
  if (isInRange(positionMs, segments.introStartMs, segments.introEndMs)) return "INTRO";
  if (!segments.isFallbackOutro && isInOutroWindow(positionMs, segments.outroStartMs, segments.outroEndMs)) {
    return "CREDITS";
  }
  return "MAIN";
}

export function resolveChapterOrSegmentDisplay(
  positionMs: number,
  segments: DetectedSkipSegments,
  chapters: MediaChapter[] = []
): SegmentDisplay | null {
  const norm = normalizeChapters(chapters);
  let current: MediaChapter | null = null;
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    const end = ch.endMs ?? norm[i + 1]?.startMs ?? null;
    if (positionMs >= ch.startMs && (end === null || positionMs < end)) {
      current = ch;
      break;
    }
  }
  const formatted = current ? formatChapterDisplayName(current.title) : null;
  if (formatted) return { customChapterName: formatted, label: null };
  const segLabel = resolveSegmentLabel(positionMs, segments);
  if (segLabel) return { customChapterName: null, label: segLabel };
  if (norm.some((ch) => formatChapterDisplayName(ch.title) !== null)) {
    return { customChapterName: null, label: "MAIN" };
  }
  return null;
}

export function computeSkipSeekTarget(markerEndMs: number, durationMs: number): number {
  const cleanEnd = Math.max(0, markerEndMs);
  return durationMs > SEEK_EOF_GUARD_MS
    ? Math.min(cleanEnd, durationMs - SEEK_EOF_GUARD_MS)
    : cleanEnd;
}

export function shouldShowSkipRecap(params: {
  skipIntroEnabled: boolean;
  isPlaying: boolean;
  recapDismissed: boolean;
  inRecapWindow: boolean;
  hasBlockingModal: boolean;
}): boolean {
  return (
    params.skipIntroEnabled &&
    params.isPlaying &&
    !params.recapDismissed &&
    params.inRecapWindow &&
    !params.hasBlockingModal
  );
}

export function shouldShowSkipIntro(params: {
  skipIntroEnabled: boolean;
  isPlaying: boolean;
  introDismissed: boolean;
  showingSkipRecap: boolean;
  inIntroWindow: boolean;
  hasBlockingModal: boolean;
}): boolean {
  return (
    params.skipIntroEnabled &&
    params.isPlaying &&
    !params.introDismissed &&
    !params.showingSkipRecap &&
    params.inIntroWindow &&
    !params.hasBlockingModal
  );
}

export function shouldShowSkipOutroCard(params: {
  hasNextEpisode: boolean;
  skipOutroEnabled: boolean;
  finishEpisodeAndStop: boolean;
  inOutroWindow: boolean;
  nextEpisodeCancelled: boolean;
  hasBlockingModal: boolean;
}): boolean {
  return (
    params.hasNextEpisode &&
    params.skipOutroEnabled &&
    !params.finishEpisodeAndStop &&
    params.inOutroWindow &&
    !params.nextEpisodeCancelled &&
    !params.hasBlockingModal
  );
}

export function shouldAutoTriggerNextEpisode(params: {
  showNextEpisodeCard: boolean;
  autoPlayNext: boolean;
  finishEpisodeAndStop: boolean;
  nextEpisodeCancelled: boolean;
  nextEpisodeTriggered: boolean;
  countdownRemaining: number;
}): boolean {
  return (
    params.showNextEpisodeCard &&
    params.autoPlayNext &&
    !params.finishEpisodeAndStop &&
    !params.nextEpisodeCancelled &&
    !params.nextEpisodeTriggered &&
    params.countdownRemaining <= 0
  );
}

// Local-only SeriesSkipStore helpers (capped at 200 entries, never synced)
export function seriesSkipStorageKey(seriesKey: string): string {
  return seriesKey.trim().toLowerCase();
}

export function episodeIntroStorageKey(episodeId: string): string {
  return `intro-episode/${episodeId.trim()}`.toLowerCase();
}

export function upsertSeriesSkipTimings(
  existing: Record<string, SeriesSkipTimings> | undefined,
  rawKey: string,
  timings: SeriesSkipTimings | null
): Record<string, SeriesSkipTimings> {
  const key = seriesSkipStorageKey(rawKey);
  if (!key) return { ...(existing ?? {}) };
  const next: Record<string, SeriesSkipTimings> = {};
  for (const [k, v] of Object.entries(existing ?? {})) {
    if (k !== key) next[k] = v;
  }
  const hasAny =
    timings &&
    (timings.recapStartMs != null ||
      timings.recapEndMs != null ||
      timings.introStartMs != null ||
      timings.introEndMs != null ||
      timings.outroFromEndMs != null);
  if (hasAny && timings) {
    next[key] = timings;
  }
  const keys = Object.keys(next);
  if (keys.length > MAX_SERIES_SKIP_ENTRIES) {
    for (const k of keys.slice(0, keys.length - MAX_SERIES_SKIP_ENTRIES)) {
      delete next[k];
    }
  }
  return next;
}
