import { useState } from "react";
import { Check, Lock, Trash2 } from "lucide-react";
import { MONOGRAM_TINTS } from "../data/avatars";
import { isProfileLocked } from "../data/pinPolicy";
import { profileRemovePin, profileSetPin, profileVerifyPin } from "../data/storage";
import { QuernStrings } from "../i18n/strings";
import { DesktopState, UserProfile, hexNumberToCss, normalizeHttpsUrl } from "../model/state";
import { PinKeypadModal } from "./PinKeypadModal";
import { ProfileAvatarCircle, ProfileAvatarPicker } from "./ProfileAvatar";
import { ProfileBackgroundPicker } from "./ProfileBackground";

type PinFlowState =
  | null
  | { mode: "set_new" }
  | { mode: "set_confirm"; newPin: string; currentPin?: string }
  | { mode: "change_current" }
  | { mode: "change_new"; currentPin: string }
  | { mode: "remove_current" };

export function EditProfileModal({
  profile,
  canDelete,
  strings,
  onClose,
  onSaveProfile,
  onPinStateUpdated,
  onDeleteProfile,
}: {
  profile: UserProfile;
  canDelete: boolean;
  strings: QuernStrings;
  onClose: () => void;
  onSaveProfile: (updated: UserProfile) => void;
  onPinStateUpdated: (nextState: DesktopState) => void;
  onDeleteProfile: (profileId: string) => void;
}) {
  const [draft, setDraft] = useState<UserProfile>({ ...profile });
  const [activeTab, setActiveTab] = useState<"general" | "picture" | "background" | "pin">("general");
  const [pinFlow, setPinFlow] = useState<PinFlowState>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const locked = isProfileLocked(profile);

  const handleSave = () => {
    const cleanName = draft.name.trim().slice(0, 40) || profile.name;
    const cleanAvatarUrl = normalizeHttpsUrl(draft.avatarUrl);
    const cleanBgUrl = normalizeHttpsUrl(draft.backgroundUrl);
    onSaveProfile({
      ...profile,
      name: cleanName,
      avatarColorHex: draft.avatarColorHex,
      avatarKey: draft.avatarKey,
      avatarUrl: cleanAvatarUrl,
      backgroundKey: draft.backgroundKey,
      backgroundUrl: cleanBgUrl,
    });
    onClose();
  };

  return (
    <div className="q-modal-backdrop" onClick={onClose}>
      <div
        className="q-modal"
        style={{ width: 640, maxWidth: "94vw", maxHeight: "88vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="q-modal-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <ProfileAvatarCircle profile={draft} size={52} />
            <div>
              <h3 className="q-serif-title" style={{ fontSize: 20, margin: 0 }}>
                {strings.editProfileTitle}
              </h3>
              <div style={{ fontSize: 12.5, color: "var(--q-text-muted)" }}>{draft.name || profile.name}</div>
            </div>
          </div>
          <div className="q-pill-row" style={{ margin: 0 }}>
            {(
              [
                ["general", strings.profileName],
                ["picture", strings.pictureLabel],
                ["background", strings.backgroundLabel],
                ["pin", strings.pinSectionTitle],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`q-pill ${activeTab === id ? "active" : ""}`}
                onClick={() => setActiveTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="q-modal-body" style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 18 }}>
          {activeTab === "general" && (
            <>
              <div>
                <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                  {strings.profileName}
                </label>
                <input
                  className="q-input"
                  value={draft.name}
                  maxLength={40}
                  onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder={strings.profileName}
                />
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>{strings.ringColorLabel}</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  {MONOGRAM_TINTS.map((tint) => {
                    const selected = draft.avatarColorHex === tint;
                    return (
                      <button
                        key={tint}
                        type="button"
                        onClick={() => setDraft((prev) => ({ ...prev, avatarColorHex: tint }))}
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: "50%",
                          background: hexNumberToCss(tint),
                          border: selected ? "2px solid #fff" : "1px solid rgba(255,255,255,0.22)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {selected && <Check size={14} color="#fff" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {canDelete && (
                <div
                  style={{
                    marginTop: 8,
                    paddingTop: 14,
                    borderTop: "1px solid var(--q-border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                  }}
                >
                  <span style={{ fontSize: 12.5, color: "var(--q-text-muted)" }}>
                    {strings.deleteProfileConfirmBody}
                  </span>
                  <button
                    type="button"
                    className="q-btn danger"
                    onClick={() => setConfirmDelete(true)}
                    style={{ flexShrink: 0 }}
                  >
                    <Trash2 size={14} />
                    <span>{strings.deleteProfileBtn}</span>
                  </button>
                </div>
              )}
            </>
          )}

          {activeTab === "picture" && (
            <ProfileAvatarPicker
              profile={draft}
              strings={strings}
              onSelectAvatar={(key) =>
                setDraft((prev) => ({ ...prev, avatarKey: key, avatarUrl: null }))
              }
              onSelectMonogram={(tintHex) =>
                setDraft((prev) => ({ ...prev, avatarKey: null, avatarUrl: null, avatarColorHex: tintHex }))
              }
              onApplyCustomUrl={(url) =>
                setDraft((prev) => ({ ...prev, avatarUrl: url }))
              }
            />
          )}

          {activeTab === "background" && (
            <ProfileBackgroundPicker
              selectedKey={draft.backgroundKey}
              customUrl={draft.backgroundUrl}
              strings={strings}
              onSelectPreset={(key) =>
                setDraft((prev) => ({ ...prev, backgroundKey: key, backgroundUrl: null }))
              }
              onApplyCustomUrl={(url) =>
                setDraft((prev) => ({ ...prev, backgroundUrl: url }))
              }
            />
          )}

          {activeTab === "pin" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "14px 16px",
                  borderRadius: 14,
                  background: "rgba(255,255,255,0.04)",
                  border: "1px solid var(--q-border)",
                }}
              >
                <Lock size={20} color={locked ? "var(--q-focus-ring)" : "var(--q-text-muted)"} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>
                    {locked ? strings.pinLockedLabel : strings.pinSectionTitle}
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--q-text-muted)", marginTop: 2 }}>
                    {locked ? strings.pinEnabledDesc : strings.pinDisabledDesc}
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                {!locked ? (
                  <button
                    type="button"
                    className="q-btn primary"
                    onClick={() => {
                      setPinError(null);
                      setPinFlow({ mode: "set_new" });
                    }}
                  >
                    <Lock size={14} />
                    <span>{strings.pinSetBtn}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="q-btn primary"
                      onClick={() => {
                        setPinError(null);
                        setPinFlow({ mode: "change_current" });
                      }}
                    >
                      <Lock size={14} />
                      <span>{strings.pinChangeBtn}</span>
                    </button>
                    <button
                      type="button"
                      className="q-btn danger"
                      onClick={() => {
                        setPinError(null);
                        setPinFlow({ mode: "remove_current" });
                      }}
                    >
                      <Trash2 size={14} />
                      <span>{strings.pinRemoveBtn}</span>
                    </button>
                  </>
                )}
              </div>
              {pinError && <div style={{ fontSize: 12.5, color: "#fca5a5" }}>{pinError}</div>}
            </div>
          )}
        </div>

        <div className="q-modal-footer">
          <button type="button" className="q-btn" onClick={onClose}>
            {strings.cancelBtn}
          </button>
          <button type="button" className="q-btn primary" onClick={handleSave}>
            {strings.saveChangesBtn}
          </button>
        </div>
      </div>

      {/* Delete Profile Confirmation */}
      {confirmDelete && (
        <div className="q-modal-backdrop" onClick={() => setConfirmDelete(false)}>
          <div className="q-modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="q-modal-header">
              <h3 className="q-serif-title" style={{ fontSize: 19, margin: 0 }}>
                {strings.deleteProfileConfirmTitle}
              </h3>
            </div>
            <div className="q-modal-body" style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>
              {strings.deleteProfileConfirmBody}
            </div>
            <div className="q-modal-footer">
              <button type="button" className="q-btn" onClick={() => setConfirmDelete(false)}>
                {strings.cancelBtn}
              </button>
              <button
                type="button"
                className="q-btn danger"
                onClick={() => {
                  setConfirmDelete(false);
                  onDeleteProfile(profile.id);
                  onClose();
                }}
              >
                {strings.deleteBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PIN Set / Change / Remove Keypad Flows */}
      {pinFlow?.mode === "set_new" && (
        <PinKeypadModal
          profile={draft}
          title={strings.pinSetBtn}
          subtitle={strings.pinNewSubtitle}
          strings={strings}
          onDismiss={() => setPinFlow(null)}
          onAccepted={(newPin) => {
            setPinError(null);
            setPinFlow({ mode: "set_confirm", newPin });
          }}
        />
      )}

      {pinFlow?.mode === "change_current" && (
        <PinKeypadModal
          profile={draft}
          title={strings.pinChangeBtn}
          subtitle={strings.pinCurrentSubtitle}
          strings={strings}
          verifyPin={(raw) => profileVerifyPin(profile.id, raw)}
          onDismiss={() => setPinFlow(null)}
          onAccepted={(currentPin) => {
            setPinError(null);
            setPinFlow({ mode: "change_new", currentPin });
          }}
        />
      )}

      {pinFlow?.mode === "change_new" && (
        <PinKeypadModal
          profile={draft}
          title={strings.pinChangeBtn}
          subtitle={strings.pinNewSubtitle}
          strings={strings}
          onDismiss={() => setPinFlow(null)}
          onAccepted={(newPin) => {
            setPinError(null);
            setPinFlow({ mode: "set_confirm", newPin, currentPin: pinFlow.currentPin });
          }}
        />
      )}

      {pinFlow?.mode === "set_confirm" && (
        <PinKeypadModal
          profile={draft}
          title={pinFlow.currentPin ? strings.pinChangeBtn : strings.pinSetBtn}
          subtitle={strings.pinConfirmSubtitle}
          strings={strings}
          externalError={pinError}
          onDismiss={() => {
            setPinError(null);
            setPinFlow(null);
          }}
          onAccepted={(confirmPin) => {
            if (confirmPin !== pinFlow.newPin) {
              setPinError(strings.pinMismatchError);
              return;
            }
            const cur = pinFlow.currentPin;
            setPinFlow(null);
            setPinError(null);
            void profileSetPin(profile.id, confirmPin, cur)
              .then((nextState) => onPinStateUpdated(nextState))
              .catch((e) => setPinError(String(e)));
          }}
        />
      )}

      {pinFlow?.mode === "remove_current" && (
        <PinKeypadModal
          profile={draft}
          title={strings.pinRemoveBtn}
          subtitle={strings.pinCurrentSubtitle}
          strings={strings}
          verifyPin={(raw) => profileVerifyPin(profile.id, raw)}
          onDismiss={() => setPinFlow(null)}
          onAccepted={(currentPin) => {
            setPinFlow(null);
            setPinError(null);
            void profileRemovePin(profile.id, currentPin)
              .then((nextState) => onPinStateUpdated(nextState))
              .catch((e) => setPinError(String(e)));
          }}
        />
      )}
    </div>
  );
}
