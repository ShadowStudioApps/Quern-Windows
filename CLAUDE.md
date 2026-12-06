# Quern Windows

Native Windows desktop client for Quern, companion to the Android phone/TV app (`com.quern.app`). Compatible with Stremio addons (protocol v3) and sandboxed JS plugin repositories. Uses the same Quern account service and encrypted sync format (see the Android repo `docs/account-sync-format.md`).

- **Identifier:** `com.quern.windows`
- **Current version:** `1.12.0`
- **Sync isolation:** Desktop settings stay local (`settings_desktop`). `settings_tv` and `settings_phone` are never read or written.

## Stack

- **Frontend (`package.json`):** React `^19.0.0`, TypeScript `^5.7.3`, Vite `^6.1.0`, `@vitejs/plugin-react` `^4.3.4`, `@tauri-apps/api` `^2.3.0`, `@tauri-apps/cli` `^2.3.0`, `hls.js` `^1.5.18`, `lucide-react` `^0.475.0`
- **Backend (`src-tauri/Cargo.toml`, Rust edition 2021):** `tauri` `2`, `serde` `1`, `serde_json` `1`, `reqwest` `0.12` (`json`, `rustls-tls`, `gzip`), `tokio` `1`, `futures` `0.3`, `dirs` `6`, `pbkdf2` `0.12`, `hmac` `0.12`, `sha2` `0.10`, `aes-gcm` `0.10`, `base64` `0.22`, `rand` `0.8`, `urlencoding` `2`, `encoding_rs` `0.8`, `windows-sys` `0.59`
- **Embedded player:** Native `mpv` (`src-tauri/resources/mpv/`, not tracked in Git; see `README.md` and `LICENSE-NOTICE.md` there) controlled over Windows named-pipe IPC, with HTML5 + `hls.js` fallback.

## Layout

- `src/components/` — UI views and modals (`HomeView`, `DetailView`, `VideoPlayerModal`, `SettingsView`, `NavRail`, `TitleBar`, `ProfilePicker`, `ProfileAvatar`, `ProfileBackground`)
- `src/data/` — Themes (`themes.ts`), crystal avatars (`avatars.ts`), backgrounds (`backgrounds.ts`), Tauri IPC bridge (`storage.ts`), stream guard (`sourceStreamGuard.ts`), Web Worker plugin sandbox (`pluginSandbox.ts`)
- `src/model/` — Shared TypeScript state models and helpers (`state.ts`)
- `src/i18n/` — Bilingual English (LTR) and Arabic (RTL) strings (`strings.ts`)
- `src/styles/` — Theme CSS variables and layout styles (`quern.css`)
- `src-tauri/src/` — Rust backend modules:
  - `account.rs` — Supabase email/password auth (PBKDF2 + HMAC-SHA256) and read-only pull of synced sections (`addons`, `profiles`, `favorites`, `progress`, `collections`, `plugins`, shared `theme`)
  - `addons.rs` — Stremio v3 addon manifest, catalog, search, metadata, stream, and subtitle (SRT/VTT) client
  - `crypto.rs` — PBKDF2-HMAC-SHA256 key derivation and AES-256-GCM `v1` payload encryption/decryption
  - `lib.rs` — `DesktopState` persistence (`%APPDATA%\Quern\desktop_state.json`), Tauri commands, external player launcher, and window lifecycle
  - `main.rs` — Windows desktop entry point calling `quern_windows_lib::run()`
  - `mpv_player.rs` — Bundled `mpv.exe` child process, Win32 window embedding/bounds sync, and JSON IPC bridge
  - `plugins.rs` — Plugin repository manifest validation (v1, HTTPS public hosts only), script fetch + SHA-256 check, and allowlisted `plugin_fetch` bridge
  - `stability.rs` — Local crash ring buffer (last 5), Safe Mode controller, local metrics ring buffer (last 50), crash recovery snapshot, and sanitized diagnostic report builder

## Build and Verify

Run from the repo root. On PowerShell with restricted script execution, use `npm.cmd` instead of `npm`:

- **Frontend type-check + bundle:** `npm.cmd run build` (runs `tsc && vite build`)
- **Rust backend check:** `cargo check` inside `src-tauri/`
- **Release installers:** `npm.cmd run tauri build` (requires `mpv.exe` and `d3dcompiler_43.dll` in `src-tauri/resources/mpv/`)
  - NSIS installer: `src-tauri/target/release/bundle/nsis/Quern_<version>_x64-setup.exe`
  - MSI installer: `src-tauri/target/release/bundle/msi/Quern_<version>_x64_en-US.msi`
  - Standalone binary: `src-tauri/target/release/quern-windows.exe`

## Licence

Quern's code is MIT (`LICENSE`). The bundled mpv build is GPL-2.0-or-later and stays a separate executable; its source and build links live in `src-tauri/resources/mpv/LICENSE-NOTICE.md`. When mpv is updated, update that notice in the same change.

## Hard Rules

- **Client-only:** Never bundle, hardcode, or suggest any addon, plugin repository, catalog, stream, or content source — not even by name in code comments.
- **Public-repo hygiene:** Before any push, scan diffs for secrets, private IPs, personal names, and local user paths. Placeholders such as `192.168.1.10` or `you@example.com` are fine.
- **No secret handling:** Never read, edit, or print code-signing material, `.env*` files, private keys, or API keys.
- **Verify every change:** Run `npm.cmd run build` and `cargo check` (in `src-tauri/`) after changes; a step is not done until both pass.
- **Dependencies and deletions:** Ask before adding or upgrading dependencies or deleting files.
- **Git discipline:** Never commit, add remotes, or push unless the owner explicitly asks.
- **Free tools only:** Do not introduce paid services or paid dependencies.
- **One step at a time:** Work one step at a time and stop after each step for review.

## Versioning

Keep the version identical across all three files:
- `package.json` (`version`)
- `src-tauri/Cargo.toml` (`[package] version`)
- `src-tauri/tauri.conf.json` (`version`)

Use patch bumps for fixes only, minor bumps for real features, and never skip version numbers.

## Open Items (Missing vs. Android 1.13.0)

Verified as not yet implemented in `Quern-Windows`:
- **Automatic skip segments:** MKV chapter Range reader, IntroDB client, sibling intro borrowing, fallback outro, and seek-bar segment/chapter markers.
- **Kids profiles:** Creation-only Kids flag, fail-closed rating filter across Home/Search/Continue Watching, and local TMDB `/find` rating cache.
- **Two-way account sync:** Currently pulls sections on sign-in/Sync Now; does not push local edits, tombstones, `settings_desktop`, or `device_<id>` rows back to Supabase.
- **Integrations:** Debrid services (TorBox, Real-Debrid, AllDebrid, Premiumize), personal media servers (Jellyfin, Emby, Plex, WebDAV), and TMDB/Trakt clients.
- **Search & Details parity:** Normalized Arabic fallback for addon catalog search, clickable Cast filmography grid, Spoiler Shield for episode recaps, and Trailers section.
- **Profile PIN lock:** Hashed PIN verification/management synced via the `secrets` section.
- **Updates & sync codes:** GitHub release update checker / "What's new" dialog, `QUERN1:` portable sync code export/import, and Stremio account import.

## Communication

Reply to the owner in Arabic (masculine address), directly and concisely. Write code, comments, commit messages, and docs in English.
