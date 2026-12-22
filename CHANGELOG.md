# Changelog

All notable changes to Kabin are documented in this file.

## [1.1.1] - 2026-12-22

### Fixed
- **Edge TTS HTTP 403 Resolution (`Sec-MS-GEC` v2):** Replaced the unmaintained `kothok-edge-tts` dependency with a direct pure-Rust WebSocket client in `src-tauri/src/tts/edge.rs` implementing Microsoft's `Sec-MS-GEC` v2 token protocol (`Sec-MS-GEC-Version: 2-143.0.3650.75`) and automatic RFC 2822 server `Date` clock-skew retries across Windows, macOS, and Linux.
- **macOS Release Code Signing:** Configured ad-hoc signing (and optional Apple Developer ID signing + notarization when secrets are present) in the Release workflow so macOS `.dmg` builds launch cleanly without corrupt bundle signature errors.
- **Audio Recording & Stereo Mix Limits:** Aligned recording and stereo mix size guards to the 150 MB cap and switched Web Worker audio encoding/mixing to zero-copy `ArrayBuffer` transfers.

### Improved
- **Faster Multi-Chunk Edge TTS & Session Skew Cache:** Cached detected clock skew for the session (`AtomicI64`), eliminated blocking remote WebSocket close waits after `turn.end`, and added bounded concurrency (up to 3 chunks in parallel with deterministic ordered assembly).
- **Live Synthesis Progress & Edge Notice:** Streamed `tts-progress` chunk events from Rust to the UI, added live chunk/elapsed-time indicators (`Preparing chunk 2/5… (4s)` / `Parça 2/5 hazırlanıyor… (4 sn)`), and displayed a localized TR/EN info notice when Edge TTS synthesis exceeds 3 seconds.

## [1.1.0] - 2026-12-21

### Added
- **Full English & Turkish UI Localization (`Türkçe` / `English`):** Zero-dependency, compile-time-typed i18n engine (`src/i18n/`) with 100% key parity across every view, modal, preset, shortcut, audio engine error, and Rust backend notice.
- **Instant Language Switchers:** Switch between `Türkçe` and `English` live from **Settings → Appearance**, the **Welcome Onboarding** header (for first-launch selection), or the header **Theme & Language** popover; persisted in `AppSettings.uiLanguage` and `kabin.lang.v1` with zero-flash CSP-safe hydration (`public/theme-init.js`).
- **Locale-Aware Formatting & OS Integration:** `Intl.DateTimeFormat`, `Intl.NumberFormat` (Turkish `%30` / decimal comma vs. English `30%` / decimal dot), `Intl.PluralRules`, dynamic native Tauri window titles, and localized OS file picker dialog filters (`Documents` / `Audio Files` vs. `Belgeler` / `Ses Dosyaları`).
- **Cross-Locale Session & Sliding Indicator Safety:** Canonical `tonePresetId` persistence with backward-compatible display resolution for legacy Turkish session records, stable storage-key hashing so booth notes and glossaries survive language switches, and `ResizeObserver` tracking on active segmented pills so `SlidingThumb` resizes smoothly on `TR ↔ EN` changes.

### Changed
- **Turkish UI Copy & Terminology Polish:** Unified the entire Turkish UI on a consistent `sen` register; eliminated the `Metni Temizle` vs. `Metin temizlendi` ambiguity (`Metni Düzenle` / `Metin silindi`); standardized archive naming to `Miks ve Arşiv`; refined interpreting booth terminology (`Mikrofonu Sustur`, `Sınav Kilidi`, `Metne göz atma`, `Atlama`, `Kırpılma`, `çift kanallı miks`, `not alanı`, sync offset direction labels `-500 ms (öne)` / `+500 ms (geriye)`); fixed the spoken Turkish TTS preview spelling (`simültane`), TDK orthography (`Resmî`, `söz dizimi`, `veri tabanları`), and localized previously leaked English backend warnings/audio errors.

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
