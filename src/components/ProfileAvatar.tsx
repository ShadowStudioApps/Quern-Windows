import { useEffect, useState } from "react";
import { Check, Link as LinkIcon } from "lucide-react";
import {
  AvatarGroup,
  MONOGRAM_TINTS,
  PROFILE_AVATARS,
  ProfileAvatar,
  avatarForKey,
  profileInitials,
} from "../data/avatars";
import { QuernStrings } from "../i18n/strings";
import { UserProfile, hexNumberToCss, normalizeHttpsUrl } from "../model/state";

export function ProfileAvatarCircle({
  profile,
  avatarOverride,
  colorOverride,
  forceMonogram = false,
  size = 84,
}: {
  profile: UserProfile;
  avatarOverride?: ProfileAvatar | null;
  colorOverride?: number;
  forceMonogram?: boolean;
  size?: number;
}) {
  const ringHex = hexNumberToCss(colorOverride ?? profile.avatarColorHex);
  const resolvedAvatar = forceMonogram
    ? null
    : avatarOverride !== undefined
      ? avatarOverride
      : avatarForKey(profile.avatarKey);
  const customUrl =
    forceMonogram || avatarOverride !== undefined ? null : normalizeHttpsUrl(profile.avatarUrl);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [customUrl]);

  const glowHex = resolvedAvatar && !customUrl ? resolvedAvatar.glowHex : ringHex;
  const initials = profileInitials(profile.name);
  const ringWidth = Math.max(2, Math.round(size * 0.048));

  return (
    <div
      style={{
        position: "relative",
        width: size,
        height: size,
        borderRadius: "50%",
        padding: ringWidth,
        boxSizing: "border-box",
        background: `linear-gradient(145deg, ${ringHex}ee 0%, ${ringHex}99 100%)`,
        boxShadow: `0 0 0 1px rgba(255,255,255,0.18)`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <div
        style={{
          width: "100%",
          height: "100%",
          borderRadius: "50%",
          overflow: "hidden",
          clipPath: "circle(50% at 50% 50%)",
          background: `radial-gradient(circle at 50% 14%, rgba(255,255,255,0.20) 0%, rgba(255,255,255,0.03) 34%, transparent 56%), radial-gradient(circle at 50% 58%, ${glowHex}58 0%, ${glowHex}1c 48%, transparent 74%), linear-gradient(180deg, #151923 0%, #090b10 100%)`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {customUrl && !imgError ? (
          <img
            src={customUrl}
            alt={profile.name}
            onError={() => setImgError(true)}
            style={{
              width: "100%",
              height: "100%",
              borderRadius: "50%",
              objectFit: "cover",
              display: "block",
            }}
          />
        ) : resolvedAvatar ? (
          <img
            src={resolvedAvatar.src}
            alt=""
            style={{
              width: "100%",
              height: "100%",
              borderRadius: "50%",
              objectFit: "cover",
              display: "block",
              pointerEvents: "none",
            }}
          />
        ) : (
          <span
            style={{
              fontFamily: "var(--q-serif)",
              fontWeight: 700,
              fontSize: Math.round(size * 0.36),
              letterSpacing: "0.04em",
              color: "#f8fafc",
              textShadow: `0 2px 12px ${glowHex}88`,
            }}
          >
            {initials}
          </span>
        )}
      </div>
    </div>
  );
}

type PickerTab = "all" | AvatarGroup | "monogram";

export function ProfileAvatarPicker({
  profile,
  strings,
  onSelectAvatar,
  onSelectMonogram,
  onApplyCustomUrl,
}: {
  profile: UserProfile;
  strings: QuernStrings;
  onSelectAvatar: (key: string) => void;
  onSelectMonogram: (tintHex: number) => void;
  onApplyCustomUrl: (url: string | null) => void;
}) {
  const [tab, setTab] = useState<PickerTab>("all");
  const canonicalKey = avatarForKey(profile.avatarKey)?.key ?? null;
  const validCustomUrl = normalizeHttpsUrl(profile.avatarUrl);
  const [draft, setDraft] = useState(validCustomUrl ?? "");
  const [error, setError] = useState(false);

  useEffect(() => {
    setDraft(validCustomUrl ?? "");
    setError(false);
  }, [validCustomUrl]);

  const groups: AvatarGroup[] =
    tab === "all"
      ? ["animals", "characters", "people"]
      : tab === "monogram"
        ? []
        : [tab];

  const groupLabels: Record<AvatarGroup, string> = {
    animals: strings.tabAnimals,
    characters: strings.tabCharacters,
    people: strings.tabPeople,
  };

  const applyDraft = () => {
    if (!draft.trim()) {
      setError(false);
      onApplyCustomUrl(null);
      return;
    }
    const clean = normalizeHttpsUrl(draft);
    if (clean) {
      setError(false);
      onApplyCustomUrl(clean);
    } else {
      setError(true);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="q-pill-row">
        {(
          [
            ["all", strings.tabAll],
            ["animals", strings.tabAnimals],
            ["characters", strings.tabCharacters],
            ["people", strings.tabPeople],
            ["monogram", strings.tabMonogram],
          ] as [PickerTab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            className={`q-pill ${tab === id ? "active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "monogram" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              padding: "12px 14px",
              borderRadius: 14,
              background: "rgba(9,11,17,0.72)",
              border: "1px solid rgba(255,255,255,0.1)",
            }}
          >
            <ProfileAvatarCircle profile={profile} forceMonogram size={70} />
            <div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{strings.tabMonogram}</div>
              <div style={{ fontSize: 12, color: "#94a3b8" }}>{strings.monogramHint}</div>
            </div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            {MONOGRAM_TINTS.map((tint) => {
              const chosen = !validCustomUrl && !canonicalKey && profile.avatarColorHex === tint;
              return (
                <button
                  key={tint}
                  onClick={() => onSelectMonogram(tint)}
                  style={{
                    position: "relative",
                    padding: 3,
                    borderRadius: "999px",
                    border: chosen ? "2px solid #fff" : "2px solid transparent",
                  }}
                >
                  <ProfileAvatarCircle profile={profile} forceMonogram colorOverride={tint} size={58} />
                  {chosen && (
                    <span className="q-check-badge">
                      <Check size={12} strokeWidth={3} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        groups.map((grp) => (
          <div key={grp} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {tab === "all" && (
              <div style={{ fontSize: 12, fontWeight: 700, color: "#94a3b8" }}>
                {groupLabels[grp]}
              </div>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              {PROFILE_AVATARS.filter((a) => a.group === grp).map((option) => {
                const chosen = !validCustomUrl && canonicalKey === option.key;
                return (
                  <button
                    key={option.key}
                    onClick={() => onSelectAvatar(option.key)}
                    style={{
                      position: "relative",
                      padding: 3,
                      borderRadius: "999px",
                      border: chosen ? "2px solid #fff" : "2px solid transparent",
                      transition: "transform 120ms ease",
                    }}
                  >
                    <ProfileAvatarCircle profile={profile} avatarOverride={option} size={66} />
                    {chosen && (
                      <span className="q-check-badge">
                        <Check size={12} strokeWidth={3} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))
      )}

      <div
        style={{
          background: "rgba(9,11,17,0.72)",
          border: "1px solid rgba(255,255,255,0.1)",
          borderRadius: 14,
          padding: 14,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <LinkIcon size={17} color="#94a3b8" />
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{strings.customAvatarTitle}</div>
            <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{strings.customUrlPrivacy}</div>
          </div>
        </div>
        <input
          className="q-input"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") applyDraft();
          }}
          placeholder="https://example.com/avatar.png"
        />
        {error && <div style={{ fontSize: 11.5, color: "#f87171" }}>{strings.customUrlInvalid}</div>}
        <div style={{ display: "flex", gap: 8 }}>
          <button className="q-btn primary" onClick={applyDraft}>
            {strings.customUrlApply}
          </button>
          {(validCustomUrl || draft) && (
            <button
              className="q-btn"
              onClick={() => {
                setDraft("");
                setError(false);
                onApplyCustomUrl(null);
              }}
            >
              {strings.customUrlClear}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
