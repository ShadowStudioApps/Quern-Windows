import { useEffect, useState } from "react";
import { Lock, Pencil, Plus } from "lucide-react";
import { MONOGRAM_TINTS } from "../data/avatars";
import {
  canDismissPickerWithBack,
  isProfileLocked,
  requiresPinForManage,
  requiresPinForSelection,
} from "../data/pinPolicy";
import { profileVerifyPin } from "../data/storage";
import { QuernStrings } from "../i18n/strings";
import { DesktopState, UserProfile } from "../model/state";
import { EditProfileModal } from "./EditProfileModal";
import { PinKeypadModal } from "./PinKeypadModal";
import { ProfileAvatarCircle } from "./ProfileAvatar";
import { ProfileBackgroundLayer } from "./ProfileBackground";

export function ProfilePicker({
  profiles,
  activeProfileId,
  isLaunchGate,
  unlockedProfileId,
  strings,
  onSelectProfile,
  onCreateProfile,
  onSaveProfile,
  onPinStateUpdated,
  onDeleteProfile,
  onDismiss,
}: {
  profiles: UserProfile[];
  activeProfileId: string;
  isLaunchGate: boolean;
  unlockedProfileId: string | null;
  strings: QuernStrings;
  onSelectProfile: (id: string, unlockedNow: boolean) => void;
  onCreateProfile: (profile: UserProfile) => void;
  onSaveProfile: (updated: UserProfile) => void;
  onPinStateUpdated: (nextState: DesktopState) => void;
  onDeleteProfile: (profileId: string) => void;
  onDismiss: () => void;
}) {
  const [hoveredId, setHoveredId] = useState<string>(activeProfileId);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [editMode, setEditMode] = useState(false);
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [pinPrompt, setPinPrompt] = useState<{
    profile: UserProfile;
    purpose: "select" | "edit";
  } | null>(null);

  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
  const previewProfile =
    profiles.find((p) => p.id === hoveredId) ?? activeProfile;
  const editingProfile =
    profiles.find((p) => p.id === editingProfileId) ?? null;

  const canDismiss = canDismissPickerWithBack(
    isLaunchGate,
    activeProfile,
    unlockedProfileId
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !creating && !editingProfile && !pinPrompt) {
        if (editMode) {
          e.preventDefault();
          setEditMode(false);
        } else if (canDismiss && !isLaunchGate) {
          e.preventDefault();
          onDismiss();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [creating, editingProfile, pinPrompt, editMode, canDismiss, isLaunchGate, onDismiss]);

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
      pinCode: null,
    });
    setNewName("");
    setCreating(false);
  };

  const handleTileClick = (profile: UserProfile) => {
    if (editMode) {
      if (requiresPinForManage(profile, unlockedProfileId)) {
        setPinPrompt({ profile, purpose: "edit" });
      } else {
        setEditingProfileId(profile.id);
      }
      return;
    }
    if (requiresPinForSelection(profile, isLaunchGate, unlockedProfileId)) {
      setPinPrompt({ profile, purpose: "select" });
      return;
    }
    onSelectProfile(profile.id, false);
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
          {editMode ? strings.editProfilesBtn : strings.whosWatching}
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
            const locked = isProfileLocked(profile);
            return (
              <button
                key={profile.id}
                onMouseEnter={() => setHoveredId(profile.id)}
                onFocus={() => setHoveredId(profile.id)}
                onClick={() => handleTileClick(profile)}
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
                  {editMode && (
                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        borderRadius: "50%",
                        background: "rgba(9, 11, 17, 0.56)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: "#fff",
                      }}
                    >
                      <Pencil size={26} />
                    </div>
                  )}
                  {locked && (
                    <div
                      title={strings.pinLockedLabel}
                      style={{
                        position: "absolute",
                        bottom: 2,
                        insetInlineEnd: 2,
                        width: 26,
                        height: 26,
                        borderRadius: "50%",
                        background: "rgba(11, 14, 22, 0.92)",
                        border: "1.5px solid rgba(255,255,255,0.32)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: "var(--q-focus-ring)",
                      }}
                    >
                      <Lock size={13} />
                    </div>
                  )}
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

          {!editMode && profiles.length < 6 && (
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

        <div style={{ display: "flex", gap: 12 }}>
          <button
            type="button"
            className={`q-btn ${editMode ? "primary" : ""}`}
            onClick={() => setEditMode((v) => !v)}
          >
            <Pencil size={14} />
            <span>{editMode ? strings.doneEditingBtn : strings.editProfilesBtn}</span>
          </button>
          {!isLaunchGate && canDismiss && !editMode && (
            <button type="button" className="q-btn" onClick={onDismiss}>
              {strings.backBtn}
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

      {pinPrompt && (
        <PinKeypadModal
          profile={pinPrompt.profile}
          title={pinPrompt.profile.name}
          subtitle={strings.pinEnterSubtitle}
          strings={strings}
          verifyPin={(raw) => profileVerifyPin(pinPrompt.profile.id, raw)}
          canDismiss
          onDismiss={() => setPinPrompt(null)}
          onAccepted={() => {
            const target = pinPrompt;
            setPinPrompt(null);
            if (target.purpose === "edit") {
              setEditingProfileId(target.profile.id);
            } else {
              onSelectProfile(target.profile.id, true);
            }
          }}
        />
      )}

      {editingProfile && (
        <EditProfileModal
          profile={editingProfile}
          canDelete={profiles.length > 1}
          strings={strings}
          onClose={() => setEditingProfileId(null)}
          onSaveProfile={onSaveProfile}
          onPinStateUpdated={onPinStateUpdated}
          onDeleteProfile={onDeleteProfile}
        />
      )}
    </div>
  );
}
