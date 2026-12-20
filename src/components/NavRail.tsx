import { useState } from "react";
import { Bookmark, Compass, Home, Settings } from "lucide-react";
import { QuernStrings } from "../i18n/strings";
import { AppTab, NavigationStyle, UserProfile } from "../model/state";
import { ProfileAvatarCircle } from "./ProfileAvatar";

function SearchPlayIcon({
  size = 18,
  active = false,
}: {
  size?: number;
  active?: boolean;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.15 : 1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <circle cx="10.5" cy="10.5" r="7.5" />
      <path d="M16.1 16.1L21 21" />
      <polygon
        points="8.8,7.6 13.7,10.5 8.8,13.4"
        fill={active ? "currentColor" : "none"}
        strokeWidth={1.7}
      />
    </svg>
  );
}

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

  const renderIcon = (id: AppTab, size: number, active: boolean) => {
    switch (id) {
      case "home":
        return <Home size={size} strokeWidth={active ? 2.15 : 1.9} style={{ flexShrink: 0 }} />;
      case "discover":
        return <Compass size={size} strokeWidth={active ? 2.15 : 1.9} style={{ flexShrink: 0 }} />;
      case "search":
        return <SearchPlayIcon size={size} active={active} />;
      case "library":
        return <Bookmark size={size} strokeWidth={active ? 2.15 : 1.9} style={{ flexShrink: 0 }} />;
      case "settings":
        return <Settings size={size} strokeWidth={active ? 2.15 : 1.9} style={{ flexShrink: 0 }} />;
    }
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
