export function FullscreenButton({
  isFullscreen,
  topOffsetPx = 54,
  enterLabel,
  exitLabel,
  onToggle,
}: {
  isFullscreen: boolean;
  topOffsetPx?: number;
  enterLabel: string;
  exitLabel: string;
  onToggle: () => void;
}) {
  const label = isFullscreen ? exitLabel : enterLabel;

  return (
    <button
      type="button"
      className="q-fullscreen-fab"
      style={{ top: topOffsetPx }}
      onClick={onToggle}
      title={label}
      aria-label={label}
      aria-pressed={isFullscreen}
    >
      {isFullscreen ? (
        /* Four corner brackets pointing inward (exit full screen) */
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 9H9V4M20 9H15V4M4 15H9V20M20 15H15V20"
            stroke="#FFFFFF"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        /* Four corner brackets pointing outward (enter full screen) */
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M9 4H4V9M15 4H20V9M9 20H4V15M15 20H20V15"
            stroke="#FFFFFF"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}
