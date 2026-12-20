import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import type {
  AppSettings,
  CacheStats,
  DailyUsageStats,
  PolishTextRequest,
  PolishTextResult,
  ProviderInfo,
  SaveSessionPayload,
  SessionMetadata,
  SourceDocument,
  TtsRequest,
  TtsResult,
  UpdateCheckResult,
  UpdateMixPayload,
} from "../types/app";

const DESKTOP_ONLY_ERROR = "Bu özellik yalnızca Kabin masaüstü uygulamasında çalışır.";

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
    throw new Error(DESKTOP_ONLY_ERROR);
  }
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  assertTauriRuntime();
  return invoke<T>(cmd, args);
}

export async function pickSourceFile(): Promise<string | null> {
  assertTauriRuntime();
  const selected = await open({
    multiple: false,
    directory: false,
    title: "Konuşma Metni Seç",
    filters: [
      {
        name: "Belgeler (.txt, .docx, .pdf)",
        extensions: ["txt", "docx", "pdf"],
      },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickDirectory(): Promise<string | null> {
  assertTauriRuntime();
  const selected = await open({
    multiple: false,
    directory: true,
    title: "Kayıt Klasörü Seç",
  });
  return typeof selected === "string" ? selected : null;
}

export async function readSourceFile(path: string): Promise<SourceDocument> {
  return invokeTauri<SourceDocument>("read_source_file", { path });
}

export async function prepareTts(request: TtsRequest): Promise<TtsResult> {
  return invokeTauri<TtsResult>("prepare_tts", { request });
}

export async function previewVoice(
  engine: "gemini-lite" | "edge",
  voice: string,
  language: "en-tr" | "tr-en"
): Promise<TtsResult> {
  return invokeTauri<TtsResult>("preview_voice", { engine, voice, language });
}

export async function readBinaryFile(path: string): Promise<Uint8Array> {
  const buffer = await invokeTauri<ArrayBuffer>("read_binary_file", { path });
  return new Uint8Array(buffer);
}

export async function getCacheStats(): Promise<CacheStats> {
  return invokeTauri<CacheStats>("get_cache_stats");
}

export async function clearTtsCache(): Promise<CacheStats> {
  return invokeTauri<CacheStats>("clear_tts_cache");
}

export async function saveSession(payload: SaveSessionPayload): Promise<SessionMetadata> {
  return invokeTauri<SessionMetadata>("save_session", { payload });
}

export async function updateSessionMix(payload: UpdateMixPayload): Promise<SessionMetadata> {
  return invokeTauri<SessionMetadata>("update_session_mix", { payload });
}

export async function saveSessionMixSettings(payload: {
  sessionId: string;
  originalGain: number;
  translationGain: number;
  syncOffsetMs: number;
  normalize: boolean;
  stereoSplit: boolean;
}): Promise<SessionMetadata> {
  return invokeTauri<SessionMetadata>("save_session_mix_settings", { payload });
}

export async function saveSessionMp3(
  sessionId: string,
  fileName: "clean.mp3" | "mix.mp3",
  mp3Base64: string
): Promise<string> {
  return invokeTauri<string>("save_session_mp3", { sessionId, fileName, mp3Base64 });
}

export async function listSessions(): Promise<SessionMetadata[]> {
  return invokeTauri<SessionMetadata[]>("list_sessions");
}

export async function trashSession(sessionId: string): Promise<SessionMetadata[]> {
  return invokeTauri<SessionMetadata[]>("trash_session", { sessionId });
}

export async function listTtsProviders(): Promise<ProviderInfo[]> {
  return invokeTauri<ProviderInfo[]>("list_tts_providers");
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  return invokeTauri<UpdateCheckResult>("check_for_updates");
}

export async function getSettings(): Promise<AppSettings> {
  return invokeTauri<AppSettings>("get_settings");
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return invokeTauri<AppSettings>("save_settings", { settings });
}

export async function setGeminiApiKey(apiKey: string): Promise<AppSettings> {
  return invokeTauri<AppSettings>("set_gemini_api_key", { apiKey });
}

export async function clearGeminiApiKey(): Promise<AppSettings> {
  return invokeTauri<AppSettings>("clear_gemini_api_key");
}

export async function openPathInExplorer(path: string): Promise<void> {
  return invokeTauri<void>("open_path_in_explorer", { path });
}

export async function openExternalUrl(url: string): Promise<void> {
  assertTauriRuntime();
  return openUrl(url);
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
