import { useState } from "react";
import { QuernStrings } from "../i18n/strings";
import { AppTab, NavigationStyle, UserProfile } from "../model/state";
import { GemIcon, GemIconName } from "./GemIcon";
import { ProfileAvatarCircle } from "./ProfileAvatar";

export function NavRail({
  tab,
  activeProfile,
  theme = "RUBY",
  navigationStyle = "SIDEBAR_LEFT",
  sidebarAutoHide = false,
  amoledPureBlack = false,
  strings,
  onSelectTab,
  onOpenProfiles,
}: {
  tab: AppTab;
  activeProfile: UserProfile;
  theme?: string;
  navigationStyle?: NavigationStyle;
  sidebarAutoHide?: boolean;
  amoledPureBlack?: boolean;
  strings: QuernStrings;
  onSelectTab: (tab: AppTab) => void;
  onOpenProfiles: () => void;
}) {
  const [hovered, setHovered] = useState(false);

  const renderIcon = (id: AppTab, size: number, active: boolean) => {
    const map: Record<AppTab, GemIconName> = {
      home: "HOME",
      discover: "DISCOVER",
      search: "SEARCH",
      library: "LIBRARY",
      settings: "SETTINGS",
    };
    return <GemIcon name={map[id]} active={active} theme={theme} size={size} />;
  };

  const items: [AppTab, string][] = [
    ["home", strings.navHome],
    ["discover", strings.navDiscover],
    ["search", strings.navSearch],
    ["library", strings.navLibrary],
    ["settings", strings.navSettings],
  ];

  if (navigationStyle === "TOP_BAR") {
    return (
      <header className={`q-topbar ${amoledPureBlack ? "amoled" : ""}`}>
        <nav className="q-topbar-nav">
          {items.map(([id, label]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                className={`q-topbar-item ${active ? "active" : ""}`}
                onClick={() => onSelectTab(id)}
                aria-label={label}
                title={label}
              >
                {renderIcon(id, 16, active)}
                <span>{label}</span>
              </button>
            );
          })}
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
        {items.map(([id, label]) => {
          const active = tab === id;
          return (
            <button
              key={id}
              className={`q-rail-item ${active ? "active" : ""}`}
              onClick={() => onSelectTab(id)}
              aria-label={label}
              title={label}
            >
              {renderIcon(id, 18, active)}
              {!collapsed && <span>{label}</span>}
            </button>
          );
        })}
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
