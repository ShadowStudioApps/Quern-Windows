import type { StreamSource } from "../model/state";

export interface CodecStat {
  successes: number;
  failures: number;
  lastUpdatedAt: number;
}

export interface HonestSourceBadges {
  isCached: boolean;
  resolution: string | null;
  hdr: string | null;
  audio: string | null;
  codec: string | null;
  language: string | null;
  sizeLabel: string | null;
}

// CodecLearning patterns (exact port of Android CodecMemoryStore.kt)
const DV_RE = /\b(?:dolby[\s._-]*vision|dovi|dvhe|dvh1|dv)\b/i;
const HDR10_PLUS_RE = /\bhdr10(?:\s*plus\b|\+)/i;
const HDR_RE = /\bhdr(?:10)?\b/i;
const AV1_RE = /\b(?:av1|av01)\b/i;
const HEVC_RE = /\b(?:hevc|x265|h\.?265)\b/i;
const H264_RE = /\b(?:avc|x264|h\.?264)\b/i;
const REMUX_RE = /\bremux\b/i;
const ATMOS_TAG_RE = /\b(?:atmos|truehd)\b/i;
const DTS_TAG_RE = /\bdts(?:[\s._-]*(?:hd|x|ma))?\b/i;
const UHD_RE = /\b(?:4k|2160p|uhd)\b/i;

// HonestSourceInfo patterns (exact port of Android HonestSourceInfo.kt)
const RES_4K_RE = /\b(?:4k|2160p|uhd)\b/i;
const RES_1080_RE = /\b1080p\b/i;
const RES_720_RE = /\b720p\b/i;
const RES_480_RE = /\b(?:480p|sd)\b/i;

const ATMOS_RE = /\batmos\b/i;
const TRUEHD_RE = /\btruehd\b/i;
const DTS_HD_RE = /\bdts[\s._-]*(?:hd|ma|x)\b/i;
const DTS_RE = /\bdts\b/i;
const EAC3_RE = /\b(?:dd\+|ddp|e-?ac-?3)\b/i;
const AC3_RE = /\b(?:ac-?3|dd5\.1|5\.1)\b/i;
const SURROUND_71_RE = /\b7\.1\b/;
const AAC_RE = /\baac\b/i;

const SIZE_TEXT_RE = /\b(\d+(?:\.\d+)?)\s*(TB|GB|MB|TiB|GiB|MiB)\b/i;

const LANGUAGE_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:multi[\s._-]*audio|multi[\s._-]*lang|multi)\b/i, "MULTI"],
  [/\bdual[\s._-]*audio\b/i, "DUAL"],
  [/\b(?:arabic|ara)\b/i, "AR"],
  [/\b(?:english|eng)\b/i, "EN"],
  [/\b(?:french|fre|fra|vff|vf)\b/i, "FR"],
  [/\b(?:spanish|spa|latino|castellano)\b/i, "ES"],
  [/\b(?:german|ger|deu)\b/i, "DE"],
  [/\b(?:italian|ita)\b/i, "IT"],
  [/\b(?:japanese|jpn|jap)\b/i, "JA"],
  [/\b(?:korean|kor)\b/i, "KO"],
  [/\b(?:turkish|tur)\b/i, "TR"],
  [/\b(?:russian|rus)\b/i, "RU"],
];

function combinedSourceText(source: StreamSource): string {
  return [
    source.qualityBadge ?? "",
    source.title ?? "",
    source.description ?? "",
    source.filename ?? "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function extractCodecTags(source: StreamSource): Set<string> {
  const text = combinedSourceText(source);
  const tags = new Set<string>();
  if (!text.trim()) return tags;
  if (DV_RE.test(text)) tags.add("DV");
  if (HDR10_PLUS_RE.test(text)) tags.add("HDR10+");
  else if (HDR_RE.test(text)) tags.add("HDR");
  if (AV1_RE.test(text)) tags.add("AV1");
  if (HEVC_RE.test(text)) tags.add("HEVC");
  if (H264_RE.test(text)) tags.add("H264");
  if (REMUX_RE.test(text)) tags.add("REMUX");
  if (ATMOS_TAG_RE.test(text)) tags.add("ATMOS");
  if (DTS_TAG_RE.test(text)) tags.add("DTS");
  if (UHD_RE.test(text)) tags.add("4K");
  return tags;
}

export function codecScoreAdjustment(
  source: StreamSource,
  stats: Record<string, CodecStat> | null | undefined
): number {
  if (!stats) return 0;
  const tags = extractCodecTags(source);
  if (tags.size === 0) return 0;

  let worstPenalty = 0;
  let bestBoost = 0;
  for (const tag of tags) {
    const st = stats[tag];
    if (!st) continue;
    const total = st.successes + st.failures;
    if (total === 0) continue;
    if (st.failures > st.successes) {
      const raw = (st.failures * 1.5 - st.successes) / (total + 2.0);
      const penalty = -Math.max(0, Math.min(0.85, raw));
      if (penalty < worstPenalty) worstPenalty = penalty;
    } else if (st.successes > st.failures) {
      const raw = (st.successes - st.failures) / (total + 3.0);
      const boost = Math.max(0, Math.min(0.2, raw));
      if (boost > bestBoost) bestBoost = boost;
    }
  }
  return worstPenalty < 0 ? worstPenalty : bestBoost;
}

export function recordCodecStat(
  stats: Record<string, CodecStat>,
  source: StreamSource,
  succeeded: boolean,
  nowMs = Date.now()
): Record<string, CodecStat> {
  const tags = extractCodecTags(source);
  if (tags.size === 0) return stats;
  const next: Record<string, CodecStat> = { ...stats };
  for (const tag of tags) {
    const cur = next[tag] ?? { successes: 0, failures: 0, lastUpdatedAt: 0 };
    next[tag] = {
      successes: succeeded ? Math.min(999, cur.successes + 1) : cur.successes,
      failures: succeeded ? cur.failures : Math.min(999, cur.failures + 1),
      lastUpdatedAt: nowMs,
    };
  }
  return next;
}

function extractSizeFromText(text: string): string | null {
  const m = SIZE_TEXT_RE.exec(text);
  if (!m) return null;
  const val = m[1];
  const rawUnit = m[2].toUpperCase();
  const unit =
    rawUnit === "GIB" ? "GB" : rawUnit === "MIB" ? "MB" : rawUnit === "TIB" ? "TB" : rawUnit;
  return `${val} ${unit}`;
}

export function extractHonestBadges(
  source: StreamSource,
  isCached = false
): HonestSourceBadges {
  const combined = combinedSourceText(source);
  const codecTags = extractCodecTags(source);

  const resolution = RES_4K_RE.test(combined)
    ? "4K"
    : RES_1080_RE.test(combined)
      ? "1080p"
      : RES_720_RE.test(combined)
        ? "720p"
        : RES_480_RE.test(combined)
          ? "480p"
          : null;

  const hdr = codecTags.has("DV")
    ? "Dolby Vision"
    : codecTags.has("HDR10+")
      ? "HDR10+"
      : codecTags.has("HDR")
        ? "HDR"
        : null;

  const audio = ATMOS_RE.test(combined)
    ? "Atmos"
    : TRUEHD_RE.test(combined)
      ? "TrueHD"
      : DTS_HD_RE.test(combined)
        ? "DTS-HD"
        : DTS_RE.test(combined)
          ? "DTS"
          : EAC3_RE.test(combined)
            ? "DD+"
            : SURROUND_71_RE.test(combined)
              ? "7.1"
              : AC3_RE.test(combined)
                ? "5.1"
                : AAC_RE.test(combined)
                  ? "AAC"
                  : null;

  const codec = codecTags.has("AV1")
    ? "AV1"
    : codecTags.has("HEVC")
      ? "HEVC"
      : codecTags.has("H264")
        ? "H.264"
        : null;

  let language: string | null = null;
  for (const [re, code] of LANGUAGE_PATTERNS) {
    if (re.test(combined)) {
      language = code;
      break;
    }
  }

  const sizeLabel = (source.sizeLabel && source.sizeLabel.trim()) || extractSizeFromText(combined);

  return {
    isCached,
    resolution,
    hdr,
    audio,
    codec,
    language,
    sizeLabel,
  };
}
