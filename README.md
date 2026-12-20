# Kabin

[![Tauri v2 · Rust · React](https://img.shields.io/badge/Tauri_v2-Rust_%2B_React-0F172A)](#setup)
[![Local-Only Storage](https://img.shields.io/badge/Storage-Local--Only-15803D)](#privacy--network)
[![Version 0.1.0](https://img.shields.io/badge/Version-0.1.0-1D4ED8)](#features)
[![License: MIT](https://img.shields.io/badge/License-MIT-B45309)](#license)

**A desktop simultaneous interpreting studio that pairs speech synthesis with synchronized microphone recording—so students can practice EN ↔ TR booth delivery, review dual-track mixes, and archive sessions locally.**

Built with **Tauri v2**, **Rust**, **React 19**, **TypeScript**, **Vite**, and **Tailwind CSS**. Runs as a native desktop application (primary target Windows 10/11, with macOS Keychain and Linux Secret Service keyring backends configured in Rust). Microphone capture, VU metering, dual-track WAV mixing, and MP3 export run locally on the machine; only speech text leaves the device when synthesizing TTS audio or running optional Gemini proofreading, plus a manual check against the GitHub Releases API.

> **Quick Start:** Run `npm ci && npm run tauri dev` from the repository root (requires Node.js 22+ and Rust stable).

---

## Quick Navigation

**For Users:** [Why This App?](#why-this-app) · [Features](#features) · [Privacy & Network](#privacy--network) · [Known Limitations](#known-limitations)

**For Developers:** [Setup](#setup) · [Scripts & Testing](#scripts--testing) · [Project Structure](#project-structure) · [License](#license)

---

## Why This App?

* **Booth-realistic practice without manual setup:** Import `.txt`, `.docx`, or `.pdf` speeches (or paste text), select EN → TR or TR → EN direction, speaking pace (`~100` to `~170` WPM), and tone, then record your live interpretation synchronized against the synthesized source track.
* **Post-session mix review and archiving:** Adjust original vs. interpreter gain, sync offset, normalization, and L/R stereo split after recording, export `clean.mp3` or `mix.mp3`, and search past attempts organized automatically as `<slug>_deneme-XX`.
* **Local-first storage with strict secret isolation:** Recordings, transcripts, and TTS caches stay on disk under your control, while an optional Gemini API key is stored in the OS keyring and redacted before crossing the Tauri IPC boundary.

---

## Setup

**Requirements:** Node.js 22+, Rust stable toolchain (`cargo`, `rustc`), and Tauri v2 OS prerequisites (WebView2 + MSVC Build Tools on Windows; Xcode Command Line Tools on macOS; `webkit2gtk` + `libsecret` dev packages on Linux).

1. Clone the repository and install frontend dependencies:

```bash
git clone https://github.com/berkaymanci/kabin.git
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

Optional update-check repository override when testing forks:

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
| **Document Import** | Reads `.txt`, `.docx`, and `.pdf` files up to `25 MB`; enforces a `20 MB` uncompressed XML cap on `word/document.xml` to prevent zip-bomb OOMs. |
| **Speech Synthesis (TTS)** | Pluggable `ProviderRegistry` supporting `gemini-lite` (`gemini-3.8-flash-lite-tts`), `gemini-flash` (`gemini-3.8-flash-tts`), and key-free `edge` (Microsoft Edge Neural TTS) with `3000`-character chunking and automatic fallback to Edge when unconfigured or rate-limited. |
| **Booth Controls** | EN → TR and TR → EN directions, 4 pace presets (`~100`, `~120`, `~145`, `~170` WPM), 6 speaking tone presets, default voices (`Kore`, `en-US-AndrewMultilingualNeural`, `tr-TR-AhmetNeural`), live volume adjustment, and practice-time text hiding (enabled by default). |
| **Text Proofreading** | Optional Gemini-assisted proofread-only speech cleanup with inline diff review and per-word undo, plus offline local paragraph/format cleanup when no API key is configured. |
| **Recording & Mix Studio** | Web Audio API microphone capture (`AudioWorklet` with fallback) with real-time VU meter; dual-track mixer with default `0.30` original / `0.80` translation gain, sync offset (`ms`), normalization, L/R stereo split, WAV save, and `@breezystack/lamejs` MP3 export. |
| **Session Archive** | Saves `original.*`, `clean.wav`, `mix.wav`, `session.json`, and optional `clean.mp3` / `mix.mp3` into `~/Documents/Kabin/<slug>_deneme-XX` (configurable output folder); search, filter, and non-destructive deletion to OS Recycle Bin / Trash. |
| **Security & IPC Boundaries** | Explicit Content Security Policy in `tauri.conf.json`; `read_binary_file` scoped to canonical `tts_cache` and sessions directories; `open_path_in_explorer` restricted to canonical app directories; `save_session` validates `ttsAudioPath` stays inside `tts_cache`. |

---

## Privacy & Network

Kabin has no backend server, telemetry, or analytics. Audio recordings, session metadata (`session.json`), settings (`settings.json`), daily usage counters, and TTS cache files remain strictly on your local disk. When offline, existing archived sessions, local text cleanup, and previously cached TTS audio continue to work; new speech synthesis and update checks require internet access.

| Source | Data Provided | Cache TTL |
| --- | --- | --- |
| **Google Gemini API** (`generativelanguage.googleapis.com`) | Optional TTS audio synthesis, speech proofreading, and auto-title generation using your own API key (sent only when configured and triggered). | TTS audio + `.timing.json` cached on disk by SHA-256 key until manually cleared in Settings. |
| **Microsoft Edge Read Aloud** (`kothok-edge-tts`) | Key-free neural TTS synthesis when Edge engine is selected or used as fallback. | TTS audio + `.timing.json` cached on disk by SHA-256 key until manually cleared in Settings. |
| **GitHub Releases API** (`api.github.com/repos/berkaymanci/kabin/releases/latest`) | Latest release tag and notes on manual check from Settings (`8 s` timeout; release URLs allowlisted to `https://github.com/`). | None (fetched on demand only). |

| Permission | Why it is needed |
| --- | --- |
| **Microphone access (WebView)** | Captures the interpreter voice track during practice sessions and drives the live VU meter. |
| **Tauri `dialog:default`** | Opens native OS file/folder pickers for importing `.txt` / `.docx` / `.pdf` scripts and choosing a custom recordings folder. |
| **Tauri `opener:default`** | Opens verified Kabin session folders in the OS file manager and opens allowlisted `https://github.com/` release pages in the default browser. |
| **OS Keyring (`app.kabin.studio` / `gemini_api_key`)** | Stores the optional Gemini API key in Windows Credential Manager, macOS Keychain, or Linux Secret Service; only a masked hint (e.g. `AIza••••7xQ2`) and `hasApiKey` boolean cross IPC to the UI. |

---

## Scripts & Testing

```bash
# Type-check TypeScript
npx tsc --noEmit

# Run frontend unit tests (Vitest)
npm test

# Build frontend assets
npm run build

# Check and test Rust backend
cd src-tauri
cargo check --all-targets
cargo test
```

---

## Project Structure

<details>
<summary><strong>Directory layout</strong></summary>

```text
kabin/
├── .github/workflows/ci.yml       # Frontend + Windows Rust CI pipeline
├── package.json                   # Frontend dependencies and npm scripts
├── src/
│   ├── App.tsx                    # Main workspace state and view routing
│   ├── audio/                     # Recorder, sync player, WAV mixer, MP3 encoder, diff/sync helpers
│   ├── components/                # Practice booth, mix studio, archive, settings, onboarding UI
│   ├── lib/tauriApi.ts            # Runtime-guarded Tauri IPC wrappers
│   └── types/app.ts               # Shared TypeScript interfaces and presets
└── src-tauri/
    ├── Cargo.toml                 # Rust dependencies and OS-specific keyring targets
    ├── tauri.conf.json            # Tauri v2 window, bundle, and strict CSP config
    ├── capabilities/default.json  # Tauri v2 capability allowlist
    └── src/
        ├── lib.rs                 # App builder, managed state, and IPC command registration
        ├── commands.rs            # Scoped IPC command handlers
        ├── docx_reader.rs         # .txt / .docx / .pdf parser with size & zip-bomb guards
        ├── models.rs              # Shared serde structs and API key redaction helpers
        ├── updater.rs             # GitHub Releases semver check with URL allowlist
        ├── storage/               # Settings, OS keyring, SHA-256 TTS cache, session archive, usage
        └── tts/                   # Provider registry, chunker, Gemini & Edge TTS, text polish, WAV
```

</details>

---

## Known Limitations

* **Scanned PDFs are not OCR-processed:** Image-only or password-protected PDFs cannot be extracted and return an error asking for selectable text or an unlocked file.
* **TTS generation requires internet access:** Synthesizing new uncached scripts depends on Google Gemini or Microsoft Edge endpoints; only previously cached scripts play offline.
* **Turkish UI localization:** The desktop interface copy and error messages are currently written in Turkish only.
* **Unsigned release binaries:** Default `npm run tauri build` output is not code-signed unless signing certificates are configured locally.

---

## License

MIT — see [LICENSE](LICENSE).
