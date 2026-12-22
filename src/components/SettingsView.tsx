import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  FileText,
  Folder,
  Image,
  Info,
  Keyboard,
  Lock,
  LogOut,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  User,
} from "lucide-react";
import { APP_ICON_OPTIONS, AppIconOption, resolveAppIconOption } from "../data/appIcons";
import { CRYSTAL_THEMES, AppThemePreset } from "../data/themes";
import {
  formatUpdateBytes,
  PublicUpdateState,
  UpdateChannel,
} from "../data/updatePolicy";
import { getUpdateErrorMessage, UpdateDownloadProgressBar } from "./UpdateDialogs";
import { isProfileLocked, requiresPinForManage } from "../data/pinPolicy";
import {
  applyAddonOrder,
  setCollectionPinned,
  setHiddenCatalogKey,
  upsertById,
  upsertCollectionFolder,
} from "../data/stateReplay";
import {
  DEFAULT_LINK_SETTINGS,
  PublicLinkSettings,
} from "../data/deepLinkPolicy";
import {
  accountConfirmStartFresh,
  accountDelete,
  accountReauthenticate,
  accountSignIn,
  accountSignOut,
  accountSyncNow,
  backupExportV1,
  backupPreview,
  BackupPreview,
  backupRestoreV1,
  backupUnlockPreview,
  buildDiagnosticReport,
  deepLinkGetSettings,
  deepLinkSetStremioHandler,
  DEFAULT_TRAY_SETTINGS,
  exportQuern1Code,
  exportStateBackup,
  importFromStremio,
  importQuern1Code,
  importStateBackup,
  installAddonUrl,
  installPluginRepo,
  profileVerifyPin,
  PublicTraySettings,
  recordPluginRepoDeletion,
  recordProgressDeletions,
  refreshAllAddons,
  refreshPluginRepos,
  setWindowAppIcon,
  tmdbGetStatus,
  TmdbPublicStatus,
  tmdbSaveUserConfig,
  tmdbTestConnection,
  TraktDeviceCode,
  traktDisconnect,
  traktGetStatus,
  traktPollDeviceToken,
  TraktPublicStatus,
  traktRequestDeviceCode,
  traktSaveCredentials,
  trayGetSettings,
  trayQuitApp,
  traySetCloseToTray,
  traySetKeepPlayingInTray,
  traySetStartWithWindows,
} from "../data/storage";
import { APP_LANGUAGES, QuernStrings } from "../i18n/strings";
import {
  CardCornerPreset,
  CardShapePreset,
  CardSizePreset,
  ContinueWatchingAction,
  ContinueWatchingSort,
  DesktopRuntimeInfo,
  DesktopState,
  HomeCollection,
  NavigationStyle,
  PublicAccountState,
  SafeModeState,
  UserProfile,
} from "../model/state";
import { CollectionTmdbFolderAdder } from "./CollectionTmdbFolderAdder";
import {
  AUDIO_LANGUAGE_OPTIONS,
  removeSeriesPreferencesForProfile,
  resolveAudioLanguage,
} from "../data/seriesPreferences";
import { DebridIntegrationsPanel } from "./DebridIntegrationsPanel";
import { EditProfileModal } from "./EditProfileModal";
import { GemIcon, GemIconName } from "./GemIcon";
import { MediaServersPanel } from "./MediaServersPanel";
import { PinKeypadModal } from "./PinKeypadModal";
import { ProfileAvatarCircle, ProfileAvatarPicker } from "./ProfileAvatar";
import { ProfileBackgroundPicker } from "./ProfileBackground";

export type SettingsSection =
  | "account"
  | "profile"
  | "addons"
  | "appearance"
  | "layout"
  | "playback"
  | "integrations"
  | "advanced"
  | "about";

interface SearchEntry {
  titleEn: string;
  titleAr: string;
  keywords: string;
  section: SettingsSection;
  subTab?: "addons" | "plugins" | "servers";
}

const SEARCH_INDEX: SearchEntry[] = [
  { titleEn: "Quern Account & Cloud Sync", titleAr: "حساب Quern والمزامنة", keywords: "account login sign in sync email password حساب مزامنة تسجيل", section: "account" },
  { titleEn: "Export / Import JSON Backup", titleAr: "تصدير واستيراد نسخة JSON", keywords: "backup export import json نسخة احتياطية", section: "account" },
  { titleEn: "Profiles & Crystal Avatars", titleAr: "البروفايلات وصور الكريستال", keywords: "profile avatar picture monogram بروفايل صورة", section: "profile" },
  { titleEn: "Stremio Addons & Catalogs", titleAr: "إضافات Stremio والكتالوجات", keywords: "addon stremio manifest catalog إضافة كتالوج", section: "addons", subTab: "addons" },
  { titleEn: "Plugins & Repositories", titleAr: "الإضافات البرمجية والمستودعات", keywords: "plugin repo sandbox javascript مستودع إضافات برمجية", section: "addons", subTab: "plugins" },
  { titleEn: "Personal Media Servers (Jellyfin, Emby, Plex, WebDAV)", titleAr: "خوادم الوسائط الشخصية", keywords: "media server jellyfin emby plex webdav nas lan خادم خوادم", section: "addons", subTab: "servers" },
  { titleEn: "Crystal Themes", titleAr: "سمات الكريستال", keywords: "theme crystal ruby amethyst aurora amber sunset emerald rosegold سمة لون ياقوت جمشت شفق غروب زمرد ذهبي وردي", section: "appearance" },
  { titleEn: "AMOLED Pure Black", titleAr: "أسود نقي AMOLED", keywords: "amoled black dark oled أسود نقي", section: "appearance" },
  { titleEn: "Profile Background", titleAr: "خلفية البروفايل", keywords: "background wallpaper crystal خلفية", section: "appearance" },
  { titleEn: "Language & Interface Size", titleAr: "اللغة وحجم الواجهة", keywords: "language arabic english scale zoom لغة عربي حجم", section: "appearance" },
  { titleEn: "Navigation Style & Auto-Hide Sidebar", titleAr: "نمط التنقّل والشريط الجانبي", keywords: "sidebar top bar autohide nav شريط جانبي علوي", section: "layout" },
  { titleEn: "Card Size, Shape & Corners", titleAr: "حجم وشكل وزوايا البطاقات", keywords: "card poster size shape portrait landscape square corner بطاقة بوستر", section: "layout" },
  { titleEn: "Continue Watching Sort & Action", titleAr: "أكمل المشاهدة", keywords: "continue watching hero ratings labels spoiler hide أكمل المشاهدة حرق", section: "layout" },
  { titleEn: "Collections", titleAr: "المجموعات", keywords: "collection folder pin مجموعة مجلد تثبيت", section: "layout" },
  { titleEn: "Home Row Order", titleAr: "ترتيب صفوف الرئيسية", keywords: "home row order reorder ترتيب صفوف", section: "layout" },
  { titleEn: "Player Engine & External Player", titleAr: "المشغّل المدمج والخارجي", keywords: "player mpv vlc external speed skip مشغل سرعة", section: "playback" },
  { titleEn: "Subtitles Language, Size & Style", titleAr: "إعدادات الترجمة", keywords: "subtitle srt vtt color size delay ترجمة خط", section: "playback" },
  { titleEn: "Integrations & Sync Isolation", titleAr: "التكاملات وعزل المزامنة", keywords: "integrations debrid torbox real-debrid alldebrid premiumize cloud tmdb trakt tv phone تكامل سحابة", section: "integrations" },
  { titleEn: "Safe Mode, Cache & Source Memory", titleAr: "الوضع الآمن والذاكرة المؤقتة", keywords: "safe mode clear cache history source memory وضع آمن مسح", section: "advanced" },
  { titleEn: "Diagnostic Report & Version", titleAr: "تقرير التشخيص والإصدار", keywords: "diagnostic crash report about version license تشخيص أعطال إصدار", section: "about" },
];

const LICENSES_TEXT = `Quern Windows — Open-Source Licenses

• Quern (MIT License)
• Tauri v2, React 19, Vite, hls.js, lucide-react (MIT / Apache-2.0)
• mpv media player (GPLv2+ / LGPLv2.1+)
• Original Quern Crystal Avatars, Backgrounds & Faceted Q Icons — Shadow Studio`;

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      className={`q-toggle ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="q-toggle-thumb" />
    </button>
  );
}

export function SettingsView({
  state,
  account,
  runtime,
  safeMode,
  updateState,
  unlockedProfileId,
  strings,
  initialSection = "account",
  openDiagnosticsOnMount = false,
  onUpdateState,
  onAccountSynced,
  onAddonsChanged,
  onDebridChanged,
  onServersChanged,
  onBrowseWebdav,
  onPlayCloudUrl,
  onRestartNormally,
  onCheckUpdate,
  onSetUpdateChannel,
  onSetShowWhatsNewAfterUpdate,
  onOpenUpdateWhatsNew,
  onStartOrInstallUpdate,
  onCancelUpdateDownload,
  onOpenShortcuts,
}: {
  state: DesktopState;
  account: PublicAccountState;
  runtime: DesktopRuntimeInfo;
  safeMode: SafeModeState;
  updateState: PublicUpdateState;
  unlockedProfileId: string | null;
  strings: QuernStrings;
  initialSection?: SettingsSection;
  openDiagnosticsOnMount?: boolean;
  onUpdateState: (
    updater: (prev: DesktopState) => DesktopState,
    onFirstApply?: (prev: DesktopState, next: DesktopState) => void
  ) => void;
  onAccountSynced: (nextAccount: PublicAccountState, nextState: DesktopState) => void;
  onAddonsChanged: () => void;
  onDebridChanged: () => void;
  onServersChanged: () => void;
  onBrowseWebdav: (serverId: string, serverName: string) => void;
  onPlayCloudUrl: (title: string, url: string, serviceLabel: string) => void;
  onRestartNormally: () => void;
  onCheckUpdate: () => void;
  onSetUpdateChannel: (channel: UpdateChannel) => void;
  onSetShowWhatsNewAfterUpdate: (enabled: boolean) => void;
  onOpenUpdateWhatsNew: () => void;
  onStartOrInstallUpdate: () => void;
  onCancelUpdateDownload: () => void;
  onOpenShortcuts?: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [addonsSubTab, setAddonsSubTab] = useState<"addons" | "plugins" | "servers">("addons");
  const [searchQuery, setSearchQuery] = useState("");
  const [avatarTargetId, setAvatarTargetId] = useState<string | null>(null);
  const [bgTargetId, setBgTargetId] = useState<string | null>(null);
  const [editProfileTargetId, setEditProfileTargetId] = useState<string | null>(null);
  const [confirmDeleteProfileId, setConfirmDeleteProfileId] = useState<string | null>(null);
  const [pinGateTarget, setPinGateTarget] = useState<{
    profile: UserProfile;
    action: "edit" | "avatar" | "background" | "delete";
  } | null>(null);
  const [showLicenses, setShowLicenses] = useState(false);

  // Diagnostic report modal
  const [diagText, setDiagText] = useState<string | null>(null);
  const [diagCopied, setDiagCopied] = useState(false);

  // Account form
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [signOutModal, setSignOutModal] = useState<"closed" | "confirm" | "save_failed">("closed");
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0);
  const [showStartFreshConfirm, setShowStartFreshConfirm] = useState(false);

  // Batch 5 Part B: Full backup v1 state
  const [fbIncludeKeys, setFbIncludeKeys] = useState(false);
  const [fbPass, setFbPass] = useState("");
  const [fbPassRepeat, setFbPassRepeat] = useState("");
  const [fbBusy, setFbBusy] = useState(false);
  const [fbMsg, setFbMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [fbRawJson, setFbRawJson] = useState<string | null>(null);
  const [fbPreview, setFbPreview] = useState<BackupPreview | null>(null);
  const [fbUnlockPass, setFbUnlockPass] = useState("");
  const [fbReplaceWord, setFbReplaceWord] = useState("");
  const [fbShowReplace, setFbShowReplace] = useState(false);

  // Batch 5 Part C: QUERN1 & Stremio import state
  const [q1Code, setQ1Code] = useState("");
  const [q1Busy, setQ1Busy] = useState(false);
  const [q1Msg, setQ1Msg] = useState<{ ok: boolean; text: string } | null>(null);
  const [stEmail, setStEmail] = useState("");
  const [stPass, setStPass] = useState("");
  const [stAuthKey, setStAuthKey] = useState("");
  const [stBusy, setStBusy] = useState(false);
  const [stMsg, setStMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Addon form
  const [addonUrl, setAddonUrl] = useState("");
  const [addonBusy, setAddonBusy] = useState(false);
  const [addonMsg, setAddonMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Plugin repo form
  const [pluginUrl, setPluginUrl] = useState("");
  const [pluginBusy, setPluginBusy] = useState(false);
  const [pluginMsg, setPluginMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Collections form
  const [newColName, setNewColName] = useState("");
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  // TMDB & Trakt Integrations (Step 6 — DPAPI local storage, PC-only Trakt)
  const [tmdbStatus, setTmdbStatus] = useState<TmdbPublicStatus>({
    hasUserKey: false,
    hasSyncedKey: false,
    hasBuiltInKey: false,
    language: "en-US",
  });
  const [tmdbKeyDraft, setTmdbKeyDraft] = useState("");
  const [tmdbLangDraft, setTmdbLangDraft] = useState("en-US");
  const [tmdbBusy, setTmdbBusy] = useState(false);
  const [tmdbMsg, setTmdbMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [traktStatus, setTraktStatus] = useState<TraktPublicStatus>({
    isAuthenticated: false,
    username: null,
    hasClientId: false,
    hasClientSecret: false,
  });
  const [traktClientId, setTraktClientId] = useState("");
  const [traktClientSecret, setTraktClientSecret] = useState("");
  const [traktDevice, setTraktDevice] = useState<TraktDeviceCode | null>(null);
  const [traktExpiresAt, setTraktExpiresAt] = useState<number>(0);
  const [traktBusy, setTraktBusy] = useState(false);
  const [traktMsg, setTraktMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Feature 4: System Tray & Start with Windows settings (both default OFF)
  const [traySettings, setTraySettings] = useState<PublicTraySettings>(DEFAULT_TRAY_SETTINGS);
  const [trayErr, setTrayErr] = useState<string | null>(null);

  useEffect(() => {
    if (section !== "advanced") return;
    void trayGetSettings()
      .then((s) => setTraySettings(s))
      .catch(() => {});
    void deepLinkGetSettings()
      .then((s) => setLinkSettings(s))
      .catch(() => {});
  }, [section]);

  // Feature 5: Opt-in stremio:// protocol handler (default OFF; never steals silently)
  const [linkSettings, setLinkSettings] = useState<PublicLinkSettings>(DEFAULT_LINK_SETTINGS);
  const [stremioConfirmHandler, setStremioConfirmHandler] = useState<string | null>(null);
  const [linkErr, setLinkErr] = useState<string | null>(null);

  useEffect(() => {
    void tmdbGetStatus()
      .then((s) => {
        setTmdbStatus(s);
        setTmdbLangDraft(s.language || "en-US");
      })
      .catch(() => {});
    void traktGetStatus()
      .then((s) => setTraktStatus(s))
      .catch(() => {});
  }, [section]);

  // Poll Trakt device token at Trakt's returned interval until authorized / expired / cancelled
  useEffect(() => {
    if (!traktDevice) return;
    let cancelled = false;
    let currentIntervalMs = Math.max(1, traktDevice.interval) * 1000;
    let timerId: number | null = null;

    const scheduleNext = () => {
      if (cancelled) return;
      if (Date.now() >= traktExpiresAt) {
        setTraktDevice(null);
        setTraktMsg({ ok: false, text: "Trakt device code expired. Please try again." });
        return;
      }
      timerId = window.setTimeout(() => {
        void traktPollDeviceToken(traktDevice.deviceCode)
          .then((res) => {
            if (cancelled) return;
            if (res.status === "authorized") {
              setTraktStatus(res.auth);
              setTraktDevice(null);
              setTraktMsg({
                ok: true,
                text: `Connected to Trakt${res.auth.username ? ` as @${res.auth.username}` : ""}`,
              });
            } else if (res.status === "expired" || res.status === "denied") {
              setTraktDevice(null);
              setTraktMsg({
                ok: false,
                text: res.status === "denied" ? "Trakt authorization was denied." : "Trakt device code expired.",
              });
            } else if (res.status === "slow_down") {
              currentIntervalMs += 5000;
              scheduleNext();
            } else {
              scheduleNext();
            }
          })
          .catch(() => {
            if (!cancelled) scheduleNext();
          });
      }, currentIntervalMs);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [traktDevice, traktExpiresAt]);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    if (openDiagnosticsOnMount) {
      setSection("about");
      void openDiagnostics();
    }
  }, [openDiagnosticsOnMount]);

  const activeProfile =
    state.profiles.find((p) => p.id === state.activeProfileId) ?? state.profiles[0];
  const avatarTarget = state.profiles.find((p) => p.id === avatarTargetId) ?? null;
  const bgTarget = state.profiles.find((p) => p.id === bgTargetId) ?? null;
  const editProfileTarget = state.profiles.find((p) => p.id === editProfileTargetId) ?? null;
  const confirmDeleteProfile =
    state.profiles.find((p) => p.id === confirmDeleteProfileId) ?? null;

  const executeProfileAction = (
    profile: UserProfile,
    action: "edit" | "avatar" | "background" | "delete"
  ) => {
    if (action === "edit") setEditProfileTargetId(profile.id);
    else if (action === "avatar") setAvatarTargetId(profile.id);
    else if (action === "background") setBgTargetId(profile.id);
    else if (action === "delete") setConfirmDeleteProfileId(profile.id);
  };

  const requestManageProfile = (
    profile: UserProfile,
    action: "edit" | "avatar" | "background" | "delete"
  ) => {
    if (requiresPinForManage(profile, unlockedProfileId)) {
      setPinGateTarget({ profile, action });
    } else {
      executeProfileAction(profile, action);
    }
  };

  const updateProfile = (id: string, fn: (p: UserProfile) => UserProfile) => {
    onUpdateState((prev) => ({
      ...prev,
      profiles: prev.profiles.map((p) => (p.id === id ? fn(p) : p)),
    }));
  };

  const openDiagnostics = async () => {
    const text = await buildDiagnosticReport();
    setDiagText(text);
    setDiagCopied(false);
  };

  const copyDiagnostics = async () => {
    if (!diagText) return;
    try {
      await navigator.clipboard.writeText(diagText);
      setDiagCopied(true);
      setTimeout(() => setDiagCopied(false), 2500);
    } catch {
      // ignore
    }
  };

  const handleSignIn = async () => {
    if (!email.trim() || !password) return;
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      const res = await accountSignIn(email, password);
      setPassword("");
      onAccountSynced(res.account, res.state);
      const errs = res.sectionErrors ?? [];
      setAuthMsg({
        ok: errs.length === 0,
        text:
          errs.length === 0
            ? `${strings.signedInAs} ${res.account.email} (${res.state.addons.length} addons, ${res.state.profiles.length} profiles)`
            : `${strings.signedInAs} ${res.account.email} — partial sync errors: ${errs.join("; ")}`,
      });
    } catch (e) {
      setAuthMsg({ ok: false, text: String(e) });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleReauthenticate = async () => {
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      const res = await accountReauthenticate(password);
      setPassword("");
      onAccountSynced(res.account, res.state);
      const errs = res.sectionErrors ?? [];
      setAuthMsg({
        ok: errs.length === 0,
        text:
          errs.length === 0
            ? `${strings.signedInAs} ${res.account.email} (${res.state.addons.length} addons, ${res.state.profiles.length} profiles)`
            : `${strings.signedInAs} ${res.account.email} — partial sync errors: ${errs.join("; ")}`,
      });
    } catch (e) {
      setAuthMsg({ ok: false, text: String(e) });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSyncNow = async () => {
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      const res = await accountSyncNow();
      onAccountSynced(res.account, res.state);
      const errs = res.sectionErrors ?? [];
      setAuthMsg({
        ok: errs.length === 0,
        text:
          errs.length === 0
            ? `Synced (${res.state.addons.length} addons, ${res.state.collections.length} collections, ${res.state.pluginRepos.length} plugin repos)`
            : `Synced with errors: ${errs.join("; ")}`,
      });
    } catch (e) {
      setAuthMsg({ ok: false, text: String(e) });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async (force: boolean) => {
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      const res = await accountSignOut(force);
      setSignOutModal("closed");
      onAccountSynced(res.account, res.state);
    } catch {
      if (!force) {
        setSignOutModal("save_failed");
      } else {
        setSignOutModal("closed");
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      const res = await accountDelete();
      setDeleteStep(0);
      onAccountSynced(res.account, res.state);
    } catch (e) {
      setDeleteStep(0);
      setAuthMsg({ ok: false, text: String(e) });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleInstallAddon = async () => {
    if (!addonUrl.trim()) return;
    setAddonBusy(true);
    setAddonMsg(null);
    try {
      const nextState = await installAddonUrl(addonUrl.trim());
      setAddonUrl("");
      onUpdateState((prev) => ({ ...prev, addons: nextState.addons }));
      onAddonsChanged();
      setAddonMsg({ ok: true, text: `Installed (${nextState.addons.length} total addons)` });
    } catch (e) {
      setAddonMsg({ ok: false, text: String(e) });
    } finally {
      setAddonBusy(false);
    }
  };

  const handleRefreshAddons = async () => {
    setAddonBusy(true);
    setAddonMsg(null);
    try {
      const nextState = await refreshAllAddons();
      onUpdateState((prev) => ({ ...prev, addons: nextState.addons }));
      onAddonsChanged();
      setAddonMsg({ ok: true, text: `Refreshed ${nextState.addons.length} addons` });
    } catch (e) {
      setAddonMsg({ ok: false, text: String(e) });
    } finally {
      setAddonBusy(false);
    }
  };

  const handleInstallPluginRepo = async () => {
    if (!pluginUrl.trim()) return;
    setPluginBusy(true);
    setPluginMsg(null);
    try {
      const nextState = await installPluginRepo(pluginUrl.trim());
      setPluginUrl("");
      onUpdateState((prev) => ({ ...prev, pluginRepos: nextState.pluginRepos }));
      setPluginMsg({ ok: true, text: `Added repository (${nextState.pluginRepos.length} total)` });
    } catch (e) {
      setPluginMsg({ ok: false, text: String(e) });
    } finally {
      setPluginBusy(false);
    }
  };

  const handleRefreshPluginRepos = async () => {
    setPluginBusy(true);
    setPluginMsg(null);
    try {
      const nextState = await refreshPluginRepos();
      onUpdateState((prev) => ({ ...prev, pluginRepos: nextState.pluginRepos }));
      setPluginMsg({ ok: true, text: `Refreshed ${nextState.pluginRepos.length} repositories` });
    } catch (e) {
      setPluginMsg({ ok: false, text: String(e) });
    } finally {
      setPluginBusy(false);
    }
  };

  const handleConfirmStartFresh = async () => {
    const offer = account.freshStartOffer;
    if (!offer) return;
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      const res = await accountConfirmStartFresh(offer.generation, offer.revisions);
      onAccountSynced(res.account, res.state);
      setShowStartFreshConfirm(false);
      const errs = res.sectionErrors ?? [];
      setAuthMsg({
        ok: errs.length === 0,
        text: errs.length ? errs.join(" · ") : "Sync complete.",
      });
    } catch (e) {
      setAuthMsg({ ok: false, text: String(e) });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleFullBackupExport = async () => {
    setFbMsg(null);
    if (fbIncludeKeys) {
      if (!fbPass.trim()) {
        setFbMsg({ ok: false, text: strings.fullBackupPassword });
        return;
      }
      if (fbPass !== fbPassRepeat) {
        setFbMsg({ ok: false, text: strings.fullBackupWrongPassword });
        return;
      }
    }
    setFbBusy(true);
    try {
      const res = await backupExportV1(fbIncludeKeys, fbIncludeKeys ? fbPass : undefined);
      const blob = new Blob([res.json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      setFbPass("");
      setFbPassRepeat("");
      setFbMsg({ ok: true, text: strings.fullBackupSavedMsg });
    } catch (e) {
      setFbMsg({ ok: false, text: String(e) });
    } finally {
      setFbBusy(false);
    }
  };

  const handleFullBackupOpenFile = async (file: File) => {
    setFbMsg(null);
    setFbUnlockPass("");
    setFbReplaceWord("");
    setFbShowReplace(false);
    setFbBusy(true);
    try {
      const text = await file.text();
      const prev = await backupPreview(text);
      setFbRawJson(text);
      setFbPreview(prev);
    } catch (e) {
      setFbRawJson(null);
      setFbPreview(null);
      setFbMsg({ ok: false, text: String(e) });
    } finally {
      setFbBusy(false);
    }
  };

  const handleFullBackupUnlock = async () => {
    if (!fbRawJson) return;
    setFbBusy(true);
    setFbMsg(null);
    try {
      const prev = await backupUnlockPreview(fbRawJson, fbUnlockPass);
      setFbPreview(prev);
      setFbMsg({ ok: true, text: strings.fullBackupUnlockedMsg });
    } catch (e) {
      setFbMsg({ ok: false, text: String(e) });
    } finally {
      setFbBusy(false);
    }
  };

  const handleFullBackupRestore = async (replace: boolean) => {
    if (!fbRawJson || !fbPreview) return;
    setFbBusy(true);
    setFbMsg(null);
    try {
      if (fbPreview.isLegacyPcFormat) {
        const nextState = await importStateBackup(fbRawJson);
        onUpdateState(() => nextState);
        onAddonsChanged();
        setFbPreview(null);
        setFbRawJson(null);
        setFbMsg({ ok: true, text: "Legacy backup imported successfully." });
        return;
      }
      const res = await backupRestoreV1({
        json: fbRawJson,
        password: fbUnlockPass.trim() ? fbUnlockPass : undefined,
        replace,
        confirmation: replace ? fbReplaceWord : "",
      });
      onUpdateState(() => res.state);
      onAddonsChanged();
      onDebridChanged();
      onServersChanged();
      setFbPreview(null);
      setFbRawJson(null);
      setFbUnlockPass("");
      setFbReplaceWord("");
      setFbShowReplace(false);
      const skippedNote = res.skipped.length ? ` · ${strings.fullBackupSkippedLabel}: ${res.skipped.join(", ")}` : "";
      setFbMsg({ ok: true, text: `${res.message}${skippedNote}` });
    } catch (e) {
      setFbMsg({ ok: false, text: String(e) });
    } finally {
      setFbBusy(false);
    }
  };

  const handleExportQuern1 = async () => {
    setQ1Busy(true);
    setQ1Msg(null);
    try {
      const code = await exportQuern1Code();
      setQ1Code(code);
      try { await navigator.clipboard.writeText(code); } catch { /* ignore */ }
      setQ1Msg({ ok: true, text: strings.quern1CopiedMsg });
    } catch (e) {
      setQ1Msg({ ok: false, text: String(e) });
    } finally {
      setQ1Busy(false);
    }
  };

  const handleImportQuern1 = async () => {
    if (!q1Code.trim()) return;
    setQ1Busy(true);
    setQ1Msg(null);
    try {
      const res = await importQuern1Code(q1Code);
      onUpdateState(() => res.state);
      onAddonsChanged();
      setQ1Msg({ ok: true, text: res.message });
    } catch (e) {
      setQ1Msg({ ok: false, text: String(e) });
    } finally {
      setQ1Busy(false);
    }
  };

  const handleImportStremio = async () => {
    setStBusy(true);
    setStMsg(null);
    try {
      const res = await importFromStremio({ email: stEmail, password: stPass, authKey: stAuthKey });
      onUpdateState(() => res.state);
      onAddonsChanged();
      setStPass("");
      setStAuthKey("");
      setStMsg({ ok: true, text: res.message });
    } catch (e) {
      setStMsg({ ok: false, text: String(e) });
    } finally {
      setStBusy(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const json = await exportStateBackup();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `quern-windows-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBackupMsg("Backup exported.");
    } catch (e) {
      setBackupMsg(String(e));
    }
  };

  const handleImportBackup = async (file: File) => {
    try {
      const text = await file.text();
      const nextState = await importStateBackup(text);
      onUpdateState(() => nextState);
      onAddonsChanged();
      setBackupMsg("Backup imported successfully.");
    } catch (e) {
      setBackupMsg(String(e));
    }
  };

  const moveAddon = (idx: number, delta: number) => {
    const target = idx + delta;
    if (idx < 0 || target < 0 || idx >= state.addons.length || target >= state.addons.length) return;
    const targetUrls = state.addons.map((a) => a.manifestUrl);
    const [moved] = targetUrls.splice(idx, 1);
    targetUrls.splice(target, 0, moved);
    onUpdateState((prev) => ({
      ...prev,
      addons: applyAddonOrder(prev.addons, targetUrls),
    }));
    onAddonsChanged();
  };

  const selectCrystalTheme = (preset: AppThemePreset) => {
    const def = CRYSTAL_THEMES.find((t) => t.id === preset) ?? CRYSTAL_THEMES[0];
    onUpdateState((prev) => ({
      ...prev,
      theme: preset,
      profiles: prev.profiles.map((p) =>
        p.id === prev.activeProfileId
          ? { ...p, backgroundKey: def.backgroundKey, backgroundUrl: null }
          : p
      ),
    }));
  };

  const allCatalogEntries = useMemo(
    () =>
      state.addons.flatMap((addon) =>
        addon.catalogs
          .filter((c) => !c.extra.some((e) => e.isRequired && e.name === "search"))
          .map((cat) => ({
            key: `${addon.id}:${cat.type}:${cat.id}`,
            label: cat.name || cat.id,
            addonName: addon.name,
            mediaType: cat.type,
          }))
      ),
    [state.addons]
  );

  // Build ordered list of Home row keys for the Home Row Order editor
  const allOrderableRowKeys = useMemo(() => {
    const defaultKeys = [
      ...state.collections.filter((c) => c.pinned).map((c) => ({
        key: `collection_${c.id}`,
        label: `${c.name} (${strings.collectionsTitle})`,
      })),
      ...allCatalogEntries
        .filter((c) => !state.hiddenCatalogKeys.includes(c.key))
        .map((c) => ({
          key: c.key,
          label: `${c.label} · ${c.addonName}`,
        })),
    ];
    if (!state.homeRowOrder.length) return defaultKeys;
    const byKey = new Map(defaultKeys.map((d) => [d.key, d]));
    const ordered: { key: string; label: string }[] = [];
    const seen = new Set<string>();
    for (const k of state.homeRowOrder) {
      const item = byKey.get(k);
      if (item && !seen.has(k)) {
        ordered.push(item);
        seen.add(k);
      }
    }
    for (const d of defaultKeys) {
      if (!seen.has(d.key)) ordered.push(d);
    }
    return ordered;
  }, [state.collections, state.hiddenCatalogKeys, state.homeRowOrder, allCatalogEntries, strings.collectionsTitle]);

  const moveHomeRow = (idx: number, delta: number) => {
    const target = idx + delta;
    if (target < 0 || target >= allOrderableRowKeys.length) return;
    const keys = allOrderableRowKeys.map((r) => r.key);
    const [moved] = keys.splice(idx, 1);
    keys.splice(target, 0, moved);
    onUpdateState((prev) => ({ ...prev, homeRowOrder: keys }));
  };

  // Exact 9 Settings Groups from Quern v1.10.0+
  const navItems: [SettingsSection, string, GemIconName][] = [
    ["account", strings.secAccount, "ACCOUNT"],
    ["profile", strings.secProfile, "PROFILE"],
    ["addons", strings.secAddons, "ADDONS"],
    ["appearance", strings.secAppearance, "APPEARANCE"],
    ["layout", strings.secLayout, "LAYOUT"],
    ["playback", strings.secPlayback, "PLAYBACK"],
    ["integrations", strings.secIntegrations, "INTEGRATIONS"],
    ["advanced", strings.secAdvanced, "ADVANCED"],
    ["about", strings.secAbout, "ABOUT"],
  ];

  const searchHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return SEARCH_INDEX.filter(
      (entry) =>
        entry.titleEn.toLowerCase().includes(q) ||
        entry.titleAr.toLowerCase().includes(q) ||
        entry.keywords.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  const createCollection = () => {
    const name = newColName.trim();
    if (!name) return;
    const id = `col_${Date.now().toString(36)}`;
    const next: HomeCollection = { id, name, pinned: true, folders: [] };
    onUpdateState((prev) => ({ ...prev, collections: upsertById(prev.collections, next) }));
    setNewColName("");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
        <h1 className="q-serif-title" style={{ fontSize: 30 }}>
          {strings.settingsTitle}
        </h1>

        {/* Bilingual Settings Search */}
        <div style={{ position: "relative", width: "min(340px, 100%)" }}>
          <Search
            size={15}
            style={{
              position: "absolute",
              top: "50%",
              insetInlineStart: 12,
              transform: "translateY(-50%)",
              color: "var(--q-text-muted)",
              pointerEvents: "none",
            }}
          />
          <input
            className="q-input"
            style={{ paddingInlineStart: 36 }}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={strings.settingsSearchPlaceholder}
          />
          {searchHits.length > 0 && (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                insetInlineStart: 0,
                insetInlineEnd: 0,
                zIndex: 30,
                borderRadius: 14,
                background: "var(--q-surface-strong)",
                border: "1px solid var(--q-border-strong)",
                backdropFilter: "blur(20px)",
                padding: 6,
                display: "flex",
                flexDirection: "column",
                gap: 2,
                boxShadow: "0 16px 40px rgba(0,0,0,0.55)",
              }}
            >
              {searchHits.map((hit) => (
                <button
                  key={`${hit.section}_${hit.titleEn}`}
                  className="q-rail-item"
                  style={{ padding: "8px 12px", fontSize: 13 }}
                  onClick={() => {
                    setSection(hit.section);
                    if (hit.subTab) setAddonsSubTab(hit.subTab);
                    setSearchQuery("");
                  }}
                >
                  <span>{state.language === "ar" ? hit.titleAr : hit.titleEn}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="q-settings-layout">
        {/* 9-Group Settings Navigation */}
        <nav className="q-settings-nav">
          {navItems.map(([id, label, iconName]) => (
            <button
              key={id}
              className={`q-rail-item ${section === id ? "active" : ""}`}
              onClick={() => setSection(id)}
            >
              <GemIcon name={iconName} active={section === id} theme={state.theme} size={22} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        {/* Right Pane */}
        <div className="q-settings-content">
          {/* 1. ACCOUNT */}
          {section === "account" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                  {strings.accountTitle}
                </h2>
                <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.65, color: "var(--q-text-muted)" }}>
                  {strings.accountDesc}
                </p>

                {account.isSignedIn ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {account.needsReauth ? (
                      <div
                        style={{
                          padding: "14px 16px",
                          borderRadius: 12,
                          background: "rgba(250,204,21,0.12)",
                          border: "1px solid rgba(250,204,21,0.35)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 14, color: "#fde68a" }}>
                          {strings.sessionExpiredTitle}
                        </div>
                        <div style={{ fontSize: 12.5, color: "#fef3c7", opacity: 0.9 }}>
                          {strings.sessionExpiredDesc}
                        </div>
                        <input
                          className="q-input"
                          type="email"
                          value={account.email}
                          readOnly
                          dir="ltr"
                          style={{ opacity: 0.8 }}
                        />
                        <input
                          className="q-input"
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && password.length >= 8 && !authBusy) {
                              void handleReauthenticate();
                            }
                          }}
                          placeholder={strings.passwordLabel}
                          autoComplete="current-password"
                          dir="ltr"
                        />
                        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                          <button
                            className="q-btn primary"
                            disabled={authBusy || password.length < 8}
                            onClick={() => void handleReauthenticate()}
                          >
                            <span>{strings.signInAgainBtn}</span>
                          </button>
                          <button
                            className="q-btn danger"
                            disabled={authBusy}
                            onClick={() => setSignOutModal("save_failed")}
                          >
                            <LogOut size={15} />
                            <span>{strings.signOutBtn}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div
                          style={{
                            padding: "12px 14px",
                            borderRadius: 12,
                            background: "rgba(16,185,129,0.12)",
                            border: "1px solid rgba(16,185,129,0.32)",
                            fontSize: 13.5,
                          }}
                        >
                          <strong>{strings.signedInAs}:</strong> {account.email}
                        </div>
                        {account.keyMismatch && (
                          <div
                            style={{
                              padding: "14px 16px",
                              borderRadius: 12,
                              background: "rgba(250,204,21,0.12)",
                              border: "1px solid rgba(250,204,21,0.35)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 10,
                            }}
                          >
                            <div style={{ fontWeight: 700, fontSize: 14, color: "#fde68a" }}>
                              {strings.keyMismatchTitle}
                            </div>
                            <div style={{ fontSize: 12.5, color: "#fef3c7", opacity: 0.9 }}>
                              {account.freshStartOffer
                                ? strings.keyMismatchStartFreshDesc
                                : strings.keyMismatchNewerDesc}
                            </div>
                            <input
                              className="q-input"
                              type="password"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              placeholder={strings.passwordLabel}
                              autoComplete="current-password"
                              dir="ltr"
                            />
                            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                              <button
                                className="q-btn primary"
                                disabled={authBusy || password.length < 8}
                                onClick={() => void handleReauthenticate()}
                              >
                                <span>{strings.signInAgainBtn}</span>
                              </button>
                              {account.freshStartOffer && (
                                <button
                                  className="q-btn danger"
                                  disabled={authBusy}
                                  onClick={() => setShowStartFreshConfirm(true)}
                                >
                                  <span>{strings.startFreshBtn}</span>
                                </button>
                              )}
                            </div>
                            {showStartFreshConfirm && account.freshStartOffer && (
                              <div
                                style={{
                                  padding: 12,
                                  borderRadius: 10,
                                  background: "rgba(239,68,68,0.12)",
                                  border: "1px solid rgba(239,68,68,0.4)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 8,
                                }}
                              >
                                <div style={{ fontSize: 12.5, lineHeight: 1.55, color: "#fecaca" }}>
                                  {strings.startFreshWarning}
                                </div>
                                <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
                                  {Object.keys(account.freshStartOffer.revisions).join(", ")}
                                </div>
                                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                  <button
                                    className="q-btn"
                                    autoFocus
                                    disabled={authBusy}
                                    onClick={() => setShowStartFreshConfirm(false)}
                                  >
                                    {strings.cancelBtn}
                                  </button>
                                  <button
                                    className="q-btn danger"
                                    disabled={authBusy}
                                    onClick={() => void handleConfirmStartFresh()}
                                  >
                                    {strings.startFreshConfirmBtn}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                          <button className="q-btn primary" disabled={authBusy} onClick={() => void handleSyncNow()}>
                            <RefreshCw size={15} />
                            <span>{authBusy ? strings.syncingBtn : strings.syncNowBtn}</span>
                          </button>
                          <button className="q-btn danger" disabled={authBusy} onClick={() => setSignOutModal("confirm")}>
                            <LogOut size={15} />
                            <span>{strings.signOutBtn}</span>
                          </button>
                          <button className="q-btn danger" disabled={authBusy} onClick={() => setDeleteStep(1)}>
                            <Trash2 size={15} />
                            <span>{strings.deleteAccountBtn}</span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: 460 }}>
                    <input
                      className="q-input"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={strings.emailLabel}
                    />
                    <input
                      className="q-input"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleSignIn();
                      }}
                      placeholder={strings.passwordLabel}
                    />
                    <div>
                      <button className="q-btn primary" disabled={authBusy} onClick={() => void handleSignIn()}>
                        <span>{authBusy ? strings.signingInBtn : strings.signInBtn}</span>
                      </button>
                    </div>
                  </div>
                )}

                {authMsg && (
                  <div style={{ fontSize: 13, color: authMsg.ok ? "#86efac" : "#fca5a5" }}>
                    {authMsg.text}
                  </div>
                )}
              </section>

              {/* Batch 5 Part B: Full backup v1 (Android-compatible) */}
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <h3 className="q-serif-title" style={{ fontSize: 17, margin: 0 }}>{strings.fullBackupTitle}</h3>
                <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.6, color: "var(--q-text-muted)" }}>
                  {strings.fullBackupDesc}
                </p>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={fbIncludeKeys}
                    onChange={(e) => setFbIncludeKeys(e.target.checked)}
                  />
                  <span>{strings.fullBackupIncludeKeys}</span>
                </label>
                {fbIncludeKeys ? (
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap", maxWidth: 520 }}>
                    <input
                      className="q-input"
                      type="password"
                      value={fbPass}
                      onChange={(e) => setFbPass(e.target.value)}
                      placeholder={strings.fullBackupPassword}
                      autoComplete="new-password"
                    />
                    <input
                      className="q-input"
                      type="password"
                      value={fbPassRepeat}
                      onChange={(e) => setFbPassRepeat(e.target.value)}
                      placeholder={strings.fullBackupPasswordRepeat}
                      autoComplete="new-password"
                    />
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: "#fde68a" }}>{strings.fullBackupLinkWarning}</div>
                )}
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                  <button className="q-btn primary" disabled={fbBusy} onClick={() => void handleFullBackupExport()}>
                    <Download size={15} />
                    <span>{strings.fullBackupExportBtn}</span>
                  </button>
                  <label className="q-btn" style={{ cursor: "pointer" }}>
                    <Upload size={15} />
                    <span>{strings.fullBackupImportBtn}</span>
                    <input
                      type="file"
                      accept=".json"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleFullBackupOpenFile(f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>

                {fbPreview && (
                  <div style={{ padding: 12, borderRadius: 12, background: "rgba(255,255,255,0.04)", border: "1px solid var(--q-border)", display: "flex", flexDirection: "column", gap: 10 }}>
                    {fbPreview.needsPassword ? (
                      <>
                        <div style={{ fontSize: 13 }}>{strings.fullBackupPassword}</div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <input
                            className="q-input"
                            type="password"
                            value={fbUnlockPass}
                            onChange={(e) => setFbUnlockPass(e.target.value)}
                            placeholder={strings.fullBackupPassword}
                            autoComplete="current-password"
                          />
                          <button className="q-btn primary" disabled={fbBusy || !fbUnlockPass} onClick={() => void handleFullBackupUnlock()}>
                            {strings.fullBackupUnlockBtn}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>
                          Profiles {fbPreview.profiles} · Addons {fbPreview.addons} · Favorites {fbPreview.favorites} · Progress {fbPreview.progress} · Servers {fbPreview.servers} · Collections {fbPreview.collections}
                        </div>
                        <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
                          {fbPreview.legacySecrets
                            ? strings.fullBackupHasKeysLegacy
                            : fbPreview.hasSecrets
                              ? strings.fullBackupUnlockedMsg
                              : strings.fullBackupWithoutKeys}
                        </div>
                        {fbPreview.skipped.length > 0 && (
                          <div style={{ fontSize: 12, color: "#fde68a" }}>
                            {strings.fullBackupSkippedLabel}: {fbPreview.skipped.join(", ")}
                          </div>
                        )}
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <button className="q-btn primary" disabled={fbBusy} onClick={() => void handleFullBackupRestore(false)}>
                            {strings.fullBackupMergeBtn}
                          </button>
                          {!fbPreview.isLegacyPcFormat && (
                            <button className="q-btn danger" disabled={fbBusy} onClick={() => setFbShowReplace((v) => !v)}>
                              {strings.fullBackupReplaceBtn}
                            </button>
                          )}
                          <button className="q-btn" disabled={fbBusy} onClick={() => { setFbPreview(null); setFbRawJson(null); setFbShowReplace(false); }}>
                            {strings.cancelBtn}
                          </button>
                        </div>
                        {fbShowReplace && !fbPreview.isLegacyPcFormat && (
                          <div style={{ padding: 10, borderRadius: 10, background: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.4)", display: "flex", flexDirection: "column", gap: 8 }}>
                            <div style={{ fontSize: 12, color: "#fecaca" }}>{strings.fullBackupReplaceWarning}</div>
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                              <input
                                className="q-input"
                                type="text"
                                value={fbReplaceWord}
                                onChange={(e) => setFbReplaceWord(e.target.value)}
                                placeholder={strings.fullBackupReplacePlaceholder}
                                dir="ltr"
                              />
                              <button
                                className="q-btn danger"
                                disabled={fbBusy || fbReplaceWord !== "Replace"}
                                onClick={() => void handleFullBackupRestore(true)}
                              >
                                {strings.fullBackupReplaceBtn}
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {fbMsg && (
                  <div style={{ fontSize: 12.5, color: fbMsg.ok ? "#86efac" : "#fca5a5" }}>{fbMsg.text}</div>
                )}
              </section>

              {/* Batch 5 Part C: QUERN1 portable code */}
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <h3 className="q-serif-title" style={{ fontSize: 17, margin: 0 }}>{strings.quern1Title}</h3>
                <p style={{ margin: 0, fontSize: 12.5, color: "var(--q-text-muted)" }}>{strings.quern1Desc}</p>
                <input
                  className="q-input"
                  type="text"
                  value={q1Code}
                  onChange={(e) => setQ1Code(e.target.value)}
                  placeholder={strings.quern1Placeholder}
                  dir="ltr"
                />
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  <button className="q-btn" disabled={q1Busy} onClick={() => void handleExportQuern1()}>{strings.quern1ExportBtn}</button>
                  <button className="q-btn primary" disabled={q1Busy || !q1Code.trim()} onClick={() => void handleImportQuern1()}>{strings.quern1ImportBtn}</button>
                </div>
                {q1Msg && <div style={{ fontSize: 12.5, color: q1Msg.ok ? "#86efac" : "#fca5a5" }}>{q1Msg.text}</div>}
              </section>

              {/* Batch 5 Part C: Stremio account import */}
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <h3 className="q-serif-title" style={{ fontSize: 17, margin: 0 }}>{strings.stremioImportTitle}</h3>
                <p style={{ margin: 0, fontSize: 12.5, color: "var(--q-text-muted)" }}>{strings.stremioImportDesc}</p>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 460 }}>
                  <input className="q-input" type="email" value={stEmail} onChange={(e) => setStEmail(e.target.value)} placeholder={strings.stremioEmailLabel} dir="ltr" />
                  <input className="q-input" type="password" value={stPass} onChange={(e) => setStPass(e.target.value)} placeholder={strings.stremioPasswordLabel} dir="ltr" />
                  <input className="q-input" type="password" value={stAuthKey} onChange={(e) => setStAuthKey(e.target.value)} placeholder={strings.stremioAuthKeyLabel} dir="ltr" />
                  <div>
                    <button
                      className="q-btn primary"
                      disabled={stBusy || (!stAuthKey.trim() && (!stEmail.trim() || !stPass))}
                      onClick={() => void handleImportStremio()}
                    >
                      {strings.stremioImportBtn}
                    </button>
                  </div>
                </div>
                {stMsg && <div style={{ fontSize: 12.5, color: stMsg.ok ? "#86efac" : "#fca5a5" }}>{stMsg.text}</div>}
              </section>

              {/* Legacy PC backup (read-only compatibility) */}
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                  <button className="q-btn" onClick={() => void handleExportBackup()}>
                    <Download size={15} />
                    <span>{strings.backupExportBtn}</span>
                  </button>
                  <label className="q-btn" style={{ cursor: "pointer" }}>
                    <Upload size={15} />
                    <span>{strings.backupImportBtn}</span>
                    <input
                      type="file"
                      accept=".json"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleImportBackup(f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {backupMsg && <span style={{ fontSize: 12.5, color: "#86efac" }}>{backupMsg}</span>}
                </div>
              </section>
            </div>
          )}

          {/* 2. PROFILE */}
          {section === "profile" && (
            <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.manageProfiles}
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {state.profiles.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 14,
                      padding: "12px 14px",
                      borderRadius: 14,
                      background: "rgba(255,255,255,0.04)",
                      border: p.id === state.activeProfileId ? "1px solid var(--q-focus-ring)" : "1px solid var(--q-border)",
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <ProfileAvatarCircle profile={p} size={46} />
                      <div>
                        <div style={{ fontSize: 15, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}>
                          <span>{p.name}</span>
                          {isProfileLocked(p) && (
                            <span
                              title={strings.pinLockedLabel}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                fontSize: 11,
                                fontWeight: 600,
                                color: "var(--q-focus-ring)",
                                background: "var(--q-accent-soft)",
                                padding: "2px 7px",
                                borderRadius: 999,
                              }}
                            >
                              <Lock size={11} />
                              <span>PIN</span>
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
                          {strings.bgNames[p.backgroundKey ?? ""] ?? p.backgroundKey ?? "Crystal"}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button className="q-btn primary" onClick={() => requestManageProfile(p, "edit")}>
                        <Pencil size={14} />
                        <span>{strings.editProfileTitle}</span>
                      </button>
                      <button className="q-btn" onClick={() => requestManageProfile(p, "avatar")}>
                        <User size={14} />
                        <span>{strings.pictureLabel}</span>
                      </button>
                      <button className="q-btn" onClick={() => requestManageProfile(p, "background")}>
                        <Image size={14} />
                        <span>{strings.backgroundLabel}</span>
                      </button>
                      {state.profiles.length > 1 && (
                        <button
                          className="q-btn danger"
                          onClick={() => requestManageProfile(p, "delete")}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div>
                <button
                  className="q-btn danger"
                  onClick={() => {
                    const profileId = activeProfile.id;
                    onUpdateState(
                      (prev) => ({
                        ...prev,
                        progress: prev.progress.filter((pr) => pr.profileId !== profileId),
                      }),
                      (prev) => {
                        if (account.isSignedIn) {
                          const removed: [string, string][] = prev.progress
                            .filter((pr) => pr.profileId === profileId)
                            .map((pr) => [pr.profileId, pr.contentId]);
                          void recordProgressDeletions(removed);
                        }
                      }
                    );
                  }}
                >
                  <Trash2 size={14} />
                  <span>{strings.clearHistoryBtn}</span>
                </button>
              </div>
            </section>
          )}

          {/* 3. ADDONS & CATALOGS (+ PLUGINS SUB-TAB) */}
          {section === "addons" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="q-pill-row">
                <button
                  className={`q-pill ${addonsSubTab === "addons" ? "active" : ""}`}
                  onClick={() => setAddonsSubTab("addons")}
                >
                  {strings.secAddons} ({state.addons.length})
                </button>
                <button
                  className={`q-pill ${addonsSubTab === "plugins" ? "active" : ""}`}
                  onClick={() => setAddonsSubTab("plugins")}
                >
                  {strings.pluginsTitle} ({state.pluginRepos.reduce((acc, r) => acc + r.plugins.length, 0)})
                </button>
                <button
                  className={`q-pill ${addonsSubTab === "servers" ? "active" : ""}`}
                  onClick={() => setAddonsSubTab("servers")}
                >
                  {strings.mediaServersTab}
                </button>
              </div>

              {addonsSubTab === "servers" ? (
                <MediaServersPanel
                  strings={strings}
                  signedIn={account.isSignedIn}
                  onServersChanged={onServersChanged}
                  onBrowseWebdav={onBrowseWebdav}
                />
              ) : addonsSubTab === "addons" ? (
                <>
                  <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                        {strings.addonsTitle}
                      </h2>
                      {state.addons.length > 0 && (
                        <button className="q-btn" disabled={addonBusy} onClick={() => void handleRefreshAddons()}>
                          <RefreshCw size={14} />
                          <span>{strings.refreshAddonsBtn}</span>
                        </button>
                      )}
                    </div>
                    <p style={{ margin: 0, fontSize: 13.5, color: "var(--q-text-muted)" }}>{strings.addonsDesc}</p>

                    <div style={{ display: "flex", gap: 10 }}>
                      <input
                        className="q-input"
                        value={addonUrl}
                        onChange={(e) => setAddonUrl(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void handleInstallAddon();
                        }}
                        placeholder={strings.addonUrlPlaceholder}
                      />
                      <button className="q-btn primary" disabled={addonBusy} onClick={() => void handleInstallAddon()}>
                        <Plus size={15} />
                        <span>{addonBusy ? strings.installingBtn : strings.installAddonBtn}</span>
                      </button>
                    </div>
                    {addonMsg && (
                      <div style={{ fontSize: 13, color: addonMsg.ok ? "#86efac" : "#fca5a5" }}>
                        {addonMsg.text}
                      </div>
                    )}

                    {state.addons.length === 0 ? (
                      <div style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>{strings.noAddonsInstalled}</div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {state.addons.map((addon, idx) => (
                          <div
                            key={addon.manifestUrl}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 12,
                              padding: "12px 14px",
                              borderRadius: 14,
                              background: "rgba(255,255,255,0.04)",
                              border: "1px solid var(--q-border)",
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: 14, fontWeight: 700 }}>
                                {addon.name}{" "}
                                <span style={{ fontSize: 11.5, color: "var(--q-text-muted)", fontWeight: 400 }}>
                                  v{addon.version}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: "var(--q-text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {addon.catalogs.length} catalogs · {addon.types.join(", ")}
                              </div>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <button className="q-btn" style={{ padding: "6px 8px" }} onClick={() => moveAddon(idx, -1)}>
                                <ArrowUp size={13} />
                              </button>
                              <button className="q-btn" style={{ padding: "6px 8px" }} onClick={() => moveAddon(idx, 1)}>
                                <ArrowDown size={13} />
                              </button>
                              <Toggle
                                checked={addon.enabled}
                                onChange={(val) => {
                                  onUpdateState((prev) => ({
                                    ...prev,
                                    addons: prev.addons.map((a) =>
                                      a.manifestUrl === addon.manifestUrl ? { ...a, enabled: val } : a
                                    ),
                                  }));
                                  onAddonsChanged();
                                }}
                              />
                              <button
                                className="q-btn danger"
                                style={{ padding: "6px 8px" }}
                                onClick={() => {
                                  onUpdateState((prev) => ({
                                    ...prev,
                                    addons: prev.addons.filter((a) => a.manifestUrl !== addon.manifestUrl),
                                  }));
                                  onAddonsChanged();
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {allCatalogEntries.length > 0 && (
                    <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <h3 className="q-serif-title" style={{ fontSize: 18 }}>
                        {strings.manageCatalogsTitle}
                      </h3>
                      <p style={{ margin: 0, fontSize: 13, color: "var(--q-text-muted)" }}>{strings.manageCatalogsDesc}</p>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 280, overflowY: "auto" }}>
                        {allCatalogEntries.map((cat) => {
                          const visible = !state.hiddenCatalogKeys.includes(cat.key);
                          return (
                            <div
                              key={cat.key}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                padding: "8px 12px",
                                borderRadius: 10,
                                background: "rgba(255,255,255,0.03)",
                              }}
                            >
                              <div style={{ fontSize: 13 }}>
                                <strong>{cat.label}</strong>{" "}
                                <span style={{ color: "var(--q-text-muted)" }}>
                                  ({cat.mediaType} · {cat.addonName})
                                </span>
                              </div>
                              <Toggle
                                checked={visible}
                                onChange={(show) => {
                                  onUpdateState((prev) => ({
                                    ...prev,
                                    hiddenCatalogKeys: setHiddenCatalogKey(
                                      prev.hiddenCatalogKeys,
                                      cat.key,
                                      !show
                                    ),
                                  }));
                                  onAddonsChanged();
                                }}
                              />
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              ) : (
                /* PLUGINS SUB-TAB (v1.11.0) */
                <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div>
                      <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                        {strings.pluginsTitle}
                      </h2>
                      <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--q-text-muted)" }}>
                        {strings.pluginsDesc}
                      </p>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{strings.pluginsMasterLabel}</span>
                      <Toggle
                        checked={state.pluginsEnabled}
                        onChange={(v) => onUpdateState((prev) => ({ ...prev, pluginsEnabled: v }))}
                      />
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 10 }}>
                    <input
                      className="q-input"
                      value={pluginUrl}
                      onChange={(e) => setPluginUrl(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleInstallPluginRepo();
                      }}
                      placeholder={strings.pluginRepoPlaceholder}
                    />
                    <button className="q-btn primary" disabled={pluginBusy} onClick={() => void handleInstallPluginRepo()}>
                      <Plus size={15} />
                      <span>{strings.addPluginRepoBtn}</span>
                    </button>
                    {state.pluginRepos.length > 0 && (
                      <button className="q-btn" disabled={pluginBusy} onClick={() => void handleRefreshPluginRepos()}>
                        <RefreshCw size={14} />
                      </button>
                    )}
                  </div>
                  {pluginMsg && (
                    <div style={{ fontSize: 13, color: pluginMsg.ok ? "#86efac" : "#fca5a5" }}>
                      {pluginMsg.text}
                    </div>
                  )}

                  {state.pluginRepos.length === 0 ? (
                    <div style={{ fontSize: 13, color: "var(--q-text-muted)" }}>
                      No plugin repositories added yet.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      {state.pluginRepos.map((repo) => (
                        <div
                          key={repo.id}
                          style={{
                            padding: "14px 16px",
                            borderRadius: 14,
                            background: "rgba(255,255,255,0.04)",
                            border: "1px solid var(--q-border)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 10,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                            <div>
                              <div style={{ fontSize: 14.5, fontWeight: 700 }}>
                                {repo.name} <span style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>v{repo.version}</span>
                              </div>
                              {repo.description && (
                                <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>{repo.description}</div>
                              )}
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              {!repo.acceptedAt && (
                                <button
                                  className="q-btn primary"
                                  style={{ padding: "5px 12px", fontSize: 12 }}
                                  onClick={() => {
                                    const acceptedAt = Date.now();
                                    onUpdateState((prev) => ({
                                      ...prev,
                                      pluginRepos: prev.pluginRepos.map((r) =>
                                        r.id === repo.id ? { ...r, acceptedAt } : r
                                      ),
                                    }));
                                  }}
                                >
                                  Confirm Hosts
                                </button>
                              )}
                              <Toggle
                                checked={repo.enabled}
                                onChange={(val) =>
                                  onUpdateState((prev) => ({
                                    ...prev,
                                    pluginRepos: prev.pluginRepos.map((r) =>
                                      r.id === repo.id ? { ...r, enabled: val } : r
                                    ),
                                  }))
                                }
                              />
                              <button
                                className="q-btn danger"
                                style={{ padding: "6px 8px" }}
                                onClick={() => {
                                  if (account.isSignedIn) {
                                    void recordPluginRepoDeletion(repo.id);
                                  }
                                  onUpdateState((prev) => ({
                                    ...prev,
                                    pluginRepos: prev.pluginRepos.filter((r) => r.id !== repo.id),
                                  }));
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>

                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            {repo.plugins.map((pl) => (
                              <div
                                key={pl.id}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  padding: "8px 12px",
                                  borderRadius: 10,
                                  background: "rgba(0,0,0,0.28)",
                                }}
                              >
                                <div>
                                  <div style={{ fontSize: 13, fontWeight: 600, display: "flex", alignItems: "center", gap: 8 }}>
                                    <span>{pl.name}</span>
                                    <span className="q-badge-plugin">{pl.types.join(" / ")}</span>
                                    {pl.autoDisabled && (
                                      <span className="q-badge-suspect">Paused (3 failures)</span>
                                    )}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>
                                    Hosts: {pl.hosts.join(", ") || "none"}
                                  </div>
                                </div>
                                <Toggle
                                  checked={pl.enabled && !pl.autoDisabled}
                                  onChange={(val) =>
                                    onUpdateState((prev) => ({
                                      ...prev,
                                      pluginRepos: prev.pluginRepos.map((r) =>
                                        r.id === repo.id
                                          ? {
                                              ...r,
                                              plugins: r.plugins.map((x) =>
                                                x.id === pl.id
                                                  ? { ...x, enabled: val, autoDisabled: false, consecutiveFailures: 0 }
                                                  : x
                                              ),
                                            }
                                          : r
                                      ),
                                    }))
                                  }
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {/* 4. APPEARANCE (6 Crystal Themes + AMOLED + Profile Background + Language + Scale) */}
          {section === "appearance" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div>
                  <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                    {strings.crystalThemesTitle}
                  </h2>
                  <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--q-text-muted)" }}>
                    {strings.crystalThemesDesc}
                  </p>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
                  {CRYSTAL_THEMES.map((t) => {
                    const active = state.theme === t.id;
                    return (
                      <button
                        key={t.id}
                        onClick={() => selectCrystalTheme(t.id)}
                        style={{
                          position: "relative",
                          height: 86,
                          borderRadius: 14,
                          overflow: "hidden",
                          border: active ? `2px solid ${t.focusRing}` : "1px solid var(--q-border)",
                          background: t.background,
                          textAlign: "start",
                          padding: 12,
                          display: "flex",
                          flexDirection: "column",
                          justifyContent: "flex-end",
                        }}
                      >
                        <img
                          src={`/backgrounds/bg_${t.slug}_land.webp`}
                          alt=""
                          style={{
                            position: "absolute",
                            inset: 0,
                            width: "100%",
                            height: "100%",
                            objectFit: "cover",
                            opacity: 0.72,
                          }}
                        />
                        <div
                          style={{
                            position: "absolute",
                            inset: 0,
                            background: "linear-gradient(180deg, rgba(0,0,0,0.12), rgba(0,0,0,0.82))",
                          }}
                        />
                        <div style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                          <span style={{ fontSize: 13.5, fontWeight: 700, color: "#fff" }}>
                            {state.language === "ar" ? t.nameAr : t.nameEn}
                          </span>
                          <span
                            style={{
                              width: 14,
                              height: 14,
                              borderRadius: 999,
                              background: t.accent,
                              border: "1.5px solid #fff",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {active && <Check size={9} color={t.onAccent} />}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* AMOLED Pure Black Toggle */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, paddingTop: 4 }}>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{strings.amoledLabel}</div>
                    <div style={{ fontSize: 12.5, color: "var(--q-text-muted)" }}>{strings.amoledDesc}</div>
                  </div>
                  <Toggle
                    checked={state.amoledPureBlack}
                    onChange={(v) => onUpdateState((prev) => ({ ...prev, amoledPureBlack: v }))}
                  />
                </div>
              </section>

              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div>
                  <h2 className="q-serif-title" style={{ fontSize: 18, margin: 0 }}>
                    {strings.appIconTitle}
                  </h2>
                  <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--q-text-muted)" }}>
                    {strings.appIconDesc}
                  </p>
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(148px, 1fr))",
                    gap: 12,
                  }}
                >
                  {APP_ICON_OPTIONS.map((opt) => {
                    const currentIcon = resolveAppIconOption(state.appIcon);
                    const selected = currentIcon === opt.key;
                    const label = state.language === "ar" ? opt.labelAr : opt.labelEn;
                    return (
                      <button
                        key={opt.key}
                        aria-pressed={selected}
                        onClick={() => {
                          const key: AppIconOption = opt.key;
                          onUpdateState((prev) => ({ ...prev, appIcon: key }));
                          void setWindowAppIcon(key).catch(() => {});
                        }}
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 10,
                          padding: "16px 12px",
                          borderRadius: 14,
                          background: selected ? "var(--q-accent-soft)" : "rgba(255,255,255,0.04)",
                          border: selected
                            ? "2px solid var(--q-focus-ring)"
                            : "1px solid var(--q-border)",
                          color: "#fff",
                          cursor: "pointer",
                          textAlign: "center",
                        }}
                      >
                        <div
                          style={{
                            position: "relative",
                            width: 80,
                            height: 80,
                            borderRadius: 18,
                            overflow: "hidden",
                            flexShrink: 0,
                          }}
                        >
                          <img
                            src={opt.background}
                            alt=""
                            style={{
                              position: "absolute",
                              inset: 0,
                              width: "100%",
                              height: "100%",
                              objectFit: "cover",
                              transform: "scale(1.5)",
                            }}
                          />
                          <img
                            src={opt.foreground}
                            alt=""
                            style={{
                              position: "absolute",
                              inset: 0,
                              width: "100%",
                              height: "100%",
                              objectFit: "cover",
                              transform: "scale(1.5)",
                            }}
                          />
                        </div>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 13, fontWeight: 600 }}>
                          <span>{label}</span>
                          {selected && <Check size={14} strokeWidth={2.5} />}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
                  {strings.appIconExeNote}
                </div>
              </section>

              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{strings.languageLabel}</div>
                    <div style={{ fontSize: 12.5, color: "var(--q-text-muted)" }}>{strings.languageDesc}</div>
                  </div>
                  <div className="q-pill-row">
                    {APP_LANGUAGES.map((lang) => (
                      <button
                        key={lang.id}
                        className={`q-pill ${state.language === lang.id ? "active" : ""}`}
                        onClick={() => onUpdateState((prev) => ({ ...prev, language: lang.id }))}
                      >
                        {lang.isRtl ? `${lang.label} (RTL)` : lang.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>
                      {strings.uiScaleLabel}: {state.uiScalePercent}%
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--q-text-muted)" }}>{strings.uiScaleDesc}</div>
                  </div>
                  <div className="q-pill-row">
                    {[75, 85, 90, 100].map((pct) => (
                      <button
                        key={pct}
                        className={`q-pill ${state.uiScalePercent === pct ? "active" : ""}`}
                        onClick={() => onUpdateState((prev) => ({ ...prev, uiScalePercent: pct }))}
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 10 }}>
                    {strings.chooseBackground} ({activeProfile.name})
                  </div>
                  <ProfileBackgroundPicker
                    selectedKey={activeProfile.backgroundKey}
                    customUrl={activeProfile.backgroundUrl}
                    strings={strings}
                    onSelectPreset={(key) =>
                      updateProfile(activeProfile.id, (p) => ({ ...p, backgroundKey: key, backgroundUrl: null }))
                    }
                    onApplyCustomUrl={(url) =>
                      updateProfile(activeProfile.id, (p) => ({ ...p, backgroundUrl: url }))
                    }
                  />
                </div>
              </section>
            </div>
          )}

          {/* 5. LAYOUT (Nav Style + Cards + Continue Watching + Collections + Home Row Order) */}
          {section === "layout" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                  {strings.secLayout}
                </h2>

                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 8 }}>{strings.navStyleLabel}</div>
                  <div className="q-pill-row">
                    {(
                      [
                        ["SIDEBAR_LEFT", strings.navLeft],
                        ["SIDEBAR_COLLAPSED", strings.navAutoHide],
                        ["TOP_BAR", strings.navTopBar],
                      ] as [NavigationStyle, string][]
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        className={`q-pill ${state.navigationStyle === id ? "active" : ""}`}
                        onClick={() =>
                          onUpdateState((prev) => ({
                            ...prev,
                            navigationStyle: id,
                            sidebarAutoHide: id === "SIDEBAR_COLLAPSED",
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {(
                    [
                      [strings.showHeroLabel, state.homePrefs.showHeroBanner, (v: boolean) => ({ showHeroBanner: v })],
                      [strings.showContinueLabel, state.homePrefs.showContinueWatching, (v: boolean) => ({ showContinueWatching: v })],
                      [strings.showRatingsLabel, state.homePrefs.showPosterRatings, (v: boolean) => ({ showPosterRatings: v })],
                      [strings.showLabelsLabel, state.homePrefs.showPosterLabels, (v: boolean) => ({ showPosterLabels: v })],
                    ] as [string, boolean, (v: boolean) => Partial<DesktopState["homePrefs"]>][]
                  ).map(([label, val, patcher]) => (
                    <div key={label} style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <span style={{ fontSize: 13.5 }}>{label}</span>
                      <Toggle
                        checked={val}
                        onChange={(next) =>
                          onUpdateState((prev) => ({
                            ...prev,
                            homePrefs: { ...prev.homePrefs, ...patcher(next) },
                          }))
                        }
                      />
                    </div>
                  ))}
                </div>

                {/* Card Size / Shape / Corner */}
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>{strings.cardSizeLabel}</div>
                    <div className="q-pill-row">
                      {(
                        [
                          ["compact", strings.cardCompact],
                          ["standard", strings.cardStandard],
                          ["large", strings.cardLarge],
                          ["xlarge", strings.cardXLarge],
                        ] as [CardSizePreset, string][]
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          className={`q-pill ${state.homePrefs.cardSize === id ? "active" : ""}`}
                          onClick={() =>
                            onUpdateState((prev) => ({ ...prev, homePrefs: { ...prev.homePrefs, cardSize: id } }))
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>{strings.cardShapeLabel}</div>
                    <div className="q-pill-row">
                      {(
                        [
                          ["portrait", strings.shapePortrait],
                          ["landscape", strings.shapeLandscape],
                          ["square", strings.shapeSquare],
                        ] as [CardShapePreset, string][]
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          className={`q-pill ${state.homePrefs.cardShape === id ? "active" : ""}`}
                          onClick={() =>
                            onUpdateState((prev) => ({ ...prev, homePrefs: { ...prev.homePrefs, cardShape: id } }))
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>{strings.cardCornerLabel}</div>
                    <div className="q-pill-row">
                      {(
                        [
                          ["sharp", strings.cornerSharp],
                          ["rounded", strings.cornerRounded],
                          ["extra_rounded", strings.cornerExtraRounded],
                        ] as [CardCornerPreset, string][]
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          className={`q-pill ${state.homePrefs.cardCorner === id ? "active" : ""}`}
                          onClick={() =>
                            onUpdateState((prev) => ({ ...prev, homePrefs: { ...prev.homePrefs, cardCorner: id } }))
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>{strings.cwSortLabel}</div>
                    <div className="q-pill-row">
                      {(
                        [
                          ["recent", strings.cwSortRecent],
                          ["progress_desc", strings.cwSortProgress],
                          ["title_az", strings.cwSortTitle],
                        ] as [ContinueWatchingSort, string][]
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          className={`q-pill ${state.homePrefs.continueWatchingSort === id ? "active" : ""}`}
                          onClick={() =>
                            onUpdateState((prev) => ({
                              ...prev,
                              homePrefs: { ...prev.homePrefs, continueWatchingSort: id },
                            }))
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>{strings.cwActionLabel}</div>
                    <div className="q-pill-row">
                      {(
                        [
                          ["open_details", strings.cwActionDetails],
                          ["resume_direct", strings.cwActionResume],
                        ] as [ContinueWatchingAction, string][]
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          className={`q-pill ${state.homePrefs.continueWatchingAction === id ? "active" : ""}`}
                          onClick={() =>
                            onUpdateState((prev) => ({
                              ...prev,
                              homePrefs: { ...prev.homePrefs, continueWatchingAction: id },
                            }))
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, paddingTop: 6 }}>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.spoilerShieldLabel}</div>
                      <div style={{ fontSize: 12, color: "var(--q-text-muted)", marginTop: 2 }}>
                        {strings.spoilerShieldDesc}
                      </div>
                    </div>
                    <Toggle
                      checked={Boolean(state.homePrefs.hideEpisodeSpoilers)}
                      onChange={(val) =>
                        onUpdateState((prev) => ({
                          ...prev,
                          homePrefs: { ...prev.homePrefs, hideEpisodeSpoilers: val },
                        }))
                      }
                    />
                  </div>
                </div>
              </section>

              {/* COLLECTIONS MANAGER (v1.10.0) */}
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Folder size={18} color="var(--q-focus-ring)" />
                  <h3 className="q-serif-title" style={{ fontSize: 18 }}>
                    {strings.collectionsTitle}
                  </h3>
                </div>
                <p style={{ margin: 0, fontSize: 13, color: "var(--q-text-muted)" }}>{strings.collectionsDesc}</p>
                <div style={{ display: "flex", gap: 10 }}>
                  <input
                    className="q-input"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") createCollection();
                    }}
                    placeholder={strings.newCollectionPlaceholder}
                  />
                  <button className="q-btn primary" onClick={createCollection}>
                    <Plus size={15} />
                    <span>{strings.createCollectionBtn}</span>
                  </button>
                </div>

                {state.collections.map((col) => (
                  <div
                    key={col.id}
                    style={{
                      padding: "12px 14px",
                      borderRadius: 14,
                      background: "rgba(255,255,255,0.04)",
                      border: "1px solid var(--q-border)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>
                        {col.name}{" "}
                        {col.pinned && (
                          <span className="q-badge-plugin" style={{ marginInlineStart: 8 }}>
                            {strings.pinnedLabel}
                          </span>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          className="q-btn"
                          style={{ padding: "5px 10px", fontSize: 12 }}
                          onClick={() => {
                            const nextPinned = !col.pinned;
                            onUpdateState((prev) => ({
                              ...prev,
                              collections: setCollectionPinned(prev.collections, col.id, nextPinned),
                            }));
                          }}
                        >
                          <Pin size={13} />
                          <span>{col.pinned ? strings.unpinBtn : strings.pinBtn}</span>
                        </button>
                        <button
                          className="q-btn danger"
                          style={{ padding: "5px 8px" }}
                          onClick={() =>
                            onUpdateState((prev) => ({
                              ...prev,
                              collections: prev.collections.filter((c) => c.id !== col.id),
                            }))
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {col.folders.length > 0 && (
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {col.folders.map((f) => (
                          <span
                            key={f.id}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                              padding: "4px 10px",
                              borderRadius: 999,
                              background: "rgba(0,0,0,0.35)",
                              border: "1px solid var(--q-border)",
                              fontSize: 12,
                            }}
                          >
                            {f.title}
                            <button
                              onClick={() =>
                                onUpdateState((prev) => ({
                                  ...prev,
                                  collections: prev.collections.map((c) =>
                                    c.id === col.id
                                      ? { ...c, folders: c.folders.filter((x) => x.id !== f.id) }
                                      : c
                                  ),
                                }))
                              }
                              style={{ color: "#fca5a5", fontWeight: 700 }}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    {allCatalogEntries.length > 0 && (
                      <select
                        className="q-input"
                        style={{ maxWidth: 340 }}
                        value=""
                        onChange={(e) => {
                          const catKey = e.target.value;
                          if (!catKey) return;
                          const cat = allCatalogEntries.find((x) => x.key === catKey);
                          if (!cat) return;
                          const newFolder = {
                            id: `fld_${Date.now().toString(36)}`,
                            title: cat.label,
                            source: "CATALOG" as const,
                            sourceId: cat.key,
                          };
                          onUpdateState((prev) => ({
                            ...prev,
                            collections: upsertCollectionFolder(prev.collections, col.id, newFolder),
                          }));
                        }}
                      >
                        <option value="">+ {strings.addFolderBtn}…</option>
                        {allCatalogEntries.map((c) => (
                          <option key={c.key} value={c.key} style={{ background: "#0b0d14", color: "#fff" }}>
                            {c.label} ({c.addonName})
                          </option>
                        ))}
                      </select>
                    )}
                    <CollectionTmdbFolderAdder
                      strings={strings}
                      onAddFolder={(newFolder) =>
                        onUpdateState((prev) => ({
                          ...prev,
                          collections: upsertCollectionFolder(prev.collections, col.id, newFolder),
                        }))
                      }
                    />
                  </div>
                ))}
              </section>

              {/* HOME ROW ORDER (v1.9.0+) */}
              {allOrderableRowKeys.length > 1 && (
                <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div>
                      <h3 className="q-serif-title" style={{ fontSize: 18 }}>
                        {strings.homeRowOrderTitle}
                      </h3>
                      <p style={{ margin: "3px 0 0", fontSize: 12.5, color: "var(--q-text-muted)" }}>
                        {strings.homeRowOrderDesc}
                      </p>
                    </div>
                    <button
                      className="q-btn"
                      onClick={() => onUpdateState((prev) => ({ ...prev, homeRowOrder: [] }))}
                    >
                      {strings.resetOrderBtn}
                    </button>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 260, overflowY: "auto" }}>
                    {allOrderableRowKeys.map((r, idx) => (
                      <div
                        key={r.key}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "8px 12px",
                          borderRadius: 10,
                          background: "rgba(255,255,255,0.03)",
                        }}
                      >
                        <span style={{ fontSize: 13 }}>{r.label}</span>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button className="q-btn" style={{ padding: "4px 7px" }} onClick={() => moveHomeRow(idx, -1)}>
                            <ArrowUp size={13} />
                          </button>
                          <button className="q-btn" style={{ padding: "4px 7px" }} onClick={() => moveHomeRow(idx, 1)}>
                            <ArrowDown size={13} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {/* 6. PLAYBACK & SUBTITLES */}
          {section === "playback" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                  {strings.secPlayback}
                </h2>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 8 }}>{strings.preferredPlayerLabel}</div>
                  <div className="q-pill-row">
                    <button
                      className={`q-pill ${state.playbackPrefs.preferredPlayer === "builtin" ? "active" : ""}`}
                      onClick={() =>
                        onUpdateState((prev) => ({
                          ...prev,
                          playbackPrefs: { ...prev.playbackPrefs, preferredPlayer: "builtin" },
                        }))
                      }
                    >
                      {strings.playerBuiltin}
                    </button>
                    <button
                      className={`q-pill ${state.playbackPrefs.preferredPlayer === "external" ? "active" : ""}`}
                      onClick={() =>
                        onUpdateState((prev) => ({
                          ...prev,
                          playbackPrefs: { ...prev.playbackPrefs, preferredPlayer: "external" },
                        }))
                      }
                    >
                      {strings.playerExternal}
                    </button>
                  </div>
                </div>

                {state.playbackPrefs.preferredPlayer === "external" && (
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>{strings.customPlayerPathLabel}</div>
                    <input
                      className="q-input"
                      value={state.playbackPrefs.customExternalPlayerPath}
                      onChange={(e) =>
                        onUpdateState((prev) => ({
                          ...prev,
                          playbackPrefs: { ...prev.playbackPrefs, customExternalPlayerPath: e.target.value },
                        }))
                      }
                      placeholder={strings.customPlayerPathPlaceholder}
                    />
                  </div>
                )}

                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 8 }}>{strings.skipStepLabel}</div>
                  <div className="q-pill-row">
                    {[5, 10, 15, 30].map((sec) => (
                      <button
                        key={sec}
                        className={`q-pill ${state.playbackPrefs.skipStepSec === sec ? "active" : ""}`}
                        onClick={() =>
                          onUpdateState((prev) => ({
                            ...prev,
                            playbackPrefs: { ...prev.playbackPrefs, skipStepSec: sec },
                          }))
                        }
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 8 }}>{strings.defaultSpeedLabel}</div>
                  <div className="q-pill-row">
                    {[0.75, 1, 1.25, 1.5, 2].map((spd) => (
                      <button
                        key={spd}
                        className={`q-pill ${state.playbackPrefs.defaultSpeed === spd ? "active" : ""}`}
                        onClick={() =>
                          onUpdateState((prev) => ({
                            ...prev,
                            playbackPrefs: { ...prev.playbackPrefs, defaultSpeed: spd },
                          }))
                        }
                      >
                        {spd}×
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ fontSize: 13.5 }}>{strings.autoNextEpLabel}</span>
                  <Toggle
                    checked={state.playbackPrefs.autoPlayNextEpisode}
                    onChange={(v) =>
                      onUpdateState((prev) => ({
                        ...prev,
                        playbackPrefs: { ...prev.playbackPrefs, autoPlayNextEpisode: v },
                      }))
                    }
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.skipIntroSettingLabel}</div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>{strings.skipIntroSettingDesc}</div>
                  </div>
                  <Toggle
                    checked={state.playbackPrefs.skipIntroEnabled !== false}
                    onChange={(v) =>
                      onUpdateState((prev) => ({
                        ...prev,
                        playbackPrefs: { ...prev.playbackPrefs, skipIntroEnabled: v },
                      }))
                    }
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.introDbLookupLabel}</div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>{strings.introDbLookupDesc}</div>
                  </div>
                  <Toggle
                    checked={state.playbackPrefs.introDbLookupEnabled !== false}
                    onChange={(v) =>
                      onUpdateState((prev) => ({
                        ...prev,
                        playbackPrefs: { ...prev.playbackPrefs, introDbLookupEnabled: v },
                      }))
                    }
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.skipOutroSettingLabel}</div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>{strings.skipOutroSettingDesc}</div>
                  </div>
                  <Toggle
                    checked={state.playbackPrefs.skipOutroEnabled !== false}
                    onChange={(v) =>
                      onUpdateState((prev) => ({
                        ...prev,
                        playbackPrefs: { ...prev.playbackPrefs, skipOutroEnabled: v },
                      }))
                    }
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <span style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.stillWatchingSettingLabel}</span>
                  <Toggle
                    checked={state.playbackPrefs.stillWatchingEnabled !== false}
                    onChange={(v) =>
                      onUpdateState((prev) => ({
                        ...prev,
                        playbackPrefs: { ...prev.playbackPrefs, stillWatchingEnabled: v },
                      }))
                    }
                  />
                </div>

                {state.playbackPrefs.stillWatchingEnabled !== false && (
                  <div>
                    <div style={{ fontSize: 13, color: "var(--q-text-muted)", marginBottom: 6 }}>
                      {strings.stillWatchingCountLabel}
                    </div>
                    <div className="q-pill-row">
                      {[2, 3, 4].map((count) => (
                        <button
                          key={count}
                          className={`q-pill ${(state.playbackPrefs.stillWatchingEpisodes ?? 3) === count ? "active" : ""}`}
                          onClick={() =>
                            onUpdateState((prev) => ({
                              ...prev,
                              playbackPrefs: { ...prev.playbackPrefs, stillWatchingEpisodes: count },
                            }))
                          }
                        >
                          {strings.episodesCountSuffix.replace("{n}", String(count))}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.seekPreviewsLabel}</div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>{strings.seekPreviewsDesc}</div>
                  </div>
                  <Toggle
                    checked={state.playbackPrefs.seekPreviewImagesEnabled !== false}
                    onChange={(v) =>
                      onUpdateState((prev) => ({
                        ...prev,
                        playbackPrefs: { ...prev.playbackPrefs, seekPreviewImagesEnabled: v },
                      }))
                    }
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.smtcToggleLabel}</div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>{strings.smtcToggleDesc}</div>
                  </div>
                  <Toggle
                    checked={state.playbackPrefs.windowsMediaControls !== false}
                    onChange={(v) =>
                      onUpdateState((prev) => ({
                        ...prev,
                        playbackPrefs: { ...prev.playbackPrefs, windowsMediaControls: v },
                      }))
                    }
                  />
                </div>

                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 4 }}>
                    {strings.prefAudioLangLabel}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--q-text-muted)", marginBottom: 8 }}>
                    {strings.prefAudioLangDesc}
                  </div>
                  <div className="q-pill-row">
                    {AUDIO_LANGUAGE_OPTIONS.map((opt) => {
                      const active = resolveAudioLanguage(state.playbackPrefs.audioLanguage) === opt.id;
                      const label = opt.id === "ORIGINAL" ? strings.audioLangOriginal : opt.nativeLabel;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          className={`q-pill ${active ? "active" : ""}`}
                          onClick={() =>
                            onUpdateState((prev) => ({
                              ...prev,
                              playbackPrefs: { ...prev.playbackPrefs, audioLanguage: opt.id },
                            }))
                          }
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>

              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <h3 className="q-serif-title" style={{ fontSize: 18 }}>
                  {strings.secSubtitles}
                </h3>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>{strings.prefSubLangLabel}</div>
                  <div className="q-pill-row">
                    {(
                      [
                        ["ar", "العربية"],
                        ["en", "English"],
                        ["off", strings.subtitlesOff],
                      ] as const
                    ).map(([code, label]) => (
                      <button
                        key={code}
                        className={`q-pill ${state.subtitlePrefs.preferredLang === code ? "active" : ""}`}
                        onClick={() =>
                          onUpdateState((prev) => ({
                            ...prev,
                            subtitlePrefs: { ...prev.subtitlePrefs, preferredLang: code },
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>
                    {strings.subtitlesSizeLabel}: {state.subtitlePrefs.sizePx}px
                  </div>
                  <div className="q-pill-row">
                    {[22, 26, 28, 34, 40].map((px) => (
                      <button
                        key={px}
                        className={`q-pill ${state.subtitlePrefs.sizePx === px ? "active" : ""}`}
                        onClick={() =>
                          onUpdateState((prev) => ({
                            ...prev,
                            subtitlePrefs: { ...prev.subtitlePrefs, sizePx: px },
                          }))
                        }
                      >
                        {px}px
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>{strings.subtitlesBgLabel}</div>
                  <div className="q-pill-row">
                    {(
                      [
                        ["box", strings.subtitlesBgBox],
                        ["shadow", strings.subtitlesBgShadow],
                        ["none", strings.subtitlesBgNone],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        className={`q-pill ${state.subtitlePrefs.backgroundStyle === id ? "active" : ""}`}
                        onClick={() =>
                          onUpdateState((prev) => ({
                            ...prev,
                            subtitlePrefs: { ...prev.subtitlePrefs, backgroundStyle: id },
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* 7. INTEGRATIONS (Debrid + TMDB + Trakt PC-only) */}
          {section === "integrations" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <DebridIntegrationsPanel
                isSignedIn={account.isSignedIn}
                strings={strings}
                onDebridChanged={onDebridChanged}
                onPlayCloudUrl={onPlayCloudUrl}
              />

              {/* TMDB Card */}
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <h2 className="q-serif-title" style={{ fontSize: 20, margin: 0 }}>
                    TMDB
                  </h2>
                  <span className="q-badge-plugin">
                    {tmdbStatus.hasUserKey
                      ? "User Key (DPAPI)"
                      : tmdbStatus.hasSyncedKey
                        ? "Synced Key (Read-only)"
                        : tmdbStatus.hasBuiltInKey
                          ? "Built-in Key (Images & Cast)"
                          : "Not Configured"}
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: "var(--q-text-muted)" }}>
                  Optional personal TMDB v3 API key or v4 Read Access Token (stored locally with Windows DPAPI). Overrides the built-in key for logos and cast photos.
                </p>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  <input
                    className="q-input"
                    type="password"
                    style={{ flex: 1, minWidth: 240 }}
                    value={tmdbKeyDraft}
                    onChange={(e) => setTmdbKeyDraft(e.target.value)}
                    placeholder={tmdbStatus.hasUserKey ? "Enter new key to replace saved key…" : "TMDB API Key or Bearer Token"}
                  />
                  <select
                    className="q-input"
                    style={{ width: 130 }}
                    value={tmdbLangDraft}
                    onChange={(e) => setTmdbLangDraft(e.target.value)}
                  >
                    <option value="en-US" style={{ background: "#0b0d14", color: "#fff" }}>en-US</option>
                    <option value="ar-SA" style={{ background: "#0b0d14", color: "#fff" }}>ar-SA</option>
                  </select>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    className="q-btn primary"
                    disabled={tmdbBusy || !tmdbKeyDraft.trim()}
                    onClick={() => {
                      setTmdbBusy(true);
                      setTmdbMsg(null);
                      void tmdbSaveUserConfig(tmdbKeyDraft.trim(), tmdbLangDraft)
                        .then((s) => {
                          setTmdbStatus(s);
                          setTmdbKeyDraft("");
                          setTmdbMsg({ ok: true, text: "TMDB user key saved (DPAPI)." });
                        })
                        .catch((e) => setTmdbMsg({ ok: false, text: String(e) }))
                        .finally(() => setTmdbBusy(false));
                    }}
                  >
                    Save Key
                  </button>
                  <button
                    className="q-btn"
                    disabled={tmdbBusy || !tmdbKeyDraft.trim()}
                    onClick={() => {
                      setTmdbBusy(true);
                      setTmdbMsg(null);
                      void tmdbTestConnection(tmdbKeyDraft.trim())
                        .then((msg) => setTmdbMsg({ ok: true, text: msg }))
                        .catch((e) => setTmdbMsg({ ok: false, text: String(e) }))
                        .finally(() => setTmdbBusy(false));
                    }}
                  >
                    Test Connection
                  </button>
                  {tmdbStatus.hasUserKey && (
                    <button
                      className="q-btn danger"
                      disabled={tmdbBusy}
                      onClick={() => {
                        setTmdbBusy(true);
                        setTmdbMsg(null);
                        void tmdbSaveUserConfig("", tmdbLangDraft)
                          .then((s) => {
                            setTmdbStatus(s);
                            setTmdbMsg({ ok: true, text: "Local TMDB user key cleared." });
                          })
                          .catch((e) => setTmdbMsg({ ok: false, text: String(e) }))
                          .finally(() => setTmdbBusy(false));
                      }}
                    >
                      Clear Local Key
                    </button>
                  )}
                </div>
                {tmdbMsg && (
                  <div style={{ fontSize: 12.5, color: tmdbMsg.ok ? "#86efac" : "#fca5a5" }}>
                    {tmdbMsg.text}
                  </div>
                )}
              </section>

              {/* Trakt Card (PC-only) */}
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <h2 className="q-serif-title" style={{ fontSize: 20, margin: 0 }}>
                    Trakt (PC-only)
                  </h2>
                  <span className="q-badge-plugin">
                    {traktStatus.isAuthenticated
                      ? `Connected${traktStatus.username ? ` · @${traktStatus.username}` : ""}`
                      : "Not Connected"}
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: "var(--q-text-muted)" }}>
                  Scrobbles playback start, pause, and stop (marks watched at ≥ 80%). Tokens are stored locally with Windows DPAPI and never synced.
                </p>

                {!traktStatus.isAuthenticated ? (
                  <>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      <input
                        className="q-input"
                        style={{ flex: 1, minWidth: 220 }}
                        value={traktClientId}
                        onChange={(e) => setTraktClientId(e.target.value)}
                        placeholder={traktStatus.hasClientId ? "Client ID saved (enter to replace)" : "Trakt Client ID"}
                      />
                      <input
                        className="q-input"
                        type="password"
                        style={{ flex: 1, minWidth: 220 }}
                        value={traktClientSecret}
                        onChange={(e) => setTraktClientSecret(e.target.value)}
                        placeholder={traktStatus.hasClientSecret ? "Client Secret saved (enter to replace)" : "Trakt Client Secret"}
                      />
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        className="q-btn primary"
                        disabled={traktBusy || !traktClientId.trim() || !traktClientSecret.trim()}
                        onClick={() => {
                          setTraktBusy(true);
                          setTraktMsg(null);
                          void traktSaveCredentials(traktClientId.trim(), traktClientSecret.trim())
                            .then(() => traktRequestDeviceCode(traktClientId.trim(), traktClientSecret.trim()))
                            .then((dc) => {
                              setTraktDevice(dc);
                              setTraktExpiresAt(Date.now() + dc.expiresIn * 1000);
                            })
                            .catch((e) => setTraktMsg({ ok: false, text: String(e) }))
                            .finally(() => setTraktBusy(false));
                        }}
                      >
                        Connect Trakt
                      </button>
                    </div>
                    {traktDevice && (
                      <div
                        style={{
                          padding: "14px 16px",
                          borderRadius: 14,
                          background: "rgba(255,255,255,0.05)",
                          border: "1px solid var(--q-focus-ring)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ fontSize: 13, color: "var(--q-text-muted)" }}>
                          Visit <strong>{traktDevice.verificationUrl}</strong> and enter this code:
                        </div>
                        <div
                          style={{
                            fontSize: 28,
                            fontWeight: 800,
                            letterSpacing: "0.14em",
                            color: "#fff",
                            fontFamily: "monospace",
                          }}
                        >
                          {traktDevice.userCode}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <span style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
                            Waiting for authorization… (polling every {traktDevice.interval}s)
                          </span>
                          <button
                            className="q-btn"
                            style={{ padding: "4px 10px", fontSize: 12 }}
                            onClick={() => setTraktDevice(null)}
                          >
                            {strings.cancelBtn}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div>
                    <button
                      className="q-btn danger"
                      disabled={traktBusy}
                      onClick={() => {
                        setTraktBusy(true);
                        void traktDisconnect()
                          .then((s) => {
                            setTraktStatus(s);
                            setTraktMsg({ ok: true, text: "Disconnected from Trakt." });
                          })
                          .catch((e) => setTraktMsg({ ok: false, text: String(e) }))
                          .finally(() => setTraktBusy(false));
                      }}
                    >
                      Disconnect Trakt
                    </button>
                  </div>
                )}

                {traktMsg && (
                  <div style={{ fontSize: 12.5, color: traktMsg.ok ? "#86efac" : "#fca5a5" }}>
                    {traktMsg.text}
                  </div>
                )}
              </section>

              {/* Sync Summary */}
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: "var(--q-text-muted)" }}>
                  {strings.syncIsolationNote}
                </p>
                <div style={{ fontSize: 13, color: "#cbd5e1", lineHeight: 1.7 }}>
                  • Synced Stremio Addons: <strong>{state.addons.length}</strong>
                  <br />
                  • Synced Plugin Repositories: <strong>{state.pluginRepos.length}</strong>
                  <br />
                  • Synced Collections: <strong>{state.collections.length}</strong>
                  <br />
                  • Detected External Player: <strong>{runtime.detectedExternalPlayer ?? "None"}</strong>
                </div>
              </section>
            </div>
          )}

          {/* 8. ADVANCED */}
          {section === "advanced" && (
            <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.secAdvanced}
              </h2>
              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: 12,
                  background: safeMode.safeModeActive ? "rgba(251,191,36,0.12)" : "rgba(255,255,255,0.04)",
                  border: safeMode.safeModeActive ? "1px solid rgba(251,191,36,0.4)" : "1px solid var(--q-border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5 }}>
                  <ShieldAlert size={17} color={safeMode.safeModeActive ? "#fbbf24" : "var(--q-text-muted)"} />
                  <span>
                    Safe Mode: <strong>{safeMode.safeModeActive ? "ACTIVE" : "Off"}</strong>
                  </span>
                </div>
                {safeMode.safeModeActive && (
                  <button className="q-btn primary" onClick={onRestartNormally}>
                    {strings.restartNormallyBtn}
                  </button>
                )}
              </div>

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button
                  className="q-btn danger"
                  onClick={() => onUpdateState((prev) => ({ ...prev, sourceMemory: [] }))}
                >
                  <Trash2 size={14} />
                  <span>Clear Source Memory ({state.sourceMemory.length})</span>
                </button>
                <button
                  className="q-btn danger"
                  onClick={() => {
                    const profileId = activeProfile.id;
                    onUpdateState(
                      (prev) => ({
                        ...prev,
                        progress: prev.progress.filter((pr) => pr.profileId !== profileId),
                      }),
                      (prev) => {
                        if (account.isSignedIn) {
                          const removed: [string, string][] = prev.progress
                            .filter((pr) => pr.profileId === profileId)
                            .map((pr) => [pr.profileId, pr.contentId]);
                          void recordProgressDeletions(removed);
                        }
                      }
                    );
                  }}
                >
                  <Trash2 size={14} />
                  <span>{strings.clearHistoryBtn}</span>
                </button>
              </div>

              <div
                style={{
                  marginTop: 4,
                  paddingTop: 14,
                  borderTop: "1px solid var(--q-border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 14,
                }}
              >
                <div style={{ fontSize: 15, fontWeight: 700 }}>{strings.traySectionTitle}</div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.closeToTrayLabel}</div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>{strings.closeToTrayDesc}</div>
                  </div>
                  <Toggle
                    checked={traySettings.closeToTray}
                    onChange={(v) => {
                      setTrayErr(null);
                      void traySetCloseToTray(v)
                        .then((next) => setTraySettings(next))
                        .catch((e) => setTrayErr(String(e)));
                    }}
                  />
                </div>

                {traySettings.closeToTray && (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.keepPlayingInTrayLabel}</div>
                      <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>{strings.keepPlayingInTrayDesc}</div>
                    </div>
                    <Toggle
                      checked={traySettings.keepPlayingInTray}
                      onChange={(v) => {
                        setTrayErr(null);
                        void traySetKeepPlayingInTray(v)
                          .then((next) => setTraySettings(next))
                          .catch((e) => setTrayErr(String(e)));
                      }}
                    />
                  </div>
                )}

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.startWithWindowsLabel}</div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
                      {safeMode.safeModeActive ? strings.startWithWindowsSafeMode : strings.startWithWindowsDesc}
                    </div>
                  </div>
                  <Toggle
                    checked={traySettings.startWithWindows}
                    onChange={(v) => {
                      if (safeMode.safeModeActive) return;
                      setTrayErr(null);
                      void traySetStartWithWindows(v)
                        .then((next) => setTraySettings(next))
                        .catch((e) => setTrayErr(String(e)));
                    }}
                  />
                </div>

                {trayErr && (
                  <div style={{ fontSize: 12.5, color: "#fca5a5" }}>{trayErr}</div>
                )}

                <div>
                  <button
                    type="button"
                    className="q-btn danger"
                    onClick={() => void trayQuitApp()}
                  >
                    <LogOut size={14} />
                    <span>{strings.quitQuernBtn}</span>
                  </button>
                </div>
              </div>

              <div
                style={{
                  marginTop: 4,
                  paddingTop: 14,
                  borderTop: "1px solid var(--q-border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                <div style={{ fontSize: 15, fontWeight: 700 }}>{strings.linksSectionTitle}</div>
                <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
                  {strings.linksQuernRegisteredDesc}
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{strings.stremioHandlerLabel}</div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
                      {safeMode.safeModeActive ? strings.startWithWindowsSafeMode : strings.stremioHandlerDesc}
                    </div>
                  </div>
                  <Toggle
                    checked={linkSettings.stremioEnabled}
                    onChange={(v) => {
                      if (safeMode.safeModeActive) return;
                      setLinkErr(null);
                      void deepLinkSetStremioHandler(v, false)
                        .then((res) => {
                          if (res.needsConfirm && res.existingHandler) {
                            setStremioConfirmHandler(res.existingHandler);
                          } else {
                            setLinkSettings(res);
                          }
                        })
                        .catch((e) => setLinkErr(String(e)));
                    }}
                  />
                </div>
                {linkErr && (
                  <div style={{ fontSize: 12.5, color: "#fca5a5" }}>{linkErr}</div>
                )}
              </div>
            </section>
          )}

          {/* 9. ABOUT, UPDATES & DIAGNOSTIC REPORT */}
          {section === "about" && (
            <>
              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                  <h2 className="q-serif-title" style={{ fontSize: 20, margin: 0 }}>
                    {strings.updateCardTitle}
                  </h2>
                  <button
                    className="q-btn"
                    disabled={updateState.checking || updateState.download.phase === "downloading"}
                    onClick={onCheckUpdate}
                  >
                    <RefreshCw size={14} />
                    <span>{updateState.checking ? strings.updateCheckingLabel : strings.updateCheckNowBtn}</span>
                  </button>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                  <div style={{ padding: "10px 12px", borderRadius: 10, background: "rgba(255,255,255,0.04)", border: "1px solid var(--q-border)" }}>
                    <div style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>{strings.updateCurrentVersionLabel}</div>
                    <div style={{ fontSize: 15, fontWeight: 700, color: "#fff", marginTop: 2 }}>
                      v{updateState.currentVersion || runtime.appVersion}
                    </div>
                  </div>
                  <div style={{ padding: "10px 12px", borderRadius: 10, background: "rgba(255,255,255,0.04)", border: "1px solid var(--q-border)" }}>
                    <div style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>{strings.updateLatestVersionLabel}</div>
                    <div style={{ fontSize: 15, fontWeight: 700, color: updateState.available ? "var(--q-accent)" : "#fff", marginTop: 2, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span>
                        v{updateState.available ? updateState.available.version : updateState.currentVersion || runtime.appVersion}
                      </span>
                      {updateState.available?.isPrerelease && (
                        <span style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 6px", borderRadius: 999, background: "rgba(251,191,36,0.16)", color: "#fbbf24" }}>
                          {strings.updatePrereleaseBadge}
                        </span>
                      )}
                      {updateState.available && updateState.available.assetSizeBytes > 0 && (
                        <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--q-text-muted)" }}>
                          ({formatUpdateBytes(updateState.available.assetSizeBytes)})
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Channel selector */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: "#fff" }}>{strings.updateChannelLabel}</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`q-btn ${updateState.channel === "STABLE" ? "primary" : ""}`}
                      onClick={() => onSetUpdateChannel("STABLE")}
                    >
                      {strings.updateChannelStable}
                    </button>
                    <button
                      type="button"
                      className={`q-btn ${updateState.channel === "BETA" ? "primary" : ""}`}
                      onClick={() => onSetUpdateChannel("BETA")}
                    >
                      {strings.updateChannelBeta}
                    </button>
                  </div>
                </div>

                {/* Status message after manual check */}
                {!updateState.checking && updateState.manualResult && (
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color:
                        updateState.manualResult === "failed_network" || updateState.manualResult === "failed_rate_limit"
                          ? "#fca5a5"
                          : updateState.manualResult === "update_found"
                            ? "var(--q-focus-ring)"
                            : "#86efac",
                    }}
                  >
                    {updateState.manualResult === "up_to_date"
                      ? strings.updateUpToDate
                      : updateState.manualResult === "update_found" && updateState.available
                        ? strings.updateFoundStatus.split("{version}").join(updateState.available.version)
                        : updateState.manualResult === "failed_rate_limit"
                          ? strings.updateErrorRateLimit
                          : strings.updateErrorNetwork}
                  </div>
                )}

                {/* Progress / error / action buttons when update available */}
                {updateState.download.phase === "downloading" && (
                  <UpdateDownloadProgressBar download={updateState.download} strings={strings} />
                )}

                {updateState.download.phase === "error" && (
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: "#fca5a5" }}>
                    {getUpdateErrorMessage(updateState.download.errorKind, strings)}
                  </div>
                )}

                {updateState.available && (
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                    {updateState.download.phase === "downloading" ? (
                      <button type="button" className="q-btn" onClick={onCancelUpdateDownload}>
                        {strings.updateCancelBtn}
                      </button>
                    ) : (
                      <>
                        <button type="button" className="q-btn primary" onClick={onStartOrInstallUpdate}>
                          <Download size={15} />
                          <span>
                            {updateState.download.phase === "ready"
                              ? strings.updateDownloadReadyBtn
                              : updateState.download.phase === "error"
                                ? strings.updateRetryBtn
                                : strings.updateBtn}
                          </span>
                        </button>
                        <button type="button" className="q-btn" onClick={onOpenUpdateWhatsNew}>
                          {strings.updateWhatsNewBtn}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {/* What's new after update toggle */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 14,
                    paddingTop: 10,
                    borderTop: "1px solid var(--q-border)",
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: "#fff" }}>
                      {strings.updateWhatsNewAfterLabel}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--q-text-muted)", marginTop: 2 }}>
                      {strings.updateWhatsNewAfterDesc}
                    </div>
                  </div>
                  <Toggle
                    checked={updateState.showWhatsNewAfterUpdate}
                    onChange={onSetShowWhatsNewAfterUpdate}
                  />
                </div>
              </section>

              <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.aboutTitle}
              </h2>
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <img
                  src="/shadow_studio_logo.png"
                  alt="SHADOW STUDIO"
                  width={56}
                  height={56}
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: 12,
                    objectFit: "contain",
                    flexShrink: 0,
                    display: "block",
                  }}
                />
                <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 900, color: "#fff", lineHeight: 1.25 }}>
                    Quern Windows v{runtime.appVersion}
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--q-accent)", lineHeight: 1.3 }}>
                    By SHADOW STUDIO
                  </div>
                  <div style={{ fontSize: 12, color: "var(--q-text-muted)", lineHeight: 1.4 }}>
                    {strings.aboutTagline}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--q-text-muted)", lineHeight: 1.4 }}>
                    {strings.introDbOdblCredit}
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button className="q-btn primary" onClick={() => void openDiagnostics()}>
                  <FileText size={15} />
                  <span>{strings.diagnosticReportBtn}</span>
                </button>
                <button className="q-btn" onClick={() => setShowLicenses(true)}>
                  <Info size={15} />
                  <span>{strings.licensesBtn}</span>
                </button>
                {onOpenShortcuts && (
                  <button className="q-btn" onClick={onOpenShortcuts}>
                    <Keyboard size={15} />
                    <span>{strings.shortcutsTitle}</span>
                  </button>
                )}
              </div>

              <div
                style={{
                  marginTop: 4,
                  paddingTop: 12,
                  borderTop: "1px solid var(--q-border)",
                  fontSize: 11.5,
                  lineHeight: 1.7,
                  color: "var(--q-text-muted)",
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4, opacity: 0.9 }}>
                  {strings.aboutTechDetailsLabel}
                </div>
                <div>
                  <strong>Platform:</strong> {runtime.platform}
                </div>
                <div>
                  <strong>Sync Section:</strong> <code>{runtime.syncSection}</code>
                </div>
                <div>
                  <strong>Data Directory:</strong> <code>{runtime.dataDir}</code>
                </div>
              </div>
            </section>
            </>
          )}
        </div>
      </div>

      {/* Avatar Picker Modal */}
      {pinGateTarget && (
        <PinKeypadModal
          profile={pinGateTarget.profile}
          title={pinGateTarget.profile.name}
          subtitle={strings.pinEnterSubtitle}
          strings={strings}
          verifyPin={(raw) => profileVerifyPin(pinGateTarget.profile.id, raw)}
          canDismiss
          onDismiss={() => setPinGateTarget(null)}
          onAccepted={() => {
            const target = pinGateTarget;
            setPinGateTarget(null);
            executeProfileAction(target.profile, target.action);
          }}
        />
      )}

      {confirmDeleteProfile && (
        <div className="q-modal-backdrop" onClick={() => setConfirmDeleteProfileId(null)}>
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
              <button type="button" className="q-btn" onClick={() => setConfirmDeleteProfileId(null)}>
                {strings.cancelBtn}
              </button>
              <button
                type="button"
                className="q-btn danger"
                onClick={() => {
                  const targetId = confirmDeleteProfile.id;
                  setConfirmDeleteProfileId(null);
                  onUpdateState((prev) => {
                    if (prev.profiles.length <= 1) return prev;
                    const remaining = prev.profiles.filter((x) => x.id !== targetId);
                    return {
                      ...prev,
                      profiles: remaining,
                      activeProfileId:
                        prev.activeProfileId === targetId ? remaining[0].id : prev.activeProfileId,
                      seriesPreferences: removeSeriesPreferencesForProfile(
                        prev.seriesPreferences ?? {},
                        targetId
                      ),
                    };
                  });
                }}
              >
                {strings.deleteBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {editProfileTarget && (
        <EditProfileModal
          profile={editProfileTarget}
          canDelete={state.profiles.length > 1}
          strings={strings}
          onClose={() => setEditProfileTargetId(null)}
          onSaveProfile={(updated) =>
            onUpdateState((prev) => ({
              ...prev,
              profiles: upsertById(prev.profiles, updated),
            }))
          }
          onPinStateUpdated={(nextState) =>
            onUpdateState((prev) => ({
              ...prev,
              profiles: nextState.profiles,
            }))
          }
          onDeleteProfile={(profileId) =>
            onUpdateState((prev) => {
              if (prev.profiles.length <= 1) return prev;
              const remaining = prev.profiles.filter((x) => x.id !== profileId);
              return {
                ...prev,
                profiles: remaining,
                activeProfileId:
                  prev.activeProfileId === profileId ? remaining[0].id : prev.activeProfileId,
                seriesPreferences: removeSeriesPreferencesForProfile(
                  prev.seriesPreferences ?? {},
                  profileId
                ),
              };
            })
          }
        />
      )}

      {avatarTarget && (
        <div className="q-modal-backdrop" onClick={() => setAvatarTargetId(null)}>
          <div className="q-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.choosePicture} · {avatarTarget.name}
              </h3>
              <button className="q-btn" onClick={() => setAvatarTargetId(null)}>
                {strings.doneBtn}
              </button>
            </div>
            <ProfileAvatarPicker
              profile={avatarTarget}
              strings={strings}
              onSelectAvatar={(key) =>
                updateProfile(avatarTarget.id, (p) => ({ ...p, avatarKey: key, avatarUrl: null }))
              }
              onSelectMonogram={(tintHex) =>
                updateProfile(avatarTarget.id, (p) => ({
                  ...p,
                  avatarKey: null,
                  avatarUrl: null,
                  avatarColorHex: tintHex,
                }))
              }
              onApplyCustomUrl={(url) =>
                updateProfile(avatarTarget.id, (p) => ({ ...p, avatarUrl: url }))
              }
            />
          </div>
        </div>
      )}

      {/* Background Picker Modal */}
      {bgTarget && (
        <div className="q-modal-backdrop" onClick={() => setBgTargetId(null)}>
          <div className="q-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.chooseBackground} · {bgTarget.name}
              </h3>
              <button className="q-btn" onClick={() => setBgTargetId(null)}>
                {strings.doneBtn}
              </button>
            </div>
            <ProfileBackgroundPicker
              selectedKey={bgTarget.backgroundKey}
              customUrl={bgTarget.backgroundUrl}
              strings={strings}
              onSelectPreset={(key) =>
                updateProfile(bgTarget.id, (p) => ({ ...p, backgroundKey: key, backgroundUrl: null }))
              }
              onApplyCustomUrl={(url) => updateProfile(bgTarget.id, (p) => ({ ...p, backgroundUrl: url }))}
            />
          </div>
        </div>
      )}

      {/* Diagnostic Report Modal (v1.12.0) */}
      {diagText !== null && (
        <div className="q-modal-backdrop" onClick={() => setDiagText(null)}>
          <div className="q-modal" style={{ width: "min(760px, 100%)" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.diagnosticReportTitle}
              </h3>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="q-btn primary" onClick={() => void copyDiagnostics()}>
                  <Copy size={14} />
                  <span>{diagCopied ? strings.copiedLabel : strings.copyReportBtn}</span>
                </button>
                <button className="q-btn" onClick={() => setDiagText(null)}>
                  {strings.closeBtn}
                </button>
              </div>
            </div>
            <pre
              style={{
                margin: 0,
                padding: 14,
                borderRadius: 12,
                background: "rgba(0,0,0,0.55)",
                border: "1px solid var(--q-border)",
                fontSize: 12,
                lineHeight: 1.55,
                color: "#e2e8f0",
                maxHeight: 420,
                overflow: "auto",
                userSelect: "text",
                whiteSpace: "pre-wrap",
              }}
            >
              {diagText}
            </pre>
          </div>
        </div>
      )}

      {/* Sign Out Confirmation & Offline Fallback Modal */}
      {signOutModal !== "closed" && (
        <div className="q-modal-backdrop" onClick={() => !authBusy && setSignOutModal("closed")}>
          <div className="q-modal" style={{ width: "min(480px, 100%)" }} onClick={(e) => e.stopPropagation()}>
            <h3 className="q-serif-title" style={{ fontSize: 20, marginBottom: 10 }}>
              {strings.signOutConfirmTitle}
            </h3>
            <p style={{ margin: "0 0 18px", fontSize: 13.5, lineHeight: 1.65, color: "#cbd5e1" }}>
              {signOutModal === "save_failed" ? strings.signOutSaveFailedBody : strings.signOutConfirmBody}
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button className="q-btn" disabled={authBusy} onClick={() => setSignOutModal("closed")}>
                {strings.cancelBtn}
              </button>
              {signOutModal === "save_failed" ? (
                <button className="q-btn danger" disabled={authBusy} onClick={() => void handleSignOut(true)}>
                  {strings.signOutAnywayBtn}
                </button>
              ) : (
                <button className="q-btn danger" disabled={authBusy} onClick={() => void handleSignOut(false)}>
                  {strings.signOutBtn}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Account Double-Confirmation Modal */}
      {deleteStep > 0 && (
        <div className="q-modal-backdrop" onClick={() => !authBusy && setDeleteStep(0)}>
          <div className="q-modal" style={{ width: "min(480px, 100%)" }} onClick={(e) => e.stopPropagation()}>
            <h3 className="q-serif-title" style={{ fontSize: 20, marginBottom: 10, color: "#fca5a5" }}>
              {deleteStep === 1 ? strings.deleteAccountStep1Title : strings.deleteAccountStep2Title}
            </h3>
            <p style={{ margin: "0 0 18px", fontSize: 13.5, lineHeight: 1.65, color: "#cbd5e1" }}>
              {deleteStep === 1 ? strings.deleteAccountStep1Body : strings.deleteAccountStep2Body}
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button className="q-btn" disabled={authBusy} onClick={() => setDeleteStep(0)}>
                {strings.cancelBtn}
              </button>
              {deleteStep === 1 ? (
                <button className="q-btn danger" disabled={authBusy} onClick={() => setDeleteStep(2)}>
                  {strings.deleteAccountContinueBtn}
                </button>
              ) : (
                <button className="q-btn danger" disabled={authBusy} onClick={() => void handleDeleteAccount()}>
                  {strings.deleteAccountConfirmBtn}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Licenses Modal */}
      {stremioConfirmHandler && (
        <div className="q-modal-backdrop" onClick={() => setStremioConfirmHandler(null)}>
          <div className="q-modal" style={{ width: 480, maxWidth: "92vw" }} onClick={(e) => e.stopPropagation()}>
            <div className="q-modal-header">
              <h3 className="q-serif-title" style={{ fontSize: 18, margin: 0 }}>
                {strings.stremioReplaceTitle}
              </h3>
            </div>
            <div className="q-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13.5, color: "#cbd5e1" }}>
              <div>{strings.stremioReplaceBody}</div>
              <div
                dir="ltr"
                style={{
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "rgba(255,255,255,0.05)",
                  border: "1px solid var(--q-border)",
                  fontSize: 12,
                  wordBreak: "break-all",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                }}
              >
                {stremioConfirmHandler}
              </div>
            </div>
            <div className="q-modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="button" className="q-btn" onClick={() => setStremioConfirmHandler(null)}>
                {strings.cancelBtn}
              </button>
              <button
                type="button"
                className="q-btn primary"
                onClick={() => {
                  setStremioConfirmHandler(null);
                  void deepLinkSetStremioHandler(true, true)
                    .then((res) => setLinkSettings(res))
                    .catch((e) => setLinkErr(String(e)));
                }}
              >
                {strings.stremioReplaceConfirmBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {showLicenses && (
        <div className="q-modal-backdrop" onClick={() => setShowLicenses(false)}>
          <div className="q-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.licensesBtn}
              </h3>
              <button className="q-btn" onClick={() => setShowLicenses(false)}>
                {strings.closeBtn}
              </button>
            </div>
            <pre style={{ margin: 0, fontSize: 12.5, lineHeight: 1.65, color: "#cbd5e1", whiteSpace: "pre-wrap" }}>
              {LICENSES_TEXT}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
