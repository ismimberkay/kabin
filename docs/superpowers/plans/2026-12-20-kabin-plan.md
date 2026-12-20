# Kabin Implementation Plan

> **For agentic workers:** Parallel independent tracks with strictly disjoint file ownership, followed by integration, review, and full verification.

**Goal:** Build the Kabin Tauri v2 simultaneous interpreting practice & simulation desktop app with Gemini 3.8 Flash TTS, Edge TTS fallback, local cache, AudioWorklet PCM recording, and non-destructive mixing.

**Architecture:** React 19 + TypeScript strict UI & Web Audio recording/mixing engine communicating via typed Tauri v2 IPC commands with a thin Rust backend handling `.docx` extraction, Gemini/Edge TTS synthesis, disk cache, and organized session storage.

**Tech Stack:** Tauri v2, Rust, React 19, TypeScript strict, Vite 6, Tailwind CSS v4, Vitest, lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-20-kabin-design.md`

## Global Constraints
- TypeScript strict mode (`strict: true`, no implicit `any`), no `React.FC`.
- OKLCH semantic tokens only in UI (`src/styles/tokens.css`), no raw hex in components, `min-h-[100dvh]`, WCAG 2.2 AA contrast, `prefers-reduced-motion`, `:focus-visible`.
- No banned display faces (no Inter, Roboto, Arial, Poppins, DM Sans, Space Grotesk).
- Never permanently delete user recordings; cache clear only clears TTS audio cache directory.
- No code comments unless strictly necessary.

## Shared IPC Contract (Rust <-> TypeScript)

Commands exposed in `src-tauri/src/commands.rs`:
1. `read_source_file(path: String) -> Result<SourceDocument, String>`
   - `SourceDocument { title: String, text: String, paragraphs: Vec<String>, word_count: usize }`
2. `prepare_tts(request: TtsRequest) -> Result<TtsResult, String>`
   - `TtsRequest { text: String, language: String, speed: String, tone: String, engine: String, model: Option<String>, voice: Option<String> }`
   - `TtsResult { cache_key: String, audio_path: String, mime_type: String, from_cache: bool, engine_used: String, fallback_notice: Option<String>, chunks: Vec<TextChunkMeta> }`
   - `TextChunkMeta { index: usize, text: String, start_char: usize, end_char: usize, weight: f64 }`
3. `read_binary_file(path: String) -> Result<Vec<u8>, String>` (reads cached TTS or session WAV bytes for Web Audio)
4. `get_cache_stats() -> Result<CacheStats, String>`
   - `CacheStats { entry_count: usize, total_bytes: u64, cache_dir: String }`
5. `clear_tts_cache() -> Result<CacheStats, String>`
6. `save_session(payload: SaveSessionPayload) -> Result<SessionMetadata, String>`
   - `SaveSessionPayload { source_title: String, source_text: String, language: String, speed: String, tone: String, engine_used: String, tts_audio_path: String, clean_wav_base64: String, mix_wav_base64: String, original_gain: f32, translation_gain: f32, sync_offset_ms: i32, normalize: bool, stereo_split: bool, duration_sec: f64 }`
7. `update_session_mix(payload: UpdateMixPayload) -> Result<SessionMetadata, String>`
   - `UpdateMixPayload { session_id: String, mix_wav_base64: String, original_gain: f32, translation_gain: f32, sync_offset_ms: i32, normalize: bool, stereo_split: bool }`
8. `list_sessions() -> Result<Vec<SessionMetadata>, String>`
9. `get_settings() -> Result<AppSettings, String>`
10. `save_settings(settings: AppSettings) -> Result<AppSettings, String>`
11. `open_path_in_explorer(path: String) -> Result<(), String>`

## Parallel Tracks
- **Track A (Rust TTS & Extraction):** `src-tauri/src/models.rs`, `src-tauri/src/docx_reader.rs`, `src-tauri/src/tts/*`
- **Track B (Rust Cache, Storage & Commands):** `src-tauri/src/storage/*`, `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/main.rs`
- **Track C (TS Audio & Mix Engine):** `src/audio/*`, `src/audio/__tests__/*`
- **Track D (TS Design System & UI):** `src/styles/*`, `src/types/app.ts`, `src/lib/tauriApi.ts`, `src/components/*`, `src/App.tsx`, `src/main.tsx`
