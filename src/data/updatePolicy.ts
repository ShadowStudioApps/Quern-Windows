export type UpdateChannel = "STABLE" | "BETA";

export interface ReleaseNotesEntry {
  version: string;
  publishedDateText: string;
  releaseNotes: string;
  isPrerelease: boolean;
}

export interface ReleaseNotesPayload {
  version: string;
  entries: ReleaseNotesEntry[];
}

export interface AvailableUpdate {
  version: string;
  tagName: string;
  publishedAtIso: string;
  publishedDateText: string;
  releaseNotes: string;
  assetName: string;
  downloadUrl: string;
  assetSizeBytes: number;
  sha256Digest?: string | null;
  isPrerelease: boolean;
  newerReleases: ReleaseNotesEntry[];
}

export type UpdateManualResult =
  | "up_to_date"
  | "update_found"
  | "failed_rate_limit"
  | "failed_network";

export type UpdateDownloadPhase = "idle" | "downloading" | "ready" | "error";

export type UpdateErrorKind =
  | "download_failed"
  | "size_mismatch"
  | "digest_mismatch"
  | "invalid_host"
  | "installer_unavailable";

export interface UpdateProgressSnapshot {
  phase: UpdateDownloadPhase;
  version: string | null;
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  installerPath: string | null;
  errorKind: UpdateErrorKind | null;
}

export interface PublicUpdateState {
  currentVersion: string;
  channel: UpdateChannel;
  showWhatsNewAfterUpdate: boolean;
  checking: boolean;
  available: AvailableUpdate | null;
  dismissedVersion: string;
  lastCheckedAtMs: number;
  manualResult: UpdateManualResult | null;
  pendingPostUpdate: ReleaseNotesPayload | null;
  download: UpdateProgressSnapshot;
}

export const DEFAULT_UPDATE_STATE: PublicUpdateState = {
  currentVersion: "",
  channel: "STABLE",
  showWhatsNewAfterUpdate: true,
  checking: false,
  available: null,
  dismissedVersion: "",
  lastCheckedAtMs: 0,
  manualResult: null,
  pendingPostUpdate: null,
  download: {
    phase: "idle",
    version: null,
    downloadedBytes: 0,
    totalBytes: 0,
    progress: 0,
    installerPath: null,
    errorKind: null,
  },
};

export interface ReleaseNoteSpan {
  text: string;
  bold: boolean;
}

export type ReleaseNoteBlockKind = "heading" | "bullet" | "paragraph";

export interface ReleaseNoteBlock {
  kind: ReleaseNoteBlockKind;
  spans: ReleaseNoteSpan[];
  text: string;
}

export interface ParsedReleaseSection {
  version: string;
  publishedDateText: string;
  isPrerelease: boolean;
  blocks: ReleaseNoteBlock[];
}

export const MAX_RELEASE_NOTES_DISPLAY_CHARS = 4000;

export function parseInlineBoldSpans(raw: string): ReleaseNoteSpan[] {
  const spans: ReleaseNoteSpan[] = [];
  const regex = /\*\*(.+?)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      spans.push({ text: raw.slice(lastIndex, match.index), bold: false });
    }
    spans.push({ text: match[1], bold: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    spans.push({ text: raw.slice(lastIndex), bold: false });
  }
  return spans.length > 0 ? spans : [{ text: raw, bold: false }];
}

export function parseReleaseNotesMarkdown(
  raw: string,
  maxChars: number = MAX_RELEASE_NOTES_DISPLAY_CHARS
): ReleaseNoteBlock[] {
  const clean = (raw || "").replace(/\r\n/g, "\n").trim();
  if (!clean || maxChars <= 0) return [];

  const blocks: ReleaseNoteBlock[] = [];
  let remaining = maxChars;

  for (const rawLine of clean.split("\n")) {
    if (remaining <= 0) break;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    let kind: ReleaseNoteBlockKind = "paragraph";
    let body = trimmed;

    if (/^#{1,6}\s+/.test(trimmed)) {
      kind = "heading";
      body = trimmed.replace(/^#{1,6}\s+/, "").trim();
    } else if (/^[-*•]\s+/.test(trimmed)) {
      kind = "bullet";
      body = trimmed.replace(/^[-*•]\s+/, "").trim();
    } else if (/^\d+\.\s+/.test(trimmed)) {
      kind = "bullet";
      body = trimmed.replace(/^\d+\.\s+/, "").trim();
    }

    if (!body) continue;
    // Strip markdown links `[label](url)` -> `label` so release notes stay readable and safe
    body = body.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1");

    const plain = body.replace(/\*\*(.+?)\*\*/g, "$1");
    if (plain.length > remaining) {
      const clipped = plain.slice(0, Math.max(0, remaining - 1)).trimEnd() + "…";
      blocks.push({
        kind,
        spans: [{ text: clipped, bold: false }],
        text: clipped,
      });
      break;
    }

    blocks.push({
      kind,
      spans: parseInlineBoldSpans(body),
      text: plain,
    });
    remaining -= plain.length + 1;
  }

  return blocks;
}

export function parseReleaseEntries(entries: ReleaseNotesEntry[]): ParsedReleaseSection[] {
  let remaining = MAX_RELEASE_NOTES_DISPLAY_CHARS;
  const sections: ParsedReleaseSection[] = [];
  for (const entry of entries) {
    if (remaining <= 0) break;
    const blocks = parseReleaseNotesMarkdown(entry.releaseNotes, remaining);
    if (blocks.length === 0) continue;
    sections.push({
      version: entry.version,
      publishedDateText: entry.publishedDateText,
      isPrerelease: entry.isPrerelease,
      blocks,
    });
    const used = blocks.reduce((sum, b) => sum + b.text.length + 1, 0);
    remaining = Math.max(0, remaining - used);
  }
  return sections;
}

export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0 MB";
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export function shouldShowUpdateDot(state: PublicUpdateState): boolean {
  return Boolean(state.available);
}

export function shouldShowHomeUpdateBanner(state: PublicUpdateState): boolean {
  if (!state.available) return false;
  return state.dismissedVersion !== state.available.version;
}

export function getUpdateEntriesForDialog(update: AvailableUpdate): ReleaseNotesEntry[] {
  if (update.newerReleases && update.newerReleases.length > 0) {
    return update.newerReleases;
  }
  return [
    {
      version: update.version,
      publishedDateText: update.publishedDateText,
      releaseNotes: update.releaseNotes,
      isPrerelease: update.isPrerelease,
    },
  ];
}
