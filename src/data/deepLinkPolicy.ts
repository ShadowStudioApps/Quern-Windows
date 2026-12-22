export type DeepLinkAction =
  | { kind: "addon_manifest"; manifestUrl: string; host: string }
  | { kind: "ignored"; reason: string }
  | { kind: "rejected"; reason: string };

export interface AddonLinkPreview {
  manifestUrl: string;
  host: string;
  id: string;
  name: string;
  version: string;
  description: string;
  logo: string | null;
}

export interface PublicLinkSettings {
  stremioEnabled: boolean;
  stremioRegisteredToQuern: boolean;
  quernRegistered: boolean;
  needsConfirm: boolean;
  existingHandler: string | null;
}

export const DEFAULT_LINK_SETTINGS: PublicLinkSettings = {
  stremioEnabled: false,
  stremioRegisteredToQuern: false,
  quernRegistered: false,
  needsConfirm: false,
  existingHandler: null,
};

export const MAX_DEEP_LINK_LEN = 2048;

/**
 * Pure TS helper matching the Rust validator for testing and UI decisions.
 * Never logs or exposes full URLs in rejection reasons.
 */
export function classifyDeepLinkForUi(raw: string): DeepLinkAction {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return { kind: "rejected", reason: "empty_link" };
  if (trimmed.length > MAX_DEEP_LINK_LEN) return { kind: "rejected", reason: "link_too_long" };
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { kind: "rejected", reason: "invalid_link" };

  const lower = trimmed.toLowerCase();
  if (lower.includes("quern1:")) {
    return { kind: "ignored", reason: "unsupported_link" };
  }

  let candidate = "";
  if (lower.startsWith("stremio://")) {
    candidate = `https://${trimmed.slice("stremio://".length)}`;
  } else if (lower.startsWith("quern://")) {
    const rest = trimmed.slice("quern://".length);
    const restLower = rest.toLowerCase();
    if (
      restLower === "link" ||
      restLower.startsWith("link/") ||
      restLower.startsWith("link?") ||
      restLower.startsWith("link#")
    ) {
      return { kind: "ignored", reason: "unsupported_link" };
    }
    if (restLower.startsWith("install?") || restLower.startsWith("addon?")) {
      try {
        const u = new URL(`https://quern.local/${rest}`);
        const target = u.searchParams.get("url")?.trim() ?? "";
        if (!target) return { kind: "ignored", reason: "unsupported_link" };
        if (target.toLowerCase().includes("quern1:")) {
          return { kind: "ignored", reason: "unsupported_link" };
        }
        candidate = target.toLowerCase().startsWith("stremio://")
          ? `https://${target.slice("stremio://".length)}`
          : target;
      } catch {
        return { kind: "rejected", reason: "invalid_link" };
      }
    } else {
      candidate = `https://${rest}`;
    }
  } else {
    return { kind: "rejected", reason: "unsupported_scheme" };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { kind: "rejected", reason: "invalid_or_private_host" };
  }
  if (parsed.protocol !== "https:") {
    return { kind: "rejected", reason: "invalid_or_private_host" };
  }
  if (parsed.username || parsed.password) {
    return { kind: "rejected", reason: "invalid_or_private_host" };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.startsWith("[") ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    /^(0x[\da-f]+|\d+)(\.(0x[\da-f]+|\d+))*$/i.test(host)
  ) {
    return { kind: "rejected", reason: "invalid_or_private_host" };
  }
  if (!parsed.pathname.toLowerCase().endsWith("/manifest.json")) {
    return { kind: "ignored", reason: "unsupported_link" };
  }
  return { kind: "addon_manifest", manifestUrl: parsed.toString(), host };
}

/**
 * Returns the next deep link to display, or `null` while playback is active
 * (links arriving during playback are queued and shown once the player closes).
 */
export function pickNextDeepLinkToShow(
  queue: DeepLinkAction[],
  isPlaying: boolean
): DeepLinkAction | null {
  if (isPlaying || queue.length === 0) return null;
  return queue[0];
}
