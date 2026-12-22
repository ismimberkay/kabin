# Kabin

[![Tauri v2 · Rust · React](https://img.shields.io/badge/Tauri_v2-Rust_%2B_React-0F172A)](#installation--setup)
[![Local-First Storage](https://img.shields.io/badge/Storage-Local--First-15803D)](#privacy--network)
[![Version 1.1.1](https://img.shields.io/badge/Version-1.1.1-1D4ED8)](#features)
[![License: MIT](https://img.shields.io/badge/License-MIT-B45309)](#license)

<p align="center">
  <a href="https://berkaymanci.cloud/"><img src="https://img.shields.io/badge/WEB-berkaymanci.cloud-0F172A?style=for-the-badge&labelColor=1E293B" alt="berkaymanci.cloud" /></a>
  <a href="mailto:contact@berkaymanci.cloud"><img src="https://img.shields.io/badge/MAIL-contact%40berkaymanci.cloud-2563EB?style=for-the-badge&labelColor=1E293B" alt="contact@berkaymanci.cloud" /></a>
</p>

**A desktop simultaneous interpreting studio that pairs speech synthesis with synchronized microphone recording—so students can practice EN ↔ TR booth delivery, review dual-track mixes, and archive sessions locally.**

Built with **Tauri v2**, **Rust**, **React 19**, **TypeScript**, **Vite**, and **Tailwind CSS**. Runs as a native desktop application on Windows, macOS, and Linux with full **Turkish** and **English** interface localization. Microphone capture (`AudioWorklet`), VU metering, off-thread dual-track WAV mixing (`mixWorker.ts`), and Web Worker MP3 export run locally on the machine; only speech text leaves the device when synthesizing uncached TTS audio or running optional Gemini proofreading and auto-titling, alongside an on-demand check against the GitHub Releases API.

> **Quick Start:** Download a prebuilt installer from [GitHub Releases](https://github.com/ismimberkay/kabin/releases/latest), or run `npm ci && npm run tauri dev` from the repository root (requires Node.js 22+ and Rust stable).

---

## Quick Navigation

**For Users:** [Why This App?](#why-this-app) · [Features](#features) · [Privacy & Network](#privacy--network) · [Views](#views) · [Known Limitations](#known-limitations)

**For Developers:** [Installation & Setup](#installation--setup) · [Scripts & Testing](#scripts--testing) · [Project Structure](#project-structure) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](#license)

---

## Why This App?

* **Booth-realistic practice tailored to your focus level:** Import `.txt`, `.docx`, or `.pdf` scripts (or paste text) for TTS, or import external `.mp3`, `.wav`, `.m4a`, `.ogg`, or `.flac` recordings directly without TTS; choose EN → TR or TR → EN direction, pace (`~100` to `~170` WPM), and speaking tone, switch between 5 OKLCH themes and 3 interface density modes (Simple, Balanced, Detailed), and record live interpreting with cough-mute (`M`), blind mode, exam lock, and booth notes & glossary.
* **Post-session dual-track mixing and archiving:** Review recordings with variable speed (`0.75x–1.5x`), A-B looping, synced transcript, error markers, and a self-evaluation rubric; adjust original vs. interpreter gain, sync offset (`ms`), loudness normalization, and L/R stereo split via off-thread WAV mixing (`mixWorker.ts`), export `clean.mp3` or `mix.mp3`, and search past attempts saved automatically as `<slug>_deneme-XX`.
* **Local-first storage with scoped IPC boundaries:** Audio recordings, transcripts, and SHA-256 TTS caches stay on your disk, filesystem and external-URL IPC commands are strictly scoped in Rust (`open_external_url`, `open_path_in_explorer`, `read_binary_file`, with internal output-directory validation via `validate_output_dir`), and an optional Gemini API key is stored in the OS keyring (`crypto-rust` DH-encrypted D-Bus on Linux) with IPC redaction.

---

## How Kabin Compares

Other interpreting practice tools exist, including paid platforms and tools built for classroom assessment or AI scoring. Kabin focuses on free, open-source, local-first EN ↔ TR practice on desktop.

### Free practice material

- [EU Speech Repository](https://knowledge-centre-translation-interpretation.ec.europa.eu/en/training-tools-and-support/training-tools): speeches in over 30 languages for conference interpreting practice, provided by the European Commission.

---

## Installation & Setup

### Prebuilt Binaries (GitHub Releases)

Download the desktop installer for your platform from [GitHub Releases](https://github.com/ismimberkay/kabin/releases/latest) (latest: **`v1.1.1`**):

| Platform | Recommended | Alternative | Notes |
| --- | --- | --- | --- |
| **Windows** (x64) | [Kabin_1.1.1_x64-setup.exe](https://github.com/ismimberkay/kabin/releases/download/v1.1.1/Kabin_1.1.1_x64-setup.exe) (4.89 MB) | [Kabin_1.1.1_x64_en-US.msi](https://github.com/ismimberkay/kabin/releases/download/v1.1.1/Kabin_1.1.1_x64_en-US.msi) (6.54 MB) | NSIS `.exe` installer recommended |
| **macOS** (13.3+) | [Kabin_1.1.1_aarch64.dmg](https://github.com/ismimberkay/kabin/releases/download/v1.1.1/Kabin_1.1.1_aarch64.dmg) (5.64 MB) — M1/M2/M3/M4 | [Kabin_1.1.1_x64.dmg](https://github.com/ismimberkay/kabin/releases/download/v1.1.1/Kabin_1.1.1_x64.dmg) (6.00 MB) — Intel | Ad-hoc signed: `xattr -cr /Applications/Kabin.app` or allow in **Privacy & Security** |
| **Linux** (x64) | [Kabin_1.1.1_amd64.deb](https://github.com/ismimberkay/kabin/releases/download/v1.1.1/Kabin_1.1.1_amd64.deb) (7.20 MB) — Ubuntu/Debian | [Kabin-1.1.1-1.x86_64.rpm](https://github.com/ismimberkay/kabin/releases/download/v1.1.1/Kabin-1.1.1-1.x86_64.rpm) (7.20 MB) · [AppImage](https://github.com/ismimberkay/kabin/releases/download/v1.1.1/Kabin_1.1.1_amd64.AppImage) (146.60 MB) | Use `.AppImage` for universal portable launch |

> **macOS signing & Gatekeeper:** Prebuilt macOS releases require macOS `13.3+` and are ad-hoc signed (not notarized) unless Apple Developer ID signing and notarization secrets are configured in GitHub Actions (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`, and optionally `APPLE_SIGNING_IDENTITY`). On ad-hoc builds, after dragging `Kabin.app` into `/Applications`, macOS Gatekeeper may block first launch—run `xattr -cr /Applications/Kabin.app` or approve it via **System Settings → Privacy & Security → Open Anyway**.

### Build from Source

**Requirements:** Node.js `22+`, Rust stable toolchain (`cargo`, `rustc`), and Tauri v2 OS prerequisites (WebView2 + MSVC Build Tools on Windows; macOS `13.3+` with Xcode Command Line Tools on macOS; `build-essential`, `curl`, `wget`, `file`, `pkg-config`, `libxdo-dev`, `libssl-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libwebkit2gtk-4.1-dev`, `libdbus-1-dev`, `libgstreamer1.0-dev`, `libgstreamer-plugins-base1.0-dev`, `gstreamer1.0-tools`, `gstreamer1.0-plugins-base`, `gstreamer1.0-plugins-good`, `gstreamer1.0-plugins-bad`, `gstreamer1.0-libav`, `patchelf` on Ubuntu/Debian, plus `libfuse2` on Ubuntu 22.04 / Debian 12 or `libfuse2t64` on Ubuntu 24.04+ when bundling `.AppImage`).

1. Clone the repository and install frontend dependencies:

```bash
git clone https://github.com/ismimberkay/kabin.git
cd kabin
npm ci
```

2. Launch the desktop app in development mode:

```bash
npm run tauri dev
```

3. Build a production desktop bundle:

```bash
npm run tauri build
```

Optional update-check repository override when testing forks (debug/development builds only):

```bash
# macOS / Linux
KABIN_GITHUB_REPO="owner/kabin" npm run tauri dev

# Windows PowerShell
$env:KABIN_GITHUB_REPO = "owner/kabin"; npm run tauri dev
```

---

## Features

| Area | Capability |
| --- | --- |
| **Document & Audio Import** | Reads `.txt`, `.docx`, and `.pdf` files up to `25 MB` (`20 MB` uncompressed `word/document.xml` zip-bomb cap for `.docx`; `200`-page and `2 MB` extracted-text caps for `.pdf`), and imports external `.mp3`, `.wav`, `.m4a`, `.ogg`, or `.flac` audio files up to `150 MB` via `read_external_audio_file` for practicing directly against real recordings without TTS. |
| **Speech Synthesis (TTS)** | Pluggable `ProviderRegistry` supporting `gemini-lite` (`gemini-3.8-flash-lite-tts`, default) and `gemini-flash` (`gemini-3.8-flash-tts`) with 8 Gemini voices, plus key-free `edge` (direct pure-Rust `Sec-MS-GEC` v2 WebSocket client in `src-tauri/src/tts/edge.rs` using Microsoft's unofficial Edge Read Aloud endpoint) defaulting to `en-US-AriaNeural` with 16 English voices across 6 groups (fast standard Neural voices `Aria`, `Guy`, `Jenny`, `Ryan`, `Sonia` first; slower Multilingual voices chunked at 650 chars) and 2 Turkish voices, session-wide clock-skew caching, bounded concurrency (up to 3 chunks), transient disconnect/empty-audio retries, live chunk/elapsed progress UI, in-Settings voice preview, and automatic fallback to Edge when unconfigured or rate-limited (`429`). |
| **Booth Controls** | EN → TR and TR → EN directions, 4 pace presets (`~100`, `~120`, `~145`, `~170` WPM), 6 speaking tone presets (`diplomatic`, `state-address`, `executive`, `broadcast-anchor`, `academic`, `conversational`), live volume adjustment, cough-mute (`M`), blind mode (setup-stage text hiding, off by default), practice-time text hiding (enabled by default), exam lock, and booth notes & glossary. |
| **Themes, Language, Density & Motion** | Full **Turkish & English** UI localization with instant switching from Settings, Welcome Onboarding, or the header palette popover (compile-time typed `src/i18n/`, `Intl.*` date/number/percent/plural formatting, localized native window title and OS file pickers); 5 OKLCH color themes (Booth Night default, Daylight warm light, Conference Hall diplomatic dark navy, Warm Booth low-blue dark, and WCAG AAA High Contrast) selectable both in Settings and during the live-preview **Onboarding theme picker** step, with CSP-safe anti-FOUC bootstrap (`public/theme-init.js`); 3 UI density modes (Simple, Balanced, Detailed default) with recording/export lock and safe resets for hidden controls; toggleable GPU-composited micro-interactions (sliding segmented indicators, tactile presses, spring switches, popover/modal/view entrances, on by default and respecting OS `prefers-reduced-motion`). |
| **Text Proofreading & Auto-Title** | Optional Gemini proofread-only cleanup and 3–6 word auto-title generation (tries `gemini-3.5-flash-lite`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-2.5-flash`, then dynamically discovers up to 2 compatible Flash text models via `/v1beta/models`) with inline diff review and per-word undo; falls back to offline local formatting cleanup (dehyphenation, standalone page numbers, dividers, footnotes, stage cues, mega-paragraph splitting) when no API key is configured or Gemini fails. |
| **Recording & Mix Studio** | Web Audio API microphone capture via static same-origin `AudioWorklet` (`public/pcm-recorder-worklet.js`, with fallback) and live VU meter; Mix Studio with variable playback speed (`0.75x–1.5x`), A-B loop, synced transcript, error markers & self-evaluation rubric, dual-track gain (`0.30` original / `0.80` translation default), sync offset (`ms`), normalization, L/R stereo split, zero-copy `ArrayBuffer` off-thread Web Worker WAV mixing (`src/audio/mixWorker.ts`), and Web Worker `@breezystack/lamejs` MP3 export. |
| **Session Archive** | Saves `original.*`, `clean.wav`, `mix.wav`, `session.json`, and optional `clean.mp3` / `mix.mp3` into `~/Documents/Kabin/<slug>_deneme-XX` (configurable output folder); search, filter, non-destructive single or **Clear All Recent Sessions** deletion (with confirmation dialog resetting counters and 7-day stats) to OS Recycle Bin / Trash, and one-click sidebar **Audio Cache** clear (`0 MB`). |
| **Security & IPC Boundaries** | Strict CSP (`script-src 'self'; worker-src 'self'`, no `blob:`) in `src-tauri/tauri.conf.json`; `opener:default` removed in favor of scoped `open_external_url` (`https://aistudio.google.com/apikey` and `https://github.com/ismimberkay/kabin/releases/*`); `read_binary_file` and `read_external_audio_file` (`150 MB` cap, dotfile/sensitive-dir/UNC blocking); `save_session` verifies `tts_cache` paths and performs a bounded `150 MB` streaming copy for external audio; `open_path_in_explorer` and `validate_output_dir` block system/root/UNC paths; macOS `Info.plist` microphone permission; DH-encrypted Linux D-Bus keyring (`crypto-rust`) and Unix `0600` fallback `settings.json` permissions. See [SECURITY.md](SECURITY.md). |

---

## Privacy & Network

Kabin has no backend server, telemetry, or analytics. Audio recordings, session metadata (`session.json`), settings (`settings.json`), daily usage counters, and TTS cache files stay on your local disk. When offline, archived sessions, dual-track mixing, MP3 export, local text cleanup, and previously cached TTS audio continue to work; synthesizing uncached speeches, Gemini proofreading/auto-titling, and release checks require internet access.

| Source | Data Provided | Cache TTL |
| --- | --- | --- |
| **Google Gemini API** (`generativelanguage.googleapis.com`) | Optional TTS synthesis (`gemini-3.8-flash-lite-tts`, `gemini-3.8-flash-tts`), speech proofreading, and auto-title generation (`gemini-3.5-flash-lite`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-2.5-flash`, plus `/v1beta/models` Flash text discovery) using your own API key (sent only when configured and triggered). | TTS audio + `.timing.json` cached on disk by SHA-256 key until manually cleared in the sidebar or Settings. |
| **Microsoft Edge Read Aloud** (direct `Sec-MS-GEC` v2 WebSocket client) | Key-free neural TTS synthesis via Microsoft's unofficial Edge Read Aloud endpoint when Edge is selected or used as fallback. Intended for personal, non-commercial practice; endpoint availability may change without notice. | TTS audio + `.timing.json` cached on disk by SHA-256 key until manually cleared in the sidebar or Settings. |
| **GitHub Releases API** (`api.github.com/repos/ismimberkay/kabin/releases/latest`) | Latest release tag and notes on manual check from Settings (`8 s` timeout, `512 KB` response cap; release URLs allowlisted strictly to `https://github.com/ismimberkay/kabin/releases/*`). | None (fetched on demand only). |

| Permission | Why it is needed |
| --- | --- |
| **Microphone access (WebView & macOS `Info.plist`)** | Captures the interpreter voice track during practice sessions via `public/pcm-recorder-worklet.js` and drives the live VU meter (`NSMicrophoneUsageDescription` declared in `src-tauri/Info.plist`). |
| **Rust-mediated native file & folder pickers (`pick_source_file`, `pick_external_audio_file`, `pick_output_directory`)** | `src-tauri/capabilities/default.json` grants only `core:default` (`dialog:default` and `opener:default` are excluded from WebView capabilities). Native OS pickers are invoked strictly via Rust IPC commands that register user-selected canonical paths in backend `AuthorizedPaths` tracking for importing `.txt` / `.docx` / `.pdf` scripts, importing external `.mp3` / `.wav` / `.m4a` / `.ogg` / `.flac` audio, and choosing a custom recordings folder. |
| **Scoped Rust `open_external_url` & `open_path_in_explorer`** | `opener:default` is excluded from capabilities; `open_path_in_explorer` reveals verified Kabin session and app data folders in the OS file manager, and `open_external_url` opens only `https://aistudio.google.com/apikey` and `https://github.com/ismimberkay/kabin/releases/*` in the default browser. |
| **OS Keyring (`app.kabin.studio` / `gemini_api_key`)** | Stores the optional Gemini API key in Windows Credential Manager, macOS Keychain, or Linux Secret Service (`sync-secret-service` with DH-encrypted D-Bus via `crypto-rust`), migrating and scrubbing any legacy plaintext key in `settings.json`. If the OS keyring is unavailable or write fails, Kabin falls back to storing the key locally in `settings.json` (`apiKeyInKeyring: false`, written with `0600` permissions on Unix). Across Tauri IPC, only `hasApiKey` and a masked hint (e.g. `AIza••••7xQ2`) are exposed to the UI. |

---

## Views

The desktop UI supports both **Turkish** and **English** (`Türkçe` / `English`), 5 OKLCH color themes, 3 interface density modes (Simple, Balanced, Detailed), and toggleable micro-interactions. The workspace uses a rebalanced fullscreen-ready **3-column layout** (compact `240px`/`252px` left archive sidebar, flexible `minmax(0,1fr)` center Speech Text editor scaling smoothly in width and height, and compact `336px`/`348px` right speech controls panel) and is organized around three views:

* **Practice Booth (`Canlı Kabin` / `Live Booth`):** Document or external audio import, speech/voice controls, header theme/language/density switchers, blind mode, exam lock, cough mute (`M`), notes & glossary, and live VU-metered microphone recording.
* **Mix Studio (`Miks ve Arşiv` / `Mix & Archive`):** Dual-track playback with variable speed (`0.75x–1.5x`), A-B loop, synced transcript, error markers, self-evaluation rubric, original/interpreter gain, sync offset, normalization, L/R stereo split, and off-thread WAV/MP3 export.
* **Session Archive (Sidebar):** Collapsible sidebar with searchable local session history, one-click Clear All Recent Sessions (with confirmation), one-click Audio Cache clear (`0 MB`), folder reveal, Appearance & Settings modal, and Recycle Bin / Trash removal.

---

## Scripts & Testing

```bash
# Type-check TypeScript
npx tsc --noEmit

# Run frontend unit tests (Vitest)
npm test

# Build frontend assets
npx vite build

# Format, lint, and test Rust backend
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

---

## Project Structure

<details>
<summary><strong>Directory layout</strong></summary>

```text
kabin/
├── .github/
│   ├── ISSUE_TEMPLATE/             # Bug report and feature request templates
│   ├── PULL_REQUEST_TEMPLATE.md    # Pull request verification checklist
│   └── workflows/
│       ├── ci.yml                  # Frontend + cross-OS Rust fmt/clippy/test pipeline
│       └── release.yml             # Cross-OS Tauri draft GitHub Release workflow on v* tags
├── CHANGELOG.md                    # Release history and notable changes
├── CONTRIBUTING.md                 # Local setup, code style, and PR guidelines
├── LICENSE                         # MIT license
├── SECURITY.md                     # Vulnerability reporting and security model summary
├── package.json                    # Frontend metadata, dependencies, and npm scripts
├── public/
│   ├── favicon.svg                 # Source vector icon for web and desktop icon generation
│   ├── pcm-recorder-worklet.js     # Static same-origin AudioWorklet for PCM microphone capture
│   └── theme-init.js               # CSP-safe anti-FOUC theme and motion bootstrap script
├── src/
│   ├── App.tsx                     # Main workspace state, shortcuts, and view routing
│   ├── audio/                      # Recorder, sync player, WAV mixer, diff/progress helpers
│   │   ├── mixWorker.ts            # Off-thread Web Worker for dual-track WAV mixing
│   │   ├── mp3Worker.ts            # Off-thread Web Worker for MP3 encoding
│   │   └── __tests__/              # Vitest audio, MP3, diff, and text-progress unit tests
│   ├── components/                 # Practice booth, mix studio, archive, settings, onboarding, shortcuts, sliding indicators
│   ├── i18n/                       # Typed TR/EN catalogs, Intl formatters, backend error localizer, React provider
│   ├── lib/
│   │   ├── tauriApi.ts             # Runtime-guarded Tauri IPC wrappers
│   │   └── theme.ts                # Theme presets, UI density options, and localStorage sync
│   ├── styles/tokens.css           # OKLCH color themes, shadows, and motion design tokens
│   └── types/app.ts                # Shared TypeScript interfaces and presets
└── src-tauri/
    ├── Cargo.toml                  # Rust dependencies and OS-specific keyring backends
    ├── Entitlements.plist          # macOS Hardened Runtime audio-input entitlement
    ├── Info.plist                  # macOS TCC microphone usage description
    ├── tauri.conf.json             # Tauri v2 window, bundle, and strict CSP config
    ├── capabilities/default.json   # Tauri v2 capability allowlist
    ├── icons/                      # Multi-resolution .ico, .icns, PNG, and Windows Appx icons
    └── src/
        ├── lib.rs                  # App builder, managed state, and IPC command registration
        ├── commands.rs             # Scoped IPC command handlers
        ├── docx_reader.rs          # .txt / .docx / .pdf parser with size and zip-bomb guards
        ├── models.rs               # Shared serde structs and API key redaction helpers
        ├── updater.rs              # GitHub Releases semver check with URL allowlist
        ├── storage/                # Settings, OS keyring, SHA-256 TTS cache, session archive, usage stats
        └── tts/                    # Provider registry, chunker, Gemini & Edge TTS, text polish, WAV utils
```

</details>

---

## Known Limitations

* **JS Worker memory pressure on long sessions:** Dual-track WAV mixing (`src/audio/mixWorker.ts`) and MP3 encoding (`@breezystack/lamejs` in `src/audio/mp3Worker.ts`) run inside WebView Web Workers, which still share the WebView process memory. Typical practice speeches (`~2–10` minutes) run smoothly, while very long sessions (e.g., `20–25+` minutes) or large external audio files near the size cap can increase WebView memory usage and slow down MP3 export. Microphone capture is automatically capped and cleanly auto-stopped before exceeding the `150 MB` WAV session save limit (`MAX_SESSION_AUDIO_BYTES`, computed from the active capture sample rate, 16-bit PCM depth, and mono channel count with WAV header headroom — ~`27` min at `48 kHz` or ~`29.7` min at `44.1 kHz`). Enabling Stereo L/R split in Mix Studio doubles `mix.wav` size and halves the maximum WAV duration (~`13.5` min at `48 kHz`); oversized stereo WAV exports are blocked before IPC with a localized notice recommending mono WAV or MP3 export.
* **Hard input limits are intentional safeguards:** External audio imports are capped at `150 MB` (`read_external_audio_file`, `read_binary_file`, and the bounded `save_session` copy), documents are capped at `25 MB` (`20 MB` uncompressed `word/document.xml` for `.docx`; `200` pages and `2 MB` extracted text for `.pdf`), and archived session/shared audio payloads are capped at `150 MB` with `4 MB` session metadata. These bounds are deliberate security and stability safeguards that prevent memory exhaustion, WebView OOM crashes, and unbounded resource consumption from oversized or malformed inputs.
* **Unofficial Edge TTS endpoint:** Key-free Edge synthesis uses a direct `Sec-MS-GEC` v2 WebSocket client against Microsoft's unofficial Edge Read Aloud endpoint; it is intended for personal, non-commercial study and may be rate-limited or break without notice.
* **Local API key fallback without OS keyring:** On environments where an OS keyring or Linux Secret Service daemon is unavailable, the optional Gemini API key falls back to `settings.json` on local disk (`apiKeyInKeyring: false`, written with `0600` permissions on Unix).
* **Scanned PDFs are not OCR-processed:** Image-only or password-protected PDFs cannot be extracted and return an error requesting selectable text or an unlocked file.
* **TTS generation requires internet access:** Synthesizing new uncached scripts depends on Google Gemini or Microsoft Edge endpoints; only previously cached scripts play offline.
* **Unsigned / ad-hoc release binaries:** Default builds are not Developer ID notarized unless platform signing certificates are configured (macOS `.dmg` builds are ad-hoc signed); Windows SmartScreen and macOS Gatekeeper (macOS `13.3+`) may warn on first launch. On macOS (including Apple Silicon), copy `Kabin.app` to `/Applications` and run `xattr -cr /Applications/Kabin.app` or allow it under **System Settings → Privacy & Security → Open Anyway**.

---

## License

MIT — see [LICENSE](LICENSE).
