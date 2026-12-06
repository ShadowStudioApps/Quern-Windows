# Third-Party Notice — mpv

Quern Windows optionally bundles a Windows x64 build of **mpv** for embedded native media playback.

- **Project:** mpv
- **License:** GNU General Public License v2.0 or later (GPL-2.0-or-later), as stated in the bundled `mpv.exe` file information. The build links FFmpeg and libplacebo, which carry their own (L)GPL licences.
- **Upstream source:** https://github.com/mpv-player/mpv
- **Bundled Windows build source:** https://github.com/shinchiro/mpv-winbuild-cmake/releases/tag/20261111 (build scripts: https://github.com/shinchiro/mpv-winbuild-cmake). Corresponding mpv source: https://github.com/mpv-player/mpv/tree/bcde6b93cc (the local binary reports `mpv v0.42.0-38-gbcde6b93c`, built Nov 11 2026, FFmpeg `N-128766-gcd4e96eb3`, libplacebo `v7.391.0`).

mpv runs as a separate program that Quern starts and controls over IPC; Quern's own code stays under the MIT licence. Installers that bundle `mpv.exe` must keep this notice and the source links above. Licence text: https://github.com/mpv-player/mpv/blob/master/Copyright
