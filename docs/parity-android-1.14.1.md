# Quern Windows vs. Quern Android/TV 1.14.1 (`7b6d89b`) — Parity Audit

Reference Android repo commit: `7b6d89b` (v1.14.1, code 25).  
Current Windows repo version: `1.12.0` (`com.quern.windows`).  
Note: **Kids profiles / age-rating filtering** were intentionally removed in Android `1.13.1` and are **not** planned for Windows (existing synced `isKids`/`kidsMaturityLevel`/`trustedKidsCatalogKeys` fields are ignored).

---

## Parity Matrix

| Feature | Android location | Windows status | Notes | Proposed step |
|---|---|---|---|---|
| **Account sync (two-way push, tombstones, `settings_desktop`, `device_<id>`)** | `data/sync/QuernSyncEngine.kt`, `AccountCrypto.kt`, `QuernAccount.kt`, `docs/account-sync-format.md` | **partial** | Windows signs in via PBKDF2/HMAC + DPAPI session and pulls `addons`, `profiles`, `favorites`, `progress`, `collections`, `plugins`, shared `theme`. Missing: debounced push with optimistic `revision` check, 60-day `favorites`/`progress`/`plugins` tombstones, `settings_desktop` section, `device_<id>` row, sign-out flush prompt, Delete Account RPC. | **Step 4** |
| **Profile PIN at launch & management** | `data/local/PinHasher.kt`, `ui/screens/ProfilePickerScreen.kt` (`ProfileLaunchGatePolicy`, `SingleProfileLaunchPinGate`), `ui/QuernApp.kt` | **missing** | Needs PIN hashing compatible with `secrets.profilePins`, lockout on wrong attempts, PIN gate on every cold start (including single or already-active profile), and Settings > Profile PIN editor. | **Step 5** |
| **Built-in TMDB key, TMDB client & Trakt client** | `data/metadata/TmdbClient.kt`, `data/metadata/TraktClient.kt`, `app/build.gradle.kts` (`secrets.properties`) | **missing** | Built-in TMDB key lives **only in Rust**, read at build time from git-ignored `src-tauri/secrets.env` (via `build.rs` / `option_env!("QUERN_TMDB_KEY")`). All TMDB requests using it go through Tauri commands; the key never enters the JS bundle, `dist/`, logs, sync, backups, diagnostics, or UI, and serves images/cast/Details only (never TMDB Home rows). A user TMDB key overrides it. Add Trakt device-code sign-in & scrobbling, synced in encrypted `secrets`. | **Step 6** |
| **Debrid services & uncached queue** | `data/debrid/DebridManager.kt`, `TorBoxClient.kt`, `RealDebridClient.kt`, `AllDebridClient.kt`, `PremiumizeClient.kt`, `DebridStatusHelper.kt` | **missing** | TorBox, Real-Debrid, AllDebrid, Premiumize: cache status badges, cloud library browsing, uncached queue/resolve, API keys stored encrypted (DPAPI) and synced in `secrets`. | **Step 7** |
| **Personal media servers** | `data/servers/MediaServerManager.kt`, `JellyfinEmbyClient.kt`, `PlexClient.kt`, `WebDavClient.kt`, `ui/screens/ServersScreen.kt` | **missing** | Jellyfin, Emby, Plex, WebDAV server config, Home rows (`server_<id>_*`), search & direct stream playback; credentials encrypted locally and synced in `secrets`. | **Step 8** |
| **Home rows, row order, manifest refresh & Collections** | `data/addons/AddonRepository.kt`, `data/QuernRepository.kt`, `domain/model/HomeRowOrder.kt`, `data/local/CollectionStore.kt`, `ui/screens/CollectionsScreen.kt`, `HomeScreen.kt` | **partial** | Windows has Home hero, `homeRowOrder`, manual Refresh All, and catalog-based Collections. Missing: 6h automatic manifest refresh on start (skipped in Safe Mode), extra-with-options catalogs (`<Catalog> · <option>`), TMDB Discover/List folders inside Collections with folder-click grid, and background row batching. | **Step 9** |
| **Continue Watching** | `ui/screens/HomeScreen.kt`, `player/SeriesPlaybackPolicy.kt`, `player/HomeFeaturesPolicy.kt` | **partial** | Windows has Continue Watching row, sort (`recent`/`progress_desc`/`title_az`), 92% finished filter, and direct-resume option. Missing: **one card per series** (owner request: Windows currently shows each episode as its own card, e.g. S1E3 and S1E4 of the same show side by side; Android `SeriesPlaybackPolicy.latestContinueWatchingCards` keeps only the most recent record per `type:continueWatchingTitleId`, falling back to the raw `contentId` for `srv:`/`dav:` and unparseable ids, and its card opens the series Details), Android's include rule (`WatchedPolicy.shouldIncludeInContinueWatching`: a series episode finished in the player stays as "next up", a hand-marked one leaves), direct-resume hydration of next/last episode metadata, card action menu (remove / mark watched), and hero Resume CTA parity. | **Step 9** |
| **Details: More like this, Watched badges & Mark as watched, Trailers, Cast photos & filmography** | `ui/screens/DetailScreen.kt`, `data/WatchedPolicy.kt`, `data/metadata/TmdbClient.kt` | **missing** | Windows Details shows basic cast names, seasons/episodes, and streams. Missing: "More like this" row, watched badges + Mark as watched (movie/episode/season), cast photos (`w185`) + clickable Cast filmography poster grid, and Trailers section. | **Step 10** |
| **Details: Spoiler Shield, Previously on & Season-complete card** | `ui/screens/SpoilerShieldPolicy.kt`, `ui/screens/DetailScreen.kt`, `player/SeriesPlaybackPolicy.kt` | **missing** | Blur/hide unwatched episode thumbnails & overviews under Spoiler Shield, gate "Previously on" recaps behind Spoiler Shield, and show season-complete card when the last episode finishes. | **Step 11** |
| **Honest sources, Source Memory & Series Memory** | `data/SourceStreamGuard.kt`, `data/HonestSourceInfo.kt`, `data/local/SeriesPreferenceStore.kt`, `data/local/CodecMemoryStore.kt` | **partial** | Windows has `SourceStreamGuard` ("May not play" badge, <25% short-stream failover, 60s/10% sustained playback Source Memory, 92% restart). Missing: `HonestSourceInfo` structured source badges (HDR/DV/Atmos/codec/language/debrid cache) and per-series language/audio/subtitle/source memory (`SeriesPreferenceStore`). | **Step 12** |
| **Automatic skip segments (MKV chapters + IntroDB + seek-bar markers)** | `data/metadata/MkvChapterReader.kt`, `data/metadata/IntroDbClient.kt`, `data/local/SeriesSkipStore.kt`, `player/SkipSegmentPolicy.kt` | **missing** | Priority: saved per-series timings > file chapters (Matroska/mpv chapters) > IntroDB episode > IntroDB sibling borrowing (≤3 siblings, 2 within ±3s) > fallback outro; ODbL credit in About; named chapter ticks & labels above seek bar; no manual marking UI. | **Step 13** |
| **Player: Next episode, "Still watching?", Pause screen & BACK/Esc policy** | `player/QuernPlayerScreen.kt`, `player/PlayerBackPolicy.kt`, `player/PlaybackInfoPanel.kt` | **partial** | Windows has mpv + HLS player, auto-next episode, failover, `I` playback info, and single-Esc exit. Missing: Next Episode countdown card, "Still watching?" prompt (2/3/4 episodes), cinematic pause screen (keyed on pause state, never flashing during seek), and layered Esc/BACK dismissal (panels → HUD → exit confirmation / instant exit on error). | **Step 14** |
| **Search (normalized Arabic fallback & voice search)** | `ui/screens/SearchScreen.kt`, `data/DiscoveryAndLanguageHelper.kt`, `ui/SearchSessionCoordinator.kt` | **partial** | Windows searches across enabled addons. Missing: normalized Arabic fallback query (hamza/ta-marbuta/alef-maksura/diacritics), Search/Library scroll & result memory across Details, and optional Web Speech API voice search button (if supported by WebView2; graceful hide if unavailable). | **Step 15** |
| **Plugins (sandboxed repos, Details sources, sync)** | `data/plugins/*`, `ui/screens/PluginsScreen.kt` | **done** | Implemented via opaque-origin `/plugin-sandbox.html` (SHA-256 CSP, `connect-src 'none'`), Rust host allowlist from stored state, DNS public-IP validation & pinning, 6s/8s timeouts, 6-call cap, 3-failure circuit breaker, and account pull. Two-way plugin sync push joins Step 4. | **Step 4** (push) |
| **Stability, Safe Mode & Diagnostic report** | `data/stability/*`, `ui/components/DiagnosticReportDialog.kt` | **done** | Implemented in `src-tauri/src/stability.rs` (5-crash ring buffer, sanitizer, Safe Mode after 2 early crashes in 60s, 10s Home stability timer, 50-event metrics, crash recovery, Settings > About Diagnostic Report with Copy). | — |
| **App updates & "What's new"** | `data/update/AppUpdateManager.kt`, `ReleaseNotesParser.kt`, `ui/components/WhatsNewDialog.kt` | **missing** | Check GitHub Releases (12h throttle + manual), STABLE/BETA channel, bilingual "What's new" dialog, non-blocking Home banner, download & launch Windows installer. **Requires owner agreement on Windows repo/asset naming before implementing.** | **Step 16** |
| **`QUERN1:` sync code & Stremio import** | `data/sync/CloudSyncManager.kt`, `ui/screens/SettingsScreen.kt` | **missing** | Export/import portable `QUERN1:` sync codes (enabled addon URLs + basic settings) and import addons/library/progress from a Stremio account. (Full JSON backup export/import is already implemented.) | **Step 17** |
| **Avatars, custom nav icons & Translations (EN/AR + extra languages)** | `ui/components/ProfileAvatars.kt`, `ui/theme/Strings.kt`, `res/values-*/strings.xml` | **partial** | Windows has 45 crystal avatars, 6 crystal themes + AMOLED, faceted Q icons, and complete EN + AR (RTL). Missing: the 21 additional avatars added in Android `1.14.0` (`d029292`), custom nav icons (`11cbb6b`), and optional FR/ES/DE/TR/RU/PT UI translations. | **Step 18** |
| **App-wide fullscreen button (PC-only)** | *(PC-only — not in Android)* | **done** | Implemented in Step 3a (`src/components/FullscreenButton.tsx`, `F11`, conditional `Esc`, synced with `VideoPlayerModal`). | **Step 3** |
| **TV-only features (D-pad rail focus tricks, TV QR sign-in, Phone Companion server, Link a TV, Camera QR scanner, TV frame-rate display mode, Dolby Vision Profile 7 ExoPlayer fallback)** | `data/companion/*`, `ui/components/PhoneLinkTvDialog.kt`, `PhoneQrScannerDialog.kt`, `SafeFocusRequester.kt`, `player/PlaybackFrameRate.kt`, `player/DolbyVisionFallback.kt` | **not applicable on PC** | Keyboard + mouse navigation replaces TV D-pad rail focus tricks; email/password sign-in on PC replaces TV QR sign-in and Phone Companion/Link-a-TV; `mpv` handles Dolby Vision / HDR tone-mapping (`--tone-mapping=bt.2446a`) natively on Windows. (Optional future PC equivalent: Windows system tray / media keys if requested.) | — |

---

## Proposed Step Sequence (One Step per Message)

1. **Data, Sync & Safety first**
   - **Step 4:** Two-way account sync (debounced push, optimistic revisions, tombstones, `settings_desktop`, `device_<id>`, sign-out flush, Delete Account).
   - **Step 5:** Profile PIN lock at every cold start (single & multi-profile, `secrets.profilePins` compatible hashing, wrong-attempt lockout, Settings > Profile PIN management).
2. **Integrations & Metadata**
   - **Step 6:** Built-in TMDB key in Rust only (build-time `src-tauri/secrets.env` / `option_env!("QUERN_TMDB_KEY")`, Tauri command proxy, never in JS/`dist/`/logs/sync/backups/diagnostics/UI) + user TMDB override + Trakt device-code auth & scrobbling.
   - **Step 7:** Debrid services (TorBox, Real-Debrid, AllDebrid, Premiumize) — encrypted keys, cache badges, cloud library, uncached queue.
   - **Step 8:** Personal media servers (Jellyfin, Emby, Plex, WebDAV) — config, Home rows, search, playback.
   - **Step 9:** Home & Continue Watching parity — 6h auto manifest refresh, extra-with-options catalogs, Collections TMDB Discover/List folders + folder grid, Continue Watching one card per series (latest episode only), hydration & actions.
3. **Details & Player**
   - **Step 10:** Details enrichment — "More like this" row, Watched badges & Mark as watched, cast photos (`w185`) & clickable Cast filmography grid, Trailers section.
   - **Step 11:** Details Spoiler Shield, "Previously on" gating, and Season-complete card.
   - **Step 12:** Honest source badges (`HonestSourceInfo`) & per-series preferences (`SeriesPreferenceStore`).
   - **Step 13:** Automatic skip segments (Matroska/mpv chapters + IntroDB + sibling borrowing + fallback outro + seek-bar markers + ODbL credit).
   - **Step 14:** Player polish — Next Episode countdown, "Still watching?" prompt, cinematic pause screen, layered Esc/BACK dismissal.
4. **Search, Updates & Polish**
   - **Step 15:** Search normalized Arabic fallback, ScreenMemory scroll/state retention, and optional Web Speech voice search.
   - **Step 16:** In-app GitHub Releases updater & bilingual "What's new" dialog *(confirm Windows repo & installer asset naming with owner first)*.
   - **Step 17:** `QUERN1:` portable sync code export/import & Stremio account import.
   - **Step 18:** Remaining 21 crystal avatars (`1.14.0`), custom nav icons, and additional UI language packs (FR/ES/DE/TR/RU/PT).

## Batches (owner decision, 2026-12-09)

Steps 4–7 shipped one at a time. The remaining steps run as four batches, each reviewed and committed separately:

- **Batch 1:** Steps 8 + 9 (media servers, Home & Continue Watching).
- **Batch 2:** Steps 10 + 11 + 12 (Details).
- **Batch 3:** Steps 13 + 14 (Player).
- **Batch 4:** Steps 15 + 17 + 18 (Search, `QUERN1:`/Stremio import, avatars & languages).
- **Step 16** (updater) stays on its own and waits for the owner's decision on the Windows repo and installer asset names.
