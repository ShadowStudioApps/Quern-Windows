# Bundled mpv Binaries (Not Tracked in Git)

`mpv.exe` (~116 MiB) and `d3dcompiler_43.dll` (~4.3 MiB) are ignored by `.gitignore` because `mpv.exe` exceeds GitHub's 100 MB single-file limit.

## Required files in this directory

Place these Windows x64 binaries here before running `npm run tauri build` (Tauri bundles `resources/mpv/*` per `src-tauri/tauri.conf.json`):

- `mpv.exe`
- `d3dcompiler_43.dll`

## Build source

- Currently tested local binary: `mpv v0.42.0-38-gbcde6b93c` (built Nov 11 2026, FFmpeg `N-128766-gcd4e96eb3`)
- Windows build: [shinchiro/mpv-winbuild-cmake release `20261111`](https://github.com/shinchiro/mpv-winbuild-cmake/releases/tag/20261111), archive `mpv-x86_64-20261111-git-bcde6b93cc.7z` (use the plain `x86_64` archive, not `x86_64-v3`, so the app also runs on CPUs without AVX2). The bundled `mpv.exe` and `d3dcompiler_43.dll` were checked byte-for-byte (SHA-256) against this archive on 2026-12-06.
- To update mpv, take a newer release from the same project, copy `mpv.exe` and `d3dcompiler_43.dll` here, and update the version lines in this file and in `LICENSE-NOTICE.md`.

See [`LICENSE-NOTICE.md`](LICENSE-NOTICE.md) for licensing details.
