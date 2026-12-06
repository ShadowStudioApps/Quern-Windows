import { useState } from "react";
import { Bookmark, Home, Search, Settings } from "lucide-react";
import { QuernStrings } from "../i18n/strings";
import { AppTab, NavigationStyle, UserProfile } from "../model/state";
import { ProfileAvatarCircle } from "./ProfileAvatar";

export function NavRail({
  tab,
  activeProfile,
  navigationStyle = "SIDEBAR_LEFT",
  sidebarAutoHide = false,
  amoledPureBlack = false,
  strings,
  onSelectTab,
  onOpenProfiles,
}: {
  tab: AppTab;
  activeProfile: UserProfile;
  navigationStyle?: NavigationStyle;
  sidebarAutoHide?: boolean;
  amoledPureBlack?: boolean;
  strings: QuernStrings;
  onSelectTab: (tab: AppTab) => void;
  onOpenProfiles: () => void;
}) {
  const [hovered, setHovered] = useState(false);

  const items: [AppTab, string, typeof Home][] = [
    ["home", strings.navHome, Home],
    ["search", strings.navSearch, Search],
    ["library", strings.navLibrary, Bookmark],
    ["settings", strings.navSettings, Settings],
  ];

  if (navigationStyle === "TOP_BAR") {
    return (
      <header className={`q-topbar ${amoledPureBlack ? "amoled" : ""}`}>
        <nav className="q-topbar-nav">
          {items.map(([id, label, Icon]) => (
            <button
              key={id}
              className={`q-topbar-item ${tab === id ? "active" : ""}`}
              onClick={() => onSelectTab(id)}
            >
              <Icon size={16} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <button className="q-topbar-profile" onClick={onOpenProfiles} title={strings.whosWatching}>
          <ProfileAvatarCircle profile={activeProfile} size={28} />
          <span style={{ fontSize: 13, fontWeight: 600, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {activeProfile.name}
          </span>
        </button>
      </header>
    );
  }

  const autoHide = navigationStyle === "SIDEBAR_COLLAPSED" || sidebarAutoHide;
  const collapsed = autoHide && !hovered;

  return (
    <aside
      className={`q-rail ${collapsed ? "collapsed" : "expanded"} ${amoledPureBlack ? "amoled" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHovered(false);
        }
      }}
    >
      <nav className="q-rail-nav">
        {items.map(([id, label, Icon]) => (
          <button
            key={id}
            className={`q-rail-item ${tab === id ? "active" : ""}`}
            onClick={() => onSelectTab(id)}
            title={collapsed ? label : undefined}
          >
            <Icon size={18} style={{ flexShrink: 0 }} />
            {!collapsed && <span>{label}</span>}
          </button>
        ))}
      </nav>

      <button
        className="q-rail-profile"
        onClick={onOpenProfiles}
        title={collapsed ? `${activeProfile.name} · ${strings.whosWatching}` : undefined}
        style={collapsed ? { justifyContent: "center", padding: "8px 0" } : undefined}
      >
        <ProfileAvatarCircle profile={activeProfile} size={34} />
        {!collapsed && (
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: 13.5,
                fontWeight: 600,
                color: "#fff",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {activeProfile.name}
            </div>
            <div style={{ fontSize: 11, color: "var(--q-text-muted)" }}>{strings.whosWatching}</div>
          </div>
        )}
      </button>
    </aside>
  );
}
