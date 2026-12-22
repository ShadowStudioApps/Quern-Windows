# Quern for Windows

A native Windows client for Stremio-compatible addons (protocol v3), Debrid services and your own media servers. It is the desktop companion of [Quern TV](https://github.com/ShadowStudioApps/Quern) for Android phones and Android TV, and it keeps your settings, library and progress in sync with them through your Quern account.

Quern is a client only. It ships with no addons, sources or content: you add your own.

**[Download Quern for Windows v1.2.0 (beta)](https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.2.0/Quern-Windows-v1.2.0-setup.exe)** · Windows 10/11, 64-bit · [All releases](https://github.com/ShadowStudioApps/Quern-Windows/releases)

![Home](docs/screenshots/home.webp)

## Download

Use the download link above, or pick an installer from the [Releases](https://github.com/ShadowStudioApps/Quern-Windows/releases) page: `Quern-Windows-vX.Y.Z-setup.exe`. Windows 10 or 11, 64-bit. The installer is not code-signed yet, so Windows SmartScreen may warn: choose "More info", then "Run anyway".

## Features

- **Home, Discover and Search** with instant results, genre, language and year filters, and new-episode badges.
- **Details** with cast and filmography, trailers, recommendations, seasons and episodes, Spoiler Shield, and honest source labels.
- **Player** built on mpv: skip intro and credits, next-episode countdown, episodes panel and seek preview thumbnails.
- **Addons, Debrid and media servers** (Jellyfin, Emby, Plex) managed in Settings.
- **Account sync** with the Android apps: encrypted on your device, compatible with Quern TV, with recovery after a password change.
- **Backup**: full backup and restore in the same `quern-backup` format the Android apps use, plus the `QUERN1:` sync code and Stremio import.
- **Themes and icons**: six crystal themes, eight app icons, eight languages including Arabic (right-to-left).
- **Desktop integration**: media keys, keyboard shortcuts, optional system tray and start with Windows, and addon links from the browser with confirmation.

| Details | Series | Discover |
| --- | --- | --- |
| ![Movie details](docs/screenshots/details-movie.webp) | ![Series details](docs/screenshots/details-series.webp) | ![Discover](docs/screenshots/discover.webp) |

![App icons](docs/screenshots/app-icons.webp)

## Build from source

Requirements: Node.js, Rust (stable, MSVC toolchain) and the Tauri 2 prerequisites for Windows.

```powershell
npm install
npm run tauri build
```

The installers are written to `src-tauri/target/release/bundle/`. An optional TMDB key can be placed in the git-ignored `src-tauri/secrets.env` for local builds; official builds embed their own.

## Privacy

Your account data is encrypted on this device before it is synced. Quern does not send analytics. Settings, library and progress stay on your device unless you sign in to sync.

## License

MIT. See [LICENSE](LICENSE).
