import { useState } from "react";
import { Plus } from "lucide-react";
import { MONOGRAM_TINTS } from "../data/avatars";
import { QuernStrings } from "../i18n/strings";
import { UserProfile } from "../model/state";
import { ProfileAvatarCircle } from "./ProfileAvatar";
import { ProfileBackgroundLayer } from "./ProfileBackground";

export function ProfilePicker({
  profiles,
  activeProfileId,
  strings,
  onSelectProfile,
  onCreateProfile,
}: {
  profiles: UserProfile[];
  activeProfileId: string;
  strings: QuernStrings;
  onSelectProfile: (id: string) => void;
  onCreateProfile: (profile: UserProfile) => void;
}) {
  const [hoveredId, setHoveredId] = useState<string>(activeProfileId);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const previewProfile =
    profiles.find((p) => p.id === hoveredId) ??
    profiles.find((p) => p.id === activeProfileId) ??
    profiles[0];

  const handleCreate = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const tint = MONOGRAM_TINTS[profiles.length % MONOGRAM_TINTS.length];
    onCreateProfile({
      id: `prof_${Date.now().toString(36)}`,
      name: trimmed.slice(0, 40),
      avatarColorHex: tint,
      avatarKey: "fox",
      avatarUrl: null,
      backgroundKey: "aurora",
      backgroundUrl: null,
    });
    setNewName("");
    setCreating(false);
  };

  return (
    <div
      style={{
        position: "relative",
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: 36,
        overflow: "hidden",
      }}
    >
      <ProfileBackgroundLayer profile={previewProfile} />

      <div
        style={{
          position: "relative",
          zIndex: 2,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 32,
          maxWidth: "100%",
        }}
      >
        <h1 className="q-serif-title" style={{ fontSize: 34 }}>
          {strings.whosWatching}
        </h1>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: 22,
          }}
        >
          {profiles.map((profile) => {
            const focused = hoveredId === profile.id;
            return (
              <button
                key={profile.id}
                onMouseEnter={() => setHoveredId(profile.id)}
                onFocus={() => setHoveredId(profile.id)}
                onClick={() => onSelectProfile(profile.id)}
                style={{
                  position: "relative",
                  width: 170,
                  height: 212,
                  borderRadius: 22,
                  overflow: "hidden",
                  border: focused
                    ? "2px solid rgba(255,255,255,0.92)"
                    : "1px solid rgba(255,255,255,0.16)",
                  transform: focused ? "translateY(-4px) scale(1.03)" : "none",
                  transition: "transform 160ms ease, border-color 160ms ease",
                  boxShadow: focused
                    ? "0 20px 44px rgba(0,0,0,0.55)"
                    : "0 10px 24px rgba(0,0,0,0.35)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 14,
                  padding: 16,
                }}
              >
                <ProfileBackgroundLayer profile={profile} isTile />
                <div style={{ position: "relative", zIndex: 2 }}>
                  <ProfileAvatarCircle profile={profile} size={110} />
                </div>
                <span
                  style={{
                    position: "relative",
                    zIndex: 2,
                    fontSize: 16,
                    fontWeight: focused ? 700 : 600,
                    color: "#fff",
                    maxWidth: "100%",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {profile.name}
                </span>
              </button>
            );
          })}

          {profiles.length < 6 && (
            <button
              onClick={() => setCreating(true)}
              style={{
                width: 170,
                height: 212,
                borderRadius: 22,
                background: "rgba(255,255,255,0.05)",
                border: "1px dashed rgba(255,255,255,0.26)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 12,
                color: "#cbd5e1",
              }}
            >
              <div
                style={{
                  width: 68,
                  height: 68,
                  borderRadius: "999px",
                  background: "rgba(255,255,255,0.08)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Plus size={30} />
              </div>
              <span style={{ fontSize: 15, fontWeight: 600 }}>{strings.createProfile}</span>
            </button>
          )}
        </div>
      </div>

      {creating && (
        <div className="q-modal-backdrop" onClick={() => setCreating(false)}>
          <div className="q-modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="q-modal-header">
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.createProfile}
              </h3>
            </div>
            <div className="q-modal-body">
              <input
                className="q-input"
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreate();
                }}
                placeholder={strings.profileName}
              />
            </div>
            <div className="q-modal-footer">
              <button className="q-btn" onClick={() => setCreating(false)}>
                {strings.cancelBtn}
              </button>
              <button className="q-btn primary" onClick={handleCreate}>
                {strings.createBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
