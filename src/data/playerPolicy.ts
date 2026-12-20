// Pure, unit-testable player policies for layered Esc handling, Still Watching,
// and pause-screen visibility.
// Mirrors Android: PlayerBackPolicy.kt & SeriesPlaybackPolicy.kt.

export const EXIT_CONFIRM_WINDOW_MS = 2_500;
export const STILL_WATCHING_DEFAULT_ENABLED = true;
export const STILL_WATCHING_DEFAULT_EPISODES = 3;
export const STILL_WATCHING_TIMEOUT_SECONDS = 60;
export const STILL_WATCHING_ALLOWED_COUNTS = [2, 3, 4] as const;

export type PlayerBackAction =
  | "CLOSE_EPISODES"
  | "CANCEL_SEEK_PREVIEW"
  | "EXIT_FROM_STILL_WATCHING"
  | "CLOSE_SOURCES"
  | "CLOSE_AUDIO"
  | "CLOSE_SUBTITLES"
  | "CLOSE_SPEED"
  | "CLOSE_PLAYBACK_INFO"
  | "HIDE_CONTROLS"
  | "SHOW_EXIT_CONFIRM_PROMPT"
  | "EXIT_PLAYER";

export interface PlayerBackState {
  showEpisodes?: boolean;
  isSeekPreviewActive?: boolean;
  hasErrorOverlay?: boolean;
  showStillWatchingDialog?: boolean;
  showEndOfSeasonCard?: boolean;
  showSourcesDialog?: boolean;
  showAudioDialog?: boolean;
  showSubtitleDialog?: boolean;
  showSpeedDialog?: boolean;
  showPlaybackInfo?: boolean;
  controlsVisible?: boolean;
}

export function isWithinExitConfirmWindow(
  lastExitPromptAtMs: number | null,
  nowMs: number
): boolean {
  if (lastExitPromptAtMs == null) return false;
  const elapsed = nowMs - lastExitPromptAtMs;
  return elapsed >= 0 && elapsed <= EXIT_CONFIRM_WINDOW_MS;
}

export function resolveBackAction(
  state: PlayerBackState,
  lastExitPromptAtMs: number | null,
  nowMs: number
): PlayerBackAction {
  if (state.showEpisodes) return "CLOSE_EPISODES";
  if (state.isSeekPreviewActive) return "CANCEL_SEEK_PREVIEW";
  if (state.showStillWatchingDialog) return "EXIT_FROM_STILL_WATCHING";
  if (state.showSourcesDialog) return "CLOSE_SOURCES";
  if (state.showAudioDialog) return "CLOSE_AUDIO";
  if (state.showSubtitleDialog) return "CLOSE_SUBTITLES";
  if (state.showSpeedDialog) return "CLOSE_SPEED";
  if (state.hasErrorOverlay || state.showEndOfSeasonCard) return "EXIT_PLAYER";
  if (state.showPlaybackInfo) return "CLOSE_PLAYBACK_INFO";
  if (state.controlsVisible) return "HIDE_CONTROLS";
  if (isWithinExitConfirmWindow(lastExitPromptAtMs, nowMs)) return "EXIT_PLAYER";
  return "SHOW_EXIT_CONFIRM_PROMPT";
}

export function sanitizeStillWatchingEpisodes(count: number | undefined | null): number {
  if (count === 2 || count === 3 || count === 4) return count;
  return STILL_WATCHING_DEFAULT_EPISODES;
}

export interface StillWatchingTransition {
  nextConsecutiveAutoPlays: number;
  shouldPauseAndPrompt: boolean;
}

export function onStillWatchingEpisodeTransition(params: {
  currentConsecutiveAutoPlays: number;
  isAutoPlay: boolean;
  enabled: boolean;
  threshold?: number;
}): StillWatchingTransition {
  if (!params.isAutoPlay) {
    return { nextConsecutiveAutoPlays: 0, shouldPauseAndPrompt: false };
  }
  const nextCount = Math.max(0, params.currentConsecutiveAutoPlays) + 1;
  if (!params.enabled) {
    return { nextConsecutiveAutoPlays: nextCount, shouldPauseAndPrompt: false };
  }
  const effectiveThreshold = sanitizeStillWatchingEpisodes(params.threshold);
  if (nextCount >= effectiveThreshold) {
    return { nextConsecutiveAutoPlays: 0, shouldPauseAndPrompt: true };
  }
  return { nextConsecutiveAutoPlays: nextCount, shouldPauseAndPrompt: false };
}

export function shouldShowPauseScreen(params: {
  userPaused: boolean;
  controlsVisible: boolean;
  anyModalOpen: boolean;
  seasonCompleteOpen: boolean;
  hasDuration: boolean;
  hasError: boolean;
}): boolean {
  return (
    params.userPaused &&
    !params.controlsVisible &&
    !params.anyModalOpen &&
    !params.seasonCompleteOpen &&
    params.hasDuration &&
    !params.hasError
  );
}

// Part C: Port of Android PlayerEpisodes.kt & EpisodeChoiceGate
export type EpisodeReason = "MANUAL" | "COUNTDOWN" | "ENDED";

export interface MinimalEpisodeLike {
  id: string;
  season: number;
  episode: number;
  airDate?: string | null;
}

export function visibleEpisodesPanel(
  mediaType: string,
  episodes: MinimalEpisodeLike[]
): boolean {
  if (mediaType.toLowerCase() === "movie") return false;
  return new Set(episodes.map((e) => e.id)).size >= 2;
}

export function orderedPlayerEpisodes<T extends MinimalEpisodeLike>(episodes: T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const ep of episodes) {
    if (!seen.has(ep.id)) {
      seen.add(ep.id);
      unique.push(ep);
    }
  }
  return unique.sort((a, b) => (a.season !== b.season ? a.season - b.season : a.episode - b.episode));
}

export function closeOnEpisodeSwitchFailure(reason: EpisodeReason): boolean {
  return reason === "ENDED";
}

export class EpisodeChoiceGate {
  private generation = 0;

  advance(): number {
    this.generation += 1;
    return this.generation;
  }

  accepts(ticket: number, originalStreamId: string, activeStreamId: string | null): boolean {
    return this.generation === ticket && originalStreamId === activeStreamId;
  }
}

