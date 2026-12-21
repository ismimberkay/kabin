# Changelog

All notable changes to Kabin are documented in this file.

## [1.0.0] - 2026-12-21

### Added
- **5 OKLCH Color Themes:** `Kabin Gece` (default), `Gün Işığı` (warm light), `Konferans Salonu` (diplomatic dark navy), `Sıcak Kabin` (low-blue warm dark), and `Yüksek Kontrast` (WCAG AAA), with live preview in Settings, a quick theme popover in the header, and CSP-safe anti-FOUC hydration via `public/theme-init.js`.
- **3 UI Density Modes (`Arayüz Modu`):** `Sade`, `Dengeli`, and `Detaylı` (default), switchable from both the header segmented control and Settings, with runtime guards that lock mode changes during active recording/export and safely reset hidden controls (`Kendini Dinle`, `Kör Pratik`, `A-B Döngü`, playback rate).
- **Smooth Motion System & Toggle:** GPU-composited micro-interactions (`SlidingIndicator` gliding active thumbs on segmented controls and tabs, tactile button press, spring switches, popover/modal/view entrances, and smooth sidebar collapse), plus an instant `Arayüz Animasyonları` on/off switch in Settings (`animationsEnabled`, persisted to disk and respecting OS `prefers-reduced-motion`).

### Changed
- **Visual Surface & Border Decluttering:** Recalibrated `booth-dark`, `parlamento`, `warm-booth`, and `daylight` OKLCH line, recessed input, and muted-text tokens while maintaining WCAG AA contrast (and preserving WCAG AAA on `high-contrast`); removed nested box-in-box borders across Studio, Archive, Booth, Mix Studio, and Settings.
- **Light-Theme Contrast Fixes:** Introduced `--color-ink-on-crimson` so solid crimson action buttons and active CLIP badges remain legible in light mode.

### Removed
- Removed the development-only `DevToolsPanel` drawer, test speech fixtures (`DEV_TEST_SPEECHES`), and `Ctrl/Cmd+Shift+R` reload shortcut for the production `v1.0.0` release.

## [0.1.0] - 2026-12-20

### Added
- Initial cross-platform Tauri v2 desktop release for Windows (`.exe`, `.msi`), macOS (`.dmg`), and Linux (`.AppImage`, `.deb`, `.rpm`).
- Simultaneous interpreting Practice Booth with `.txt` / `.docx` / `.pdf` document import, external audio import (`.mp3`, `.wav`, `.m4a`, `.ogg`, `.flac`), Gemini and key-free Edge TTS with SHA-256 disk caching, live `AudioWorklet` microphone recording with VU meter, cough-mute (`M`), blind mode, exam lock, booth notes, and glossary.
- Dual-track Mix Studio with variable playback speed (`0.75x–1.5x`), A-B looping, synced transcript, timestamped error markers, 25-point self-evaluation rubric, sync offset, loudness normalization, stereo split, and off-thread WAV/MP3 export.
- Local Session Archive with search, direction filtering, Recycle Bin / Trash removal, OS keyring API key storage, scoped Rust IPC boundaries, and manual GitHub Releases update checks.
