import { SourceMemoryEntry, StreamSource } from "../model/state";

// Exact v1.12.0 constants from SourceStreamGuard.kt
export const FINISHED_PROGRESS_RATIO = 0.92;
export const MIN_RUNTIME_FOR_DURATION_CHECK_MINUTES = 20;
export const MIN_VALID_DURATION_RATIO = 0.25;
export const MIN_SUCCESS_PLAYBACK_MS = 60_000;
export const MIN_SUCCESS_RUNTIME_RATIO = 0.1;
export const MIN_SUCCESS_FLOOR_MS = 15_000;

const PLACEHOLDER_REGEX =
  /\b(?:sign[\s-]+in|log\s*in|not\s+configured|configure|expired|invalid|unauthorized|upgrade|subscribe|error|no\s+results)\b/i;

const META_HINT_REGEX =
  /\b(?:2160p|4k|uhd|1080p|720p|480p|remux|bluray|web-dl|webrip|hevc|x265|x264|hdr|dv|dolby|\d+(?:\.\d+)?\s*(?:gb|mb)|\.mkv|\.mp4|\.avi)\b/i;

export function hasStreamMetadata(src: StreamSource): boolean {
  if (src.sizeLabel && src.sizeLabel.trim().length > 0) return true;
  if (src.qualityBadge && src.qualityBadge.trim().length > 0) return true;
  if (src.filename && src.filename.trim().length > 0) return true;
  const combined = `${src.title} ${src.description}`;
  return META_HINT_REGEX.test(combined);
}

export function isTextPlaceholder(title: string, description = ""): boolean {
  return PLACEHOLDER_REGEX.test(`${title} ${description}`);
}

/**
 * Classifies and orders streams per Quern v1.12.0 SourceStreamGuard:
 * - Placeholder text or metadata-less streams (when siblings have metadata) are flagged `suspectPlaceholder = true`
 * - Suspect streams rank last; Play/Resume never picks them while a real stream exists
 * - Matching SourceMemory entry boosts the remembered addon/quality to the top of non-suspect streams
 */
export function guardAndSortStreams(
  streams: StreamSource[],
  remembered?: SourceMemoryEntry | null
): StreamSource[] {
  const anyHasMetadata = streams.some(hasStreamMetadata);

  const annotated = streams.map((src, idx) => {
    const textBad = isTextPlaceholder(src.title, src.description);
    const metaMissing = anyHasMetadata && !hasStreamMetadata(src);
    const suspect = textBad || metaMissing;
    return {
      src: { ...src, suspectPlaceholder: suspect },
      idx,
      memoryBoost:
        !suspect &&
        remembered &&
        !isTextPlaceholder(remembered.lastTitle) &&
        remembered.addonId === src.addonId &&
        (!remembered.qualityBadge || remembered.qualityBadge === src.qualityBadge)
          ? 1
          : 0,
    };
  });

  annotated.sort((a, b) => {
    // 1. Non-suspect always before suspect
    if (Boolean(a.src.suspectPlaceholder) !== Boolean(b.src.suspectPlaceholder)) {
      return a.src.suspectPlaceholder ? 1 : -1;
    }
    // 2. Source memory match first among real streams
    if (a.memoryBoost !== b.memoryBoost) {
      return b.memoryBoost - a.memoryBoost;
    }
    // 3. Preserve original addon priority order
    return a.idx - b.idx;
  });

  return annotated.map((x) => x.src);
}

export function pickBestPlayableStream(streams: StreamSource[]): StreamSource | null {
  const playable = streams.filter((s) => Boolean(s.url));
  if (playable.length === 0) return null;
  const real = playable.find((s) => !s.suspectPlaceholder);
  return real ?? playable[0];
}

export function parseRuntimeMinutes(runtimeStr: string | null | undefined): number | null {
  if (!runtimeStr) return null;
  const trimmed = runtimeStr.trim().toLowerCase();
  const hm = trimmed.match(/(\d+)\s*h(?:\s*(\d+)\s*m)?/);
  if (hm) {
    const h = parseInt(hm[1], 10);
    const m = hm[2] ? parseInt(hm[2], 10) : 0;
    return h * 60 + m;
  }
  const mins = trimmed.match(/(\d+)\s*(?:min|m\b)/);
  if (mins) return parseInt(mins[1], 10);
  const plain = trimmed.match(/^(\d+)$/);
  if (plain) return parseInt(plain[1], 10);
  return null;
}

export function isShortPlaceholderDuration(
  streamDurationSec: number,
  expectedRuntimeMinutes: number | null
): boolean {
  if (!expectedRuntimeMinutes || expectedRuntimeMinutes < MIN_RUNTIME_FOR_DURATION_CHECK_MINUTES) {
    return false;
  }
  if (!Number.isFinite(streamDurationSec) || streamDurationSec <= 0) {
    return false;
  }
  const expectedSec = expectedRuntimeMinutes * 60;
  return streamDurationSec < expectedSec * MIN_VALID_DURATION_RATIO;
}

export function requiredSustainedPlaybackMs(referenceDurationMs: number): number {
  const tenPercent = referenceDurationMs > 0 ? referenceDurationMs * MIN_SUCCESS_RUNTIME_RATIO : 0;
  return Math.min(MIN_SUCCESS_PLAYBACK_MS, Math.max(MIN_SUCCESS_FLOOR_MS, tenPercent));
}

export function isFinishedProgress(positionMs: number, durationMs: number): boolean {
  return durationMs > 0 && positionMs >= durationMs * FINISHED_PROGRESS_RATIO;
}

export function effectiveStartPositionMs(positionMs: number, durationMs: number): number {
  if (positionMs <= 0 || isFinishedProgress(positionMs, durationMs)) {
    return 0;
  }
  return positionMs;
}
