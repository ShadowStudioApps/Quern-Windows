import { useCallback, useEffect, useState } from "react";
import { Delete, Lock } from "lucide-react";
import { pinAttemptTracker } from "../data/pinPolicy";
import { QuernStrings } from "../i18n/strings";
import { UserProfile } from "../model/state";
import { ProfileAvatarCircle } from "./ProfileAvatar";
import { ProfileBackgroundLayer } from "./ProfileBackground";

export function PinKeypadModal({
  profile,
  title,
  subtitle,
  strings,
  verifyPin,
  canDismiss = true,
  externalError = null,
  onDismiss,
  onAccepted,
}: {
  profile?: UserProfile;
  title: string;
  subtitle: string;
  strings: QuernStrings;
  /**
   * When provided, verifies the 4-digit PIN via Rust and tracks wrong-attempt lockouts
   * (5 wrong attempts -> 30s lockout, matching Android `PinAttemptTracker`).
   * When omitted (e.g. entering a new PIN), accepts the 4-digit entry immediately.
   */
  verifyPin?: (rawPin: string) => Promise<boolean>;
  canDismiss?: boolean;
  externalError?: string | null;
  onDismiss: () => void;
  onAccepted: (rawPin: string) => void;
}) {
  const trackerKey = profile?.id ?? "__pin_entry__";
  const [entered, setEntered] = useState("");
  const [wrongPin, setWrongPin] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [lockoutSec, setLockoutSec] = useState(() =>
    verifyPin ? pinAttemptTracker.lockoutRemainingSec(trackerKey) : 0
  );

  useEffect(() => {
    setEntered("");
    setWrongPin(false);
    setLockoutSec(verifyPin ? pinAttemptTracker.lockoutRemainingSec(trackerKey) : 0);
  }, [trackerKey, subtitle, verifyPin]);

  useEffect(() => {
    if (lockoutSec <= 0) return;
    const id = window.setInterval(() => {
      setLockoutSec(pinAttemptTracker.lockoutRemainingSec(trackerKey));
    }, 500);
    return () => window.clearInterval(id);
  }, [lockoutSec, trackerKey]);

  const pushDigit = useCallback(
    (d: string) => {
      if (verifying || lockoutSec > 0 || entered.length >= 4) return;
      setWrongPin(false);
      const next = entered + d;
      setEntered(next);
      if (next.length === 4) {
        if (!verifyPin) {
          setEntered("");
          onAccepted(next);
          return;
        }
        setVerifying(true);
        void verifyPin(next)
          .then((ok) => {
            setVerifying(false);
            if (ok) {
              pinAttemptTracker.recordSuccess(trackerKey);
              setEntered("");
              onAccepted(next);
            } else {
              pinAttemptTracker.recordFailure(trackerKey);
              setLockoutSec(pinAttemptTracker.lockoutRemainingSec(trackerKey));
              setWrongPin(true);
              setEntered("");
            }
          })
          .catch(() => {
            setVerifying(false);
            setWrongPin(true);
            setEntered("");
          });
      }
    },
    [verifying, lockoutSec, entered, verifyPin, trackerKey, onAccepted]
  );

  const popDigit = useCallback(() => {
    if (verifying || lockoutSec > 0) return;
    setEntered((prev) => prev.slice(0, -1));
  }, [verifying, lockoutSec]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key >= "0" && e.key <= "9") {
        e.preventDefault();
        pushDigit(e.key);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        popDigit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (canDismiss && !verifying) {
          onDismiss();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pushDigit, popDigit, canDismiss, verifying, onDismiss]);

  const errorText =
    lockoutSec > 0
      ? `${strings.pinLockedOutPrefix} ${lockoutSec}s`
      : wrongPin
        ? strings.pinWrongError
        : externalError;

  const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

  return (
    <div
      className="q-modal-backdrop"
      onClick={() => {
        if (canDismiss && !verifying) onDismiss();
      }}
    >
      <div
        className="q-modal"
        style={{ width: 380, maxWidth: "92vw" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="q-modal-header"
          style={{
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
            paddingTop: 24,
            paddingBottom: 12,
            borderBottom: "none",
          }}
        >
          {profile ? (
            <ProfileAvatarCircle profile={profile} size={68} />
          ) : (
            <div
              style={{
                width: 52,
                height: 52,
                borderRadius: "50%",
                background: "var(--q-accent-soft)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#fff",
              }}
            >
              <Lock size={24} />
            </div>
          )}
          <div style={{ textAlign: "center" }}>
            <h3 className="q-serif-title" style={{ fontSize: 20, margin: 0 }}>
              {title}
            </h3>
            <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--q-text-muted)" }}>
              {subtitle}
            </p>
          </div>
        </div>

        <div
          className="q-modal-body"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 18,
            paddingTop: 6,
          }}
        >
          {/* 4-dot PIN indicator */}
          <div style={{ display: "flex", gap: 16, direction: "ltr" }}>
            {[0, 1, 2, 3].map((idx) => {
              const filled = idx < entered.length;
              return (
                <div
                  key={idx}
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: "50%",
                    border: `2px solid ${errorText ? "#f87171" : filled ? "var(--q-focus-ring)" : "rgba(255,255,255,0.35)"}`,
                    background: filled ? "var(--q-focus-ring)" : "transparent",
                    transition: "all 120ms ease",
                  }}
                />
              );
            })}
          </div>

          <div
            style={{
              minHeight: 18,
              fontSize: 12.5,
              color: errorText ? "#fca5a5" : "var(--q-text-muted)",
              textAlign: "center",
            }}
          >
            {errorText ?? (verifying ? "…" : "")}
          </div>

          {/* Numeric keypad (LTR digit layout) */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(3, 68px)",
              gap: 10,
              direction: "ltr",
            }}
          >
            {digits.map((d) => (
              <button
                key={d}
                type="button"
                className="q-btn"
                disabled={verifying || lockoutSec > 0}
                onClick={() => pushDigit(d)}
                style={{
                  height: 52,
                  justifyContent: "center",
                  fontSize: 20,
                  fontWeight: 700,
                  borderRadius: 14,
                }}
              >
                {d}
              </button>
            ))}
            <div />
            <button
              type="button"
              className="q-btn"
              disabled={verifying || lockoutSec > 0}
              onClick={() => pushDigit("0")}
              style={{
                height: 52,
                justifyContent: "center",
                fontSize: 20,
                fontWeight: 700,
                borderRadius: 14,
              }}
            >
              0
            </button>
            <button
              type="button"
              className="q-btn"
              disabled={verifying || lockoutSec > 0 || entered.length === 0}
              onClick={popDigit}
              aria-label="Backspace"
              style={{
                height: 52,
                justifyContent: "center",
                borderRadius: 14,
              }}
            >
              <Delete size={18} />
            </button>
          </div>
        </div>

        {canDismiss && (
          <div className="q-modal-footer" style={{ justifyContent: "center" }}>
            <button
              type="button"
              className="q-btn"
              disabled={verifying}
              onClick={onDismiss}
            >
              {strings.cancelBtn}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Full-screen PIN gate shown on cold start when there is a single locked profile.
 * Closing or pressing Escape NEVER reveals Home.
 */
export function SingleProfileLaunchPinGate({
  profile,
  strings,
  verifyPin,
  onUnlocked,
}: {
  profile: UserProfile;
  strings: QuernStrings;
  verifyPin: (rawPin: string) => Promise<boolean>;
  onUnlocked: (profileId: string) => void;
}) {
  return (
    <div
      style={{
        position: "relative",
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
    >
      <ProfileBackgroundLayer profile={profile} />
      <PinKeypadModal
        profile={profile}
        title={profile.name}
        subtitle={strings.pinEnterSubtitle}
        strings={strings}
        verifyPin={verifyPin}
        canDismiss={false}
        onDismiss={() => {
          // Intentionally blocked: never reveal Home for a locked single profile
        }}
        onAccepted={() => onUnlocked(profile.id)}
      />
    </div>
  );
}
