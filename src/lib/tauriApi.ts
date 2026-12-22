import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCatalog, interpolate } from "../i18n";
import type {
  AppSettings,
  CacheStats,
  DailyUsageStats,
  LanguageDirection,
  MixSettings,
  PolishTextRequest,
  PolishTextResult,
  SaveSessionPayload,
  SessionMetadata,
  SourceDocument,
  ThemeId,
  TtsEngine,
  TtsProgressEvent,
  TtsRequest,
  TtsResult,
  UiLanguage,
  UiMode,
  UpdateCheckResult,
  UpdateMixPayload,
} from "../types/app";

export interface SaveSessionMixSettingsPayload extends MixSettings {
  sessionId: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function assertArrayBuffer(value: unknown, context = "read_binary_file"): ArrayBuffer {
  if (value instanceof ArrayBuffer) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    const view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return view.slice().buffer;
  }
  throw new Error(interpolate(getCatalog().tauriApi.unexpectedBinaryResponse, { context }));
}

const VALID_THEME_IDS: ReadonlySet<string> = new Set<ThemeId>([
  "booth-dark",
  "daylight",
  "parlamento",
  "warm-booth",
  "high-contrast",
]);

const VALID_UI_MODES: ReadonlySet<string> = new Set<UiMode>([
  "simple",
  "balanced",
  "detailed",
]);

const VALID_UI_LANGUAGES: ReadonlySet<string> = new Set<UiLanguage>(["tr", "en"]);

export function assertAppSettings(value: unknown, context = "settings"): AppSettings {
  if (
    !isPlainRecord(value) ||
    typeof value.defaultGeminiModel !== "string" ||
    typeof value.defaultOriginalGain !== "number" ||
    typeof value.defaultTranslationGain !== "number" ||
    typeof value.onboardingCompleted !== "boolean"
  ) {
    throw new Error(interpolate(getCatalog().tauriApi.invalidSettingsResponse, { context }));
  }
  const rawTheme = value.theme;
  if (rawTheme !== undefined && (typeof rawTheme !== "string" || !VALID_THEME_IDS.has(rawTheme))) {
    throw new Error(interpolate(getCatalog().tauriApi.invalidSettingsResponse, { context }));
  }
  const rawUiMode = value.uiMode;
  if (rawUiMode !== undefined && (typeof rawUiMode !== "string" || !VALID_UI_MODES.has(rawUiMode))) {
    throw new Error(interpolate(getCatalog().tauriApi.invalidSettingsResponse, { context }));
  }
  const rawUiLanguage = value.uiLanguage;
  if (
    rawUiLanguage !== undefined &&
    (typeof rawUiLanguage !== "string" || !VALID_UI_LANGUAGES.has(rawUiLanguage))
  ) {
    throw new Error(interpolate(getCatalog().tauriApi.invalidSettingsResponse, { context }));
  }
  const rawAnimationsEnabled = value.animationsEnabled;
  if (rawAnimationsEnabled !== undefined && typeof rawAnimationsEnabled !== "boolean") {
    throw new Error(interpolate(getCatalog().tauriApi.invalidSettingsResponse, { context }));
  }
  const theme: ThemeId = rawTheme === undefined ? "booth-dark" : (rawTheme as ThemeId);
  const uiMode: UiMode = rawUiMode === undefined ? "detailed" : (rawUiMode as UiMode);
  const uiLanguage: UiLanguage =
    rawUiLanguage === undefined ? "tr" : (rawUiLanguage as UiLanguage);
  const animationsEnabled: boolean =
    rawAnimationsEnabled === undefined ? true : rawAnimationsEnabled;
  return {
    ...value,
    theme,
    uiMode,
    uiLanguage,
    animationsEnabled,
  } as unknown as AppSettings;
}

export function assertSessionMetadata(value: unknown, context = "session"): SessionMetadata {
  if (
    !isPlainRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.sourceTitle !== "string" ||
    typeof value.originalAudioPath !== "string" ||
    typeof value.cleanAudioPath !== "string" ||
    typeof value.mixAudioPath !== "string" ||
    typeof value.durationSec !== "number"
  ) {
    throw new Error(interpolate(getCatalog().tauriApi.invalidSessionResponse, { context }));
  }
  return value as unknown as SessionMetadata;
}

export function assertTtsResult(value: unknown, context = "tts"): TtsResult {
  if (
    !isPlainRecord(value) ||
    typeof value.cacheKey !== "string" ||
    typeof value.audioPath !== "string" ||
    typeof value.engineUsed !== "string" ||
    !Array.isArray(value.chunks)
  ) {
    throw new Error(interpolate(getCatalog().tauriApi.invalidTtsResponse, { context }));
  }
  return value as unknown as TtsResult;
}

export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const internals = (
    window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } | null }
  ).__TAURI_INTERNALS__;
  return typeof internals === "object" && internals !== null && typeof internals.invoke === "function";
}

function assertTauriRuntime(): void {
  if (!isTauriRuntime()) {
    throw new Error(getCatalog().tauriApi.desktopOnly);
  }
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  assertTauriRuntime();
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw err instanceof Error ? err : new Error(typeof err === "string" ? err : String(err));
  }
}

export async function pickSourceFile(): Promise<string | null> {
  return invokeTauri<string | null>("pick_source_file");
}

export async function pickExternalAudioFile(): Promise<string | null> {
  return invokeTauri<string | null>("pick_external_audio_file");
}

export async function pickDirectory(): Promise<string | null> {
  return invokeTauri<string | null>("pick_output_directory");
}

export async function readSourceFile(path: string): Promise<SourceDocument> {
  return invokeTauri<SourceDocument>("read_source_file", { path });
}

export async function prepareTts(request: TtsRequest): Promise<TtsResult> {
  const result = await invokeTauri<unknown>("prepare_tts", { request });
  return assertTtsResult(result, "prepare_tts");
}

export async function listenTtsProgress(
  onProgress: (event: TtsProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const unlisten = await listen<unknown>("tts-progress", (event) => {
    const payload = event.payload;
    if (!isPlainRecord(payload)) {
      return;
    }
    const engine = typeof payload.engine === "string" ? payload.engine : "";
    const completedChunks =
      typeof payload.completedChunks === "number" && Number.isFinite(payload.completedChunks)
        ? Math.max(0, Math.floor(payload.completedChunks))
        : 0;
    const totalChunks =
      typeof payload.totalChunks === "number" && Number.isFinite(payload.totalChunks)
        ? Math.max(0, Math.floor(payload.totalChunks))
        : 0;
    if (totalChunks > 0) {
      onProgress({ engine, completedChunks, totalChunks });
    }
  });
  return unlisten;
}

export async function previewVoice(
  engine: TtsEngine,
  voice: string,
  language: LanguageDirection,
  model?: string
): Promise<TtsResult> {
  const result = await invokeTauri<unknown>("preview_voice", {
    engine,
    voice,
    language,
    model: model ?? null,
  });
  return assertTtsResult(result, "preview_voice");
}

export async function readBinaryFile(path: string): Promise<Uint8Array> {
  const raw = await invokeTauri<unknown>("read_binary_file", { path });
  return new Uint8Array(assertArrayBuffer(raw, "read_binary_file"));
}

export async function readExternalAudioFile(path: string): Promise<Uint8Array> {
  const raw = await invokeTauri<unknown>("read_external_audio_file", { path });
  return new Uint8Array(assertArrayBuffer(raw, "read_external_audio_file"));
}

export async function getCacheStats(): Promise<CacheStats> {
  return invokeTauri<CacheStats>("get_cache_stats");
}

export async function clearTtsCache(): Promise<CacheStats> {
  return invokeTauri<CacheStats>("clear_tts_cache");
}

export async function saveSession(payload: SaveSessionPayload): Promise<SessionMetadata> {
  const result = await invokeTauri<unknown>("save_session", { payload });
  return assertSessionMetadata(result, "save_session");
}

export async function updateSessionMix(payload: UpdateMixPayload): Promise<SessionMetadata> {
  const result = await invokeTauri<unknown>("update_session_mix", { payload });
  return assertSessionMetadata(result, "update_session_mix");
}

export async function saveSessionMixSettings(
  payload: SaveSessionMixSettingsPayload
): Promise<SessionMetadata> {
  const result = await invokeTauri<unknown>("save_session_mix_settings", { payload });
  return assertSessionMetadata(result, "save_session_mix_settings");
}

export async function saveSessionMp3(
  sessionId: string,
  fileName: "clean.mp3" | "mix.mp3",
  mp3Base64: string
): Promise<string> {
  return invokeTauri<string>("save_session_mp3", { sessionId, fileName, mp3Base64 });
}

export async function listSessions(): Promise<SessionMetadata[]> {
  const raw = await invokeTauri<unknown>("list_sessions");
  if (!Array.isArray(raw)) {
    throw new Error(
      interpolate(getCatalog().tauriApi.invalidSessionListResponse, { context: "list_sessions" })
    );
  }
  return raw.map((item) => assertSessionMetadata(item, "list_sessions"));
}

export async function trashSession(sessionId: string): Promise<SessionMetadata[]> {
  const raw = await invokeTauri<unknown>("trash_session", { sessionId });
  if (!Array.isArray(raw)) {
    throw new Error(
      interpolate(getCatalog().tauriApi.invalidSessionListResponse, { context: "trash_session" })
    );
  }
  return raw.map((item) => assertSessionMetadata(item, "trash_session"));
}

export async function trashAllSessions(): Promise<SessionMetadata[]> {
  const raw = await invokeTauri<unknown>("trash_all_sessions");
  if (!Array.isArray(raw)) {
    throw new Error(
      interpolate(getCatalog().tauriApi.invalidSessionListResponse, {
        context: "trash_all_sessions",
      })
    );
  }
  return raw.map((item) => assertSessionMetadata(item, "trash_all_sessions"));
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  return invokeTauri<UpdateCheckResult>("check_for_updates");
}

export async function getSettings(): Promise<AppSettings> {
  const result = await invokeTauri<unknown>("get_settings");
  return assertAppSettings(result, "get_settings");
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  const result = await invokeTauri<unknown>("save_settings", { settings });
  return assertAppSettings(result, "save_settings");
}

export async function setGeminiApiKey(apiKey: string): Promise<AppSettings> {
  const result = await invokeTauri<unknown>("set_gemini_api_key", { apiKey });
  return assertAppSettings(result, "set_gemini_api_key");
}

export async function clearGeminiApiKey(): Promise<AppSettings> {
  const result = await invokeTauri<unknown>("clear_gemini_api_key");
  return assertAppSettings(result, "clear_gemini_api_key");
}

export async function openPathInExplorer(path: string): Promise<void> {
  return invokeTauri<void>("open_path_in_explorer", { path });
}

export async function openExternalUrl(url: string): Promise<void> {
  return invokeTauri<void>("open_external_url", { url });
}

export async function getDailyUsage(): Promise<DailyUsageStats> {
  return invokeTauri<DailyUsageStats>("get_daily_usage");
}

export async function polishSpeechText(request: PolishTextRequest): Promise<PolishTextResult> {
  return invokeTauri<PolishTextResult>("polish_speech_text", { request });
}

export async function generateSpeechTitle(
  text: string,
  language: string
): Promise<string | null> {
  return invokeTauri<string | null>("generate_speech_title", {
    request: { text, language },
  });
}
