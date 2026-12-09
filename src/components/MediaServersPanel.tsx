import React, { useEffect, useState } from "react";
import { FolderOpen, Loader2, Pencil, Plus, Server, Trash2 } from "lucide-react";
import { QuernStrings } from "../i18n/strings";
import {
  MediaServerType,
  PublicMediaServer,
  serversDelete,
  serversList,
  serversSetEnabled,
  serversTestAndSave,
} from "../data/storage";

interface MediaServersPanelProps {
  strings: QuernStrings;
  signedIn: boolean;
  onServersChanged: () => void;
  onBrowseWebdav: (serverId: string, serverName: string) => void;
}

const SERVER_TYPES: Array<{ id: MediaServerType; label: string; placeholderUrl: string }> = [
  { id: "JELLYFIN", label: "Jellyfin", placeholderUrl: "http://192.168.1.10:8096" },
  { id: "EMBY", label: "Emby", placeholderUrl: "http://192.168.1.10:8096" },
  { id: "PLEX", label: "Plex", placeholderUrl: "http://192.168.1.10:32400" },
  { id: "WEBDAV", label: "WebDAV", placeholderUrl: "http://192.168.1.10/dav" },
];

export const MediaServersPanel: React.FC<MediaServersPanelProps> = ({
  strings,
  signedIn,
  onServersChanged,
  onBrowseWebdav,
}) => {
  const [servers, setServers] = useState<PublicMediaServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<PublicMediaServer | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [name, setName] = useState("");
  const [serverType, setServerType] = useState<MediaServerType>("JELLYFIN");
  const [baseUrl, setBaseUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const list = await serversList();
      setServers(list);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const openAdd = () => {
    setEditing(null);
    setName("");
    setServerType("JELLYFIN");
    setBaseUrl("");
    setUsername("");
    setPassword("");
    setToken("");
    setFeedback(null);
    setShowForm(true);
  };

  const openEdit = (srv: PublicMediaServer) => {
    setEditing(srv);
    setName(srv.name);
    setServerType(srv.type);
    setBaseUrl(srv.baseUrl);
    setUsername(srv.username);
    setPassword("");
    setToken("");
    setFeedback(null);
    setShowForm(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim()) return;
    setTesting(true);
    setFeedback(null);
    try {
      const res = await serversTestAndSave({
        id: editing?.id ?? "",
        name: name.trim(),
        type: serverType,
        baseUrl: baseUrl.trim(),
        username: username.trim(),
        password,
        token: token.trim(),
        enabled: editing ? editing.enabled : true,
      });
      if (res.success) {
        setFeedback({ ok: true, msg: res.message });
        setShowForm(false);
        setEditing(null);
        setPassword("");
        setToken("");
        await refresh();
        onServersChanged();
      } else {
        setFeedback({ ok: false, msg: res.message });
      }
    } catch (err) {
      setFeedback({ ok: false, msg: String(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleToggleEnabled = async (srv: PublicMediaServer) => {
    try {
      const updated = await serversSetEnabled(srv.id, !srv.enabled);
      setServers(updated);
      onServersChanged();
    } catch {
      // ignore
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const updated = await serversDelete(id);
      setServers(updated);
      setConfirmDeleteId(null);
      onServersChanged();
    } catch {
      // ignore
    }
  };

  const typeMeta = SERVER_TYPES.find((t) => t.id === serverType) ?? SERVER_TYPES[0];
  const anyLocalOnly = signedIn && servers.some((s) => !s.syncReady);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="settings-card">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Server size={18} />
              {strings.mediaServersTitle}
            </h3>
            <p className="settings-hint" style={{ margin: "6px 0 0" }}>
              {strings.mediaServersDesc}
            </p>
          </div>
          {!showForm && (
            <button type="button" className="btn-primary" onClick={openAdd} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Plus size={16} />
              {strings.mediaServerAddBtn}
            </button>
          )}
        </div>

        {anyLocalOnly && (
          <div
            style={{
              marginTop: 12,
              padding: "10px 12px",
              borderRadius: 10,
              background: "rgba(250, 204, 21, 0.12)",
              border: "1px solid rgba(250, 204, 21, 0.3)",
              fontSize: 12.5,
              color: "#fde68a",
            }}
          >
            {strings.mediaServerLocalOnlyNote}
          </div>
        )}

        {showForm && (
          <form
            onSubmit={handleSave}
            style={{
              marginTop: 16,
              padding: 16,
              borderRadius: 14,
              background: "rgba(255,255,255,0.03)",
              border: "1px solid rgba(255,255,255,0.1)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                <span>{strings.mediaServerTypeLabel}</span>
                <select
                  className="text-input"
                  value={serverType}
                  onChange={(e) => setServerType(e.target.value as MediaServerType)}
                  disabled={Boolean(editing)}
                >
                  {SERVER_TYPES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                <span>{strings.mediaServerNameLabel}</span>
                <input
                  className="text-input"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={typeMeta.label}
                />
              </label>
            </div>

            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
              <span>{strings.mediaServerUrlLabel}</span>
              <input
                className="text-input"
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={typeMeta.placeholderUrl}
                dir="ltr"
              />
            </label>

            {serverType !== "PLEX" && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                  <span>{strings.mediaServerUserLabel}</span>
                  <input
                    className="text-input"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="off"
                    dir="ltr"
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                  <span>{strings.mediaServerPasswordLabel}</span>
                  <input
                    className="text-input"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={editing?.hasPassword ? "••••••••" : ""}
                    autoComplete="new-password"
                    dir="ltr"
                  />
                </label>
              </div>
            )}

            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
              <span>{strings.mediaServerTokenLabel}</span>
              <input
                className="text-input"
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={editing?.hasToken ? "••••••••" : ""}
                autoComplete="new-password"
                dir="ltr"
              />
              {editing && (editing.hasToken || editing.hasPassword) && (
                <span style={{ fontSize: 11.5, opacity: 0.65 }}>{strings.mediaServerKeepSecretHint}</span>
              )}
            </label>

            {feedback && (
              <div
                style={{
                  padding: "9px 12px",
                  borderRadius: 10,
                  fontSize: 13,
                  background: feedback.ok ? "rgba(34,197,94,0.14)" : "rgba(239,68,68,0.14)",
                  color: feedback.ok ? "#86efac" : "#fca5a5",
                }}
              >
                {feedback.msg}
              </div>
            )}

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setShowForm(false);
                  setEditing(null);
                  setFeedback(null);
                }}
                disabled={testing}
              >
                {strings.cancelBtn}
              </button>
              <button type="submit" className="btn-primary" disabled={testing || !baseUrl.trim()}>
                {testing ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Loader2 size={14} className="spin" />
                    {strings.mediaServerTesting}
                  </span>
                ) : (
                  strings.mediaServerTestSaveBtn
                )}
              </button>
            </div>
          </form>
        )}

        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
          {loading ? (
            <div style={{ opacity: 0.7, fontSize: 13 }}>{strings.loadingCatalogs}</div>
          ) : servers.length === 0 ? (
            <div style={{ opacity: 0.65, fontSize: 13 }}>{strings.mediaServerEmpty}</div>
          ) : (
            servers.map((srv) => (
              <div
                key={srv.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "12px 14px",
                  borderRadius: 12,
                  background: "rgba(255,255,255,0.03)",
                  border: "1px solid rgba(255,255,255,0.08)",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>{srv.name}</strong>
                    <span
                      style={{
                        fontSize: 11,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "rgba(255,255,255,0.09)",
                        textTransform: "uppercase",
                      }}
                    >
                      {srv.type}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.65, marginTop: 3 }} dir="ltr">
                    {srv.baseUrl}
                    {srv.username ? ` · ${srv.username}` : ""}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={srv.enabled}
                      onChange={() => handleToggleEnabled(srv)}
                    />
                  </label>
                  {srv.type === "WEBDAV" && srv.enabled && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => onBrowseWebdav(srv.id, srv.name)}
                      style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 10px" }}
                    >
                      <FolderOpen size={14} />
                      {strings.mediaServerBrowseFiles}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => openEdit(srv)}
                    style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 10px" }}
                  >
                    <Pencil size={14} />
                    {strings.mediaServerEditBtn}
                  </button>
                  {confirmDeleteId === srv.id ? (
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <button
                        type="button"
                        className="btn-danger"
                        onClick={() => handleDelete(srv.id)}
                        style={{ padding: "6px 10px", fontSize: 12 }}
                      >
                        {strings.deleteBtn}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setConfirmDeleteId(null)}
                        style={{ padding: "6px 10px", fontSize: 12 }}
                      >
                        {strings.cancelBtn}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setConfirmDeleteId(srv.id)}
                      aria-label={strings.deleteBtn}
                      style={{ padding: "6px 10px" }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
