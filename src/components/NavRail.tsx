import { useState } from "react";
import { QuernStrings } from "../i18n/strings";
import { AppTab, NavigationStyle, UserProfile } from "../model/state";
import { GemIcon, GemIconName } from "./GemIcon";
import { ProfileAvatarCircle } from "./ProfileAvatar";

export const NAV_ICON_SIZE_TOPBAR = 20;
export const NAV_ICON_SIZE_EXPANDED = 26;
export const NAV_ICON_SIZE_COLLAPSED = 28;

export function NavRail({
  tab,
  activeProfile,
  theme = "RUBY",
  navigationStyle = "SIDEBAR_LEFT",
  sidebarAutoHide = false,
  amoledPureBlack = false,
  showUpdateDot = false,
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
  showUpdateDot?: boolean;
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
                {renderIcon(id, NAV_ICON_SIZE_TOPBAR, active)}
                <span>{label}</span>
                {id === "settings" && showUpdateDot && (
                  <span
                    data-testid="update-nav-dot"
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: "var(--q-accent)",
                      boxShadow: "0 0 0 2px rgba(0,0,0,0.45)",
                      flexShrink: 0,
                    }}
                  />
                )}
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
              {renderIcon(id, collapsed ? NAV_ICON_SIZE_COLLAPSED : NAV_ICON_SIZE_EXPANDED, active)}
              {!collapsed && <span>{label}</span>}
              {id === "settings" && showUpdateDot && (
                <span
                  data-testid="update-nav-dot"
                  style={{
                    position: collapsed ? "absolute" : "static",
                    top: collapsed ? 8 : undefined,
                    insetInlineEnd: collapsed ? 8 : undefined,
                    marginInlineStart: collapsed ? 0 : "auto",
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: "var(--q-accent)",
                    boxShadow: "0 0 0 2px rgba(0,0,0,0.45)",
                    flexShrink: 0,
                  }}
                />
              )}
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
