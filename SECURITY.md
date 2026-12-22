# Security Policy

## Supported Versions

Security fixes are provided for the latest minor release of Kabin.

| Version | Supported |
| --- | --- |
| `1.1.x` | Yes |
| `< 1.1.0` | No |

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.

Report vulnerabilities privately through GitHub Security Advisories:

- [Report a vulnerability](https://github.com/ismimberkay/kabin/security/advisories/new)

Include as much of the following as possible:

- Affected component (frontend WebView, Tauri IPC command, file parser, storage, or updater)
- Kabin version and operating system
- Reproduction steps or proof of concept
- Potential impact and any suggested remediation

You can expect an initial acknowledgement within 7 days. Once confirmed, a fix will be prepared and coordinated before public disclosure.

## Security Model Summary

Kabin is a local-first Tauri v2 desktop application with no application backend server or telemetry.

### Content Security Policy & Capabilities

- `src-tauri/tauri.conf.json` enforces an explicit Content Security Policy (`default-src 'self'`, `script-src 'self'`, `worker-src 'self'`, `connect-src ipc: http://ipc.localhost`) with no `blob:` allowances in `script-src` or `worker-src`, while `media-src` and `img-src` permit `blob:`/`data:`, `style-src` permits `'unsafe-inline'`, and `object-src`, `base-uri`, `form-action`, and `frame-ancestors` are `'none'`.
- Microphone PCM capture runs in a static same-origin AudioWorklet (`public/pcm-recorder-worklet.js`) under `script-src 'self'`, and WAV mixing (`src/audio/mixWorker.ts`) and MP3 encoding (`src/audio/mp3Worker.ts`) run as same-origin module workers under `worker-src 'self'`.
- `src-tauri/capabilities/default.json` grants only `core:default` to the `main` window. Both `dialog:default` and `opener:default` are intentionally excluded so WebView JavaScript cannot bypass Rust-mediated native picker authorization or invoke unscoped `reveal_item_in_dir` or open arbitrary URLs or schemes.
- macOS application bundles include `src-tauri/Info.plist` with `NSMicrophoneUsageDescription` for OS TCC microphone permission prompts.

### IPC & Filesystem Boundaries

- Hard input and output caps (`150 MB` external/session audio, `25 MB` source documents, `150 MB` WAV-aligned microphone capture cap — ~`27` min at `48 kHz` / ~`29.7` min at `44.1 kHz` mono 16-bit PCM with automatic stop — and bounded PDF worker memory/timeout) are intentional security and stability safeguards against memory exhaustion, WebView OOM crashes, and unbounded resource consumption from oversized or malformed inputs; WAV mixing (`mixWorker.ts`) and MP3 encoding (`mp3Worker.ts`) execute in WebView workers that still share the WebView process memory, so long sessions or near-cap external audio can increase memory pressure and MP3 export time.
- Native file and directory selection is mediated by Rust IPC commands (`pick_source_file`, `pick_external_audio_file`, `pick_output_directory`) that record user-selected canonical paths in Rust-side `AuthorizedPaths` registries before `read_source_file`, `read_external_audio_file`, `save_session` (external audio), or `save_settings` (`outputDir`) will accept them, preventing WebView JavaScript from accessing arbitrary forged filesystem paths. Out-of-scope or unauthorized IPC paths return uniform authorization errors without leaking filesystem existence or canonical path details.
- `open_external_url` is a scoped Rust IPC command that allowlists only `https://aistudio.google.com/apikey` and repository-scoped GitHub Release URLs (`https://github.com/ismimberkay/kabin/releases/*`, rejecting control characters and percent-encoded path traversal) before delegating to the OS URL opener.
- `read_binary_file` rejects UNC and device paths before canonicalization, restricts reads strictly to files inside the app's `tts_cache` or configured sessions directory, and enforces a `150 MB` file-size cap.
- `read_external_audio_file` requires a Rust-authorized path from `pick_external_audio_file` and imports user-selected `.mp3`, `.wav`, `.m4a`, `.ogg`, or `.flac` practice audio with a `150 MB` cap while blocking UNC/device paths, dotfiles, and sensitive directories.
- `open_path_in_explorer` rejects UNC/device paths, canonicalizes target paths, and allows opening only directories inside the configured sessions directory, `tts_cache`, or `app_data_dir`.
- `save_session` verifies that synthesized TTS audio (`ttsAudioPath`) resolves inside `tts_cache` with an allowlisted audio extension; when saving externally imported audio (`engineUsed: "external"`), it requires a Rust-authorized path (or an existing canonical sessions-directory audio file), validates the source path against dotfile, sensitive-directory, and UNC/device rules, and performs a bounded `150 MB` streaming copy from an opened file handle to prevent disk exhaustion and TOCTOU swaps. Session mutations are serialized and verify containment within the canonical sessions directory.
- `validate_output_dir` blocks system directories, filesystem roots, UNC/device paths, dotfile/hidden directory segments, and OS autostart/startup directories (such as Windows `Startup`, macOS `LaunchAgents`/`LaunchDaemons`, and Linux autostart directories) via component-based validation and ancestor canonicalization; new custom output directories selected through the UI must also be authorized via `pick_output_directory`.
- `read_source_file` requires a Rust-authorized path from `pick_source_file`, caps input documents (`.txt`, `.docx`, `.pdf`) at `25 MB`, caps uncompressed `word/document.xml` in `.docx` archives at `20 MB` (zip-bomb guard), and isolates `.pdf` extraction in a dedicated helper subprocess with a `512 MB` OS memory limit, a concurrency cap of `2` simultaneous workers, `200`-page and `2 MB` extracted-text caps, and a killable `20 s` timeout so malformed PDFs cannot stall or exhaust the main process.
- `check_for_updates` enforces an `8 s` HTTP timeout, caps HTTP response body reads (`512 KB`), restricts `KABIN_GITHUB_REPO` overrides to debug builds, and allowlists returned release URLs strictly to `https://github.com/ismimberkay/kabin/releases/*`.

### API Key Storage & Fallback Disclosure

- The optional Google Gemini API key is stored in the operating system credential store under service `app.kabin.studio` and user `gemini_api_key` (Windows Credential Manager, macOS Keychain, or Linux Secret Service via `sync-secret-service` with Diffie-Hellman encrypted D-Bus transport via `crypto-rust`, which requires `libdbus-1-dev` when building on Linux).
- Legacy plaintext keys found in `settings.json` are automatically migrated into the OS keyring and scrubbed from disk on load, and clearing the key always scrubs `settings.json` even when the OS keyring is unavailable.
- Across the Tauri IPC boundary, the raw secret is never returned to the WebView; the frontend receives only a `hasApiKey` boolean and a masked `apiKeyHint` (for example, `AIza••••7xQ2`).
- **Fallback disclosure:** If the OS keyring is unavailable or refuses writes (for example, on minimal or headless Linux setups without an active Secret Service daemon), Kabin falls back to persisting `geminiApiKey` in the local `settings.json` file (`apiKeyInKeyring: false`) so the application remains usable. On Unix systems (macOS and Linux), fallback `settings.json` files are written with `0600` (owner read/write only) permissions; on Windows, `settings.json` inherits the per-user `%APPDATA%` directory ACLs. Users running without an OS keyring should protect their local application config directory accordingly.
