# Changelog

All notable changes to Kabin are documented in this file.

## [1.0.0] - 2026-12-21

### Added
- **5 OKLCH Color Themes:** Booth Night (default dark studio), Daylight (warm low-glare light), Conference Hall (diplomatic dark navy), Warm Booth (low-blue walnut and copper dark), and High Contrast (WCAG AAA dark), with live preview cards in Settings, a header quick-switcher popover, and CSP-safe zero-flash hydration via `public/theme-init.js`.
- **3 Interface Density Modes:** Simple, Balanced, and Detailed (default), switchable from both the header segmented control and Settings, with runtime lock during active recording/export and automatic resets for hidden active controls (microphone loopback, blind mode, A-B loop, playback rate) without erasing saved preferences.
- **Smooth Motion System & Toggle:** GPU-composited micro-interactions (`SlidingIndicator` gliding thumbs on segmented controls and navigation tabs, tactile button press, spring toggle switches, popover/modal/view entrances, and animated sidebar collapse), plus an instant Interface Animations toggle in Settings (`animationsEnabled`, persisted to disk and respecting OS `prefers-reduced-motion`).
- **Simultaneous Interpreting Studio:** Native Tauri v2 desktop application for Windows (`.exe`, `.msi`), macOS (`.dmg`), and Linux (`.AppImage`, `.deb`, `.rpm`) with `.txt` / `.docx` / `.pdf` script import, external audio import (`.mp3`, `.wav`, `.m4a`, `.ogg`, `.flac`), Gemini and key-free Edge TTS with SHA-256 disk caching, `AudioWorklet` microphone capture with live VU meter, cough-mute (`M`), blind mode, exam lock, booth notes, and glossary.
- **Dual-Track Mix Studio & Local Archive:** Variable playback speed (`0.75x–1.5x`), A-B loop, synced transcript, timestamped error markers, 25-point self-evaluation rubric, sync offset (`ms`), loudness normalization, L/R stereo split, off-thread WAV/MP3 export, local searchable session archive with Recycle Bin / Trash deletion, OS keyring API key storage, scoped Rust IPC boundaries, and manual GitHub Releases update checks.

### Changed
- **Visual Surface & Contrast Polish:** Recalibrated border, recessed input, and muted-text OKLCH tokens across normal themes while maintaining WCAG AA+ contrast (and preserving WCAG AAA on High Contrast), removed nested box-in-box borders across all views, and added `--color-ink-on-crimson` for light-theme readability on solid crimson controls.

### Removed
- Removed the development-only `DevToolsPanel` drawer, test speech fixtures, and dev reload shortcut for the production `v1.0.0` release.
