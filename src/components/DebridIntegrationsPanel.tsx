import { useCallback, useEffect, useState } from "react";
import { Cloud, Play, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import {
  DEBRID_SERVICE_LABELS,
  DebridAccountStatus,
  DebridCloudItem,
  DebridServiceType,
  debridCloudItemUrl,
  debridCloudList,
  debridRemoveKey,
  debridSaveKey,
  debridStatusAll,
} from "../data/storage";
import { QuernStrings } from "../i18n/strings";

const SERVICES: DebridServiceType[] = [
  "TORBOX",
  "REAL_DEBRID",
  "ALL_DEBRID",
  "PREMIUMIZE",
];

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(0)} MB`;
}

export function DebridIntegrationsPanel({
  isSignedIn,
  strings,
  onDebridChanged,
  onPlayCloudUrl,
}: {
  isSignedIn: boolean;
  strings: QuernStrings;
  onDebridChanged: () => void;
  onPlayCloudUrl: (title: string, url: string, serviceLabel: string) => void;
}) {
  const [statuses, setStatuses] = useState<Record<DebridServiceType, DebridAccountStatus>>(
    () =>
      Object.fromEntries(
        SERVICES.map((svc) => [
          svc,
          {
            service: svc,
            displayName: DEBRID_SERVICE_LABELS[svc],
            connected: false,
            username: null,
            plan: null,
            expiresAt: null,
            daysRemaining: null,
            expiringSoon: false,
            syncReady: false,
            error: null,
          },
        ])
      ) as Record<DebridServiceType, DebridAccountStatus>
  );
  const [drafts, setDrafts] = useState<Record<DebridServiceType, string>>({
    TORBOX: "",
    REAL_DEBRID: "",
    ALL_DEBRID: "",
    PREMIUMIZE: "",
  });
  const [busyService, setBusyService] = useState<DebridServiceType | null>(null);
  const [invalidMap, setInvalidMap] = useState<Record<string, boolean>>({});

  // Debrid Cloud panel state
  const [cloudItems, setCloudItems] = useState<DebridCloudItem[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [playingCloudId, setPlayingCloudId] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);

  const refreshStatuses = useCallback(async () => {
    const list = await debridStatusAll();
    if (list.length === 0) return;
    setStatuses((prev) => {
      const next = { ...prev };
      for (const s of list) {
        next[s.service] = s;
      }
      return next;
    });
  }, []);

  const refreshCloud = useCallback(async () => {
    setLoadingCloud(true);
    setCloudError(null);
    try {
      const items = await debridCloudList();
      setCloudItems(items);
    } catch {
      setCloudItems([]);
    } finally {
      setLoadingCloud(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatuses();
    void refreshCloud();
  }, [refreshStatuses, refreshCloud]);

  const handleSave = async (service: DebridServiceType) => {
    const raw = drafts[service].trim();
    if (!raw) return;
    setBusyService(service);
    setInvalidMap((prev) => ({ ...prev, [service]: false }));
    try {
      const st = await debridSaveKey(service, raw);
      setStatuses((prev) => ({ ...prev, [service]: st }));
      if (st.connected) {
        setDrafts((prev) => ({ ...prev, [service]: "" }));
        onDebridChanged();
        void refreshCloud();
      } else {
        setInvalidMap((prev) => ({ ...prev, [service]: true }));
      }
    } catch {
      setInvalidMap((prev) => ({ ...prev, [service]: true }));
    } finally {
      setBusyService(null);
    }
  };

  const handleRemove = async (service: DebridServiceType) => {
    setBusyService(service);
    try {
      await debridRemoveKey(service);
      setStatuses((prev) => ({
        ...prev,
        [service]: {
          ...prev[service],
          connected: false,
          username: null,
          plan: null,
          expiresAt: null,
          daysRemaining: null,
          expiringSoon: false,
          error: null,
        },
      }));
      setInvalidMap((prev) => ({ ...prev, [service]: false }));
      onDebridChanged();
      void refreshCloud();
    } finally {
      setBusyService(null);
    }
  };

  const handlePlayCloudItem = async (item: DebridCloudItem) => {
    setPlayingCloudId(`${item.service}:${item.id}`);
    setCloudError(null);
    try {
      const url = await debridCloudItemUrl(item.service, item.id);
      if (url && (url.startsWith("https://") || url.startsWith("http://"))) {
        onPlayCloudUrl(item.name, url, DEBRID_SERVICE_LABELS[item.service]);
      } else {
        setCloudError(strings.debridResolveFailed);
      }
    } finally {
      setPlayingCloudId(null);
    }
  };

  const anyConnected = SERVICES.some((s) => statuses[s].connected);
  const anySyncReady = SERVICES.some((s) => statuses[s].syncReady);
  const queuedItems = cloudItems.filter((i) => !i.ready);
  const readyItems = cloudItems.filter((i) => i.ready);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Debrid Services Cards */}
      <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <h2 className="q-serif-title" style={{ fontSize: 20, margin: 0 }}>
            {strings.debridSectionTitle}
          </h2>
          <button
            type="button"
            className="q-btn"
            style={{ padding: "5px 10px", fontSize: 12 }}
            onClick={() => void refreshStatuses()}
          >
            <RefreshCw size={13} />
            <span>{strings.refreshBtn}</span>
          </button>
        </div>

        {isSignedIn && anyConnected && !anySyncReady && (
          <div
            style={{
              padding: "10px 13px",
              borderRadius: 12,
              background: "rgba(251,191,36,0.10)",
              border: "1px solid rgba(251,191,36,0.34)",
              fontSize: 12.5,
              color: "#fde68a",
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            <ShieldAlert size={15} style={{ flexShrink: 0 }} />
            <span>{strings.debridLocalOnlyNote}</span>
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12 }}>
          {SERVICES.map((svc) => {
            const st = statuses[svc];
            const isBusy = busyService === svc;
            const isInvalid = Boolean(invalidMap[svc] || (!st.connected && st.error));
            const days = st.daysRemaining;
            const expired = days !== null && days < 0;
            const warnExpiry = st.connected && st.expiringSoon;

            return (
              <div
                key={svc}
                style={{
                  padding: "14px 16px",
                  borderRadius: 14,
                  background: "rgba(255,255,255,0.04)",
                  border: warnExpiry
                    ? "1px solid rgba(251,191,36,0.55)"
                    : st.connected
                      ? "1px solid rgba(34,197,94,0.40)"
                      : "1px solid var(--q-border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <strong style={{ fontSize: 15, color: "#fff" }}>{DEBRID_SERVICE_LABELS[svc]}</strong>
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      padding: "2px 9px",
                      borderRadius: 999,
                      background: st.connected
                        ? warnExpiry
                          ? "rgba(251,191,36,0.18)"
                          : "rgba(34,197,94,0.18)"
                        : isInvalid
                          ? "rgba(248,113,113,0.18)"
                          : "rgba(255,255,255,0.08)",
                      color: st.connected
                        ? warnExpiry
                          ? "#fde047"
                          : "#86efac"
                        : isInvalid
                          ? "#fca5a5"
                          : "var(--q-text-muted)",
                    }}
                  >
                    {st.connected
                      ? strings.debridConnected
                      : isInvalid
                        ? strings.debridInvalidKey
                        : strings.debridNotConnected}
                  </span>
                </div>

                {st.connected && (
                  <div style={{ fontSize: 12.5, color: "#cbd5e1", display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {st.username && <span>{st.username}</span>}
                    {st.plan && <span>· {st.plan}</span>}
                    {days !== null && (
                      <span style={{ color: warnExpiry ? "#fde047" : "#86efac", fontWeight: 600 }}>
                        · {expired ? strings.debridExpired : `${days} ${strings.debridDaysRemaining}`}
                      </span>
                    )}
                  </div>
                )}

                {!st.connected && st.error && (
                  <div style={{ fontSize: 12, color: "#fca5a5" }}>{st.error}</div>
                )}

                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    className="q-input"
                    type="password"
                    style={{ flex: 1, minWidth: 0, fontSize: 13 }}
                    value={drafts[svc]}
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [svc]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleSave(svc);
                    }}
                    placeholder={strings.debridKeyPlaceholder}
                  />
                  <button
                    type="button"
                    className="q-btn primary"
                    disabled={isBusy || !drafts[svc].trim()}
                    onClick={() => void handleSave(svc)}
                  >
                    {strings.debridSaveBtn}
                  </button>
                  {st.connected && (
                    <button
                      type="button"
                      className="q-btn danger"
                      disabled={isBusy}
                      title={strings.debridRemoveBtn}
                      onClick={() => void handleRemove(svc)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Debrid Cloud Library Panel (Queue vs Ready) */}
      <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Cloud size={18} color="var(--q-focus-ring)" />
            <h3 className="q-serif-title" style={{ fontSize: 18, margin: 0 }}>
              {strings.debridCloudTitle}
            </h3>
          </div>
          <button
            type="button"
            className="q-btn"
            style={{ padding: "5px 10px", fontSize: 12 }}
            disabled={loadingCloud}
            onClick={() => void refreshCloud()}
          >
            <RefreshCw size={13} />
            <span>{strings.refreshBtn}</span>
          </button>
        </div>

        {cloudError && <div style={{ fontSize: 12.5, color: "#fca5a5" }}>{cloudError}</div>}

        {loadingCloud ? (
          <div style={{ fontSize: 13, color: "var(--q-text-muted)" }}>{strings.debridCloudLoading}</div>
        ) : cloudItems.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--q-text-muted)" }}>{strings.debridCloudEmpty}</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {/* Queue (Downloading / Uncached) */}
            {queuedItems.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#fde047" }}>
                  {strings.debridCloudQueue} ({queuedItems.length})
                </div>
                {queuedItems.map((item) => (
                  <div
                    key={`q_${item.service}_${item.id}`}
                    style={{
                      padding: "10px 13px",
                      borderRadius: 12,
                      background: "rgba(255,255,255,0.03)",
                      border: "1px solid var(--q-border)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: "#fff",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.name}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--q-text-muted)", marginTop: 2 }}>
                        {DEBRID_SERVICE_LABELS[item.service]} · {item.status}
                        {item.size ? ` · ${formatBytes(item.size)}` : ""}
                      </div>
                    </div>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: "#fde047", flexShrink: 0 }}>
                      {item.progressPercent !== null ? `${item.progressPercent}%` : item.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Ready to Play */}
            {readyItems.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#86efac" }}>
                  {strings.debridCloudReady} ({readyItems.length})
                </div>
                {readyItems.map((item) => {
                  const busy = playingCloudId === `${item.service}:${item.id}`;
                  return (
                    <div
                      key={`r_${item.service}_${item.id}`}
                      style={{
                        padding: "10px 13px",
                        borderRadius: 12,
                        background: "rgba(255,255,255,0.04)",
                        border: "1px solid var(--q-border)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13.5,
                            fontWeight: 600,
                            color: "#fff",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.name}
                        </div>
                        <div style={{ fontSize: 12, color: "var(--q-text-muted)", marginTop: 2 }}>
                          {DEBRID_SERVICE_LABELS[item.service]}
                          {item.size ? ` · ${formatBytes(item.size)}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="q-btn primary"
                        disabled={busy}
                        onClick={() => void handlePlayCloudItem(item)}
                        style={{ flexShrink: 0 }}
                      >
                        <Play size={13} fill="currentColor" />
                        <span>{strings.playBtn}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
