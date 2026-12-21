export const PLAYER_SPEED_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export type ShortcutScope = "player" | "global";
export type ShortcutGroupId = "player" | "navigation" | "app";

export type PlayerShortcutAction =
  | "TOGGLE_PLAY"
  | "SEEK_FORWARD"
  | "SEEK_BACK"
  | "VOL_UP"
  | "VOL_DOWN"
  | "TOGGLE_MUTE"
  | "TOGGLE_FULLSCREEN"
  | "TOGGLE_SUBTITLES"
  | "TOGGLE_AUDIO"
  | "NEXT_EPISODE"
  | "SPEED_DOWN"
  | "SPEED_UP"
  | "TOGGLE_INFO"
  | "OPEN_SHORTCUTS";

export type GlobalShortcutAction =
  | "FOCUS_SEARCH"
  | "TOGGLE_FULLSCREEN"
  | "OPEN_SHORTCUTS";

export interface ShortcutEntry {
  id: string;
  scope: ShortcutScope;
  keys: string[];
  labelKey: string;
}

export interface ShortcutGroup {
  id: ShortcutGroupId;
  titleKey: string;
  entries: ShortcutEntry[];
}

/** Single source of truth for the Keyboard Shortcuts help overlay and conflict tests. */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    id: "player",
    titleKey: "shortcutsGroupPlayer",
    entries: [
      { id: "play_pause", scope: "player", keys: ["Space", "K"], labelKey: "shortcutPlayPause" },
      { id: "seek_back", scope: "player", keys: ["←", "J"], labelKey: "shortcutSeekBack" },
      { id: "seek_fwd", scope: "player", keys: ["→", "L"], labelKey: "shortcutSeekForward" },
      { id: "vol_up", scope: "player", keys: ["↑"], labelKey: "shortcutVolumeUp" },
      { id: "vol_down", scope: "player", keys: ["↓"], labelKey: "shortcutVolumeDown" },
      { id: "mute", scope: "player", keys: ["M"], labelKey: "shortcutMute" },
      { id: "fullscreen_player", scope: "player", keys: ["F", "F11"], labelKey: "shortcutFullscreen" },
      { id: "subtitles", scope: "player", keys: ["C"], labelKey: "shortcutSubtitles" },
      { id: "audio", scope: "player", keys: ["V"], labelKey: "shortcutAudio" },
      { id: "next_ep", scope: "player", keys: ["N"], labelKey: "shortcutNextEpisode" },
      { id: "speed_down", scope: "player", keys: ["["], labelKey: "shortcutSpeedDown" },
      { id: "speed_up", scope: "player", keys: ["]"], labelKey: "shortcutSpeedUp" },
      { id: "info", scope: "player", keys: ["I"], labelKey: "shortcutPlaybackInfo" },
      { id: "back_player", scope: "player", keys: ["Esc"], labelKey: "shortcutBackExit" },
    ],
  },
  {
    id: "navigation",
    titleKey: "shortcutsGroupNavigation",
    entries: [
      { id: "search", scope: "global", keys: ["Ctrl+K", "/"], labelKey: "shortcutFocusSearch" },
      { id: "fullscreen_app", scope: "global", keys: ["F11"], labelKey: "shortcutFullscreen" },
      { id: "exit_fs_modal", scope: "global", keys: ["Esc"], labelKey: "shortcutExitOrClose" },
    ],
  },
  {
    id: "app",
    titleKey: "shortcutsGroupApp",
    entries: [
      { id: "help_overlay", scope: "global", keys: ["?"], labelKey: "shortcutOpenHelp" },
    ],
  },
];

export interface TextTargetLike {
  tagName?: string | null;
  isContentEditable?: boolean | null;
}

/** Returns true when keyboard focus is inside a text input / editable control. */
export function isTextInputTarget(target: TextTargetLike | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export interface KeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/** Resolves a keyboard event inside the video player (existing shortcuts preserved identically). */
export function resolvePlayerShortcut(
  e: KeyEventLike,
  opts?: { hasAudioMenu?: boolean; hasNextEpisode?: boolean; target?: TextTargetLike | null }
): PlayerShortcutAction | null {
  if (opts?.target && isTextInputTarget(opts.target)) return null;
  if (e.ctrlKey || e.metaKey || e.altKey) return null;

  const key = e.key;
  if (key === " " || key === "k" || key === "K") return "TOGGLE_PLAY";
  if (key === "ArrowRight" || key === "l" || key === "L") return "SEEK_FORWARD";
  if (key === "ArrowLeft" || key === "j" || key === "J") return "SEEK_BACK";
  if (key === "ArrowUp") return "VOL_UP";
  if (key === "ArrowDown") return "VOL_DOWN";
  if (key === "m" || key === "M") return "TOGGLE_MUTE";
  if (key === "f" || key === "F" || key === "F11") return "TOGGLE_FULLSCREEN";
  if (key === "c" || key === "C") return "TOGGLE_SUBTITLES";
  if (key === "v" || key === "V") return opts?.hasAudioMenu === false ? null : "TOGGLE_AUDIO";
  if (key === "n" || key === "N") return opts?.hasNextEpisode ? "NEXT_EPISODE" : null;
  if (key === "[") return "SPEED_DOWN";
  if (key === "]") return "SPEED_UP";
  if (key === "i" || key === "I") return "TOGGLE_INFO";
  if (key === "?") return "OPEN_SHORTCUTS";
  return null;
}

/** Resolves app-wide navigation/help shortcuts outside text inputs. */
export function resolveGlobalShortcut(
  e: KeyEventLike,
  target?: TextTargetLike | null
): GlobalShortcutAction | null {
  if (e.key === "F11") return "TOGGLE_FULLSCREEN";

  const mod = Boolean(e.ctrlKey || e.metaKey) && !e.altKey;
  if (mod && (e.key === "k" || e.key === "K")) {
    return "FOCUS_SEARCH";
  }

  if (isTextInputTarget(target)) return null;
  if (e.ctrlKey || e.metaKey || e.altKey) return null;

  if (e.key === "/") return "FOCUS_SEARCH";
  if (e.key === "?") return "OPEN_SHORTCUTS";
  return null;
}

/** Steps playback speed along the player's supported preset ladder. */
export function stepPlaybackSpeed(current: number, delta: -1 | 1): number {
  let closestIdx = 0;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < PLAYER_SPEED_STEPS.length; i++) {
    const d = Math.abs(PLAYER_SPEED_STEPS[i] - current);
    if (d < bestDiff) {
      bestDiff = d;
      closestIdx = i;
    }
  }
  const nextIdx = Math.max(0, Math.min(PLAYER_SPEED_STEPS.length - 1, closestIdx + delta));
  return PLAYER_SPEED_STEPS[nextIdx];
}

/** Returns any duplicate key bindings within the same scope. */
export function findShortcutConflicts(groups: ShortcutGroup[]): string[] {
  const seen = new Map<string, string>();
  const conflicts: string[] = [];
  for (const g of groups) {
    for (const entry of g.entries) {
      for (const k of entry.keys) {
        const sig = `${entry.scope}:${k.trim().toLowerCase()}`;
        const prev = seen.get(sig);
        if (prev && prev !== entry.id) {
          conflicts.push(`${sig} (${prev} vs ${entry.id})`);
        } else {
          seen.set(sig, entry.id);
        }
      }
    }
  }
  return conflicts;
}
