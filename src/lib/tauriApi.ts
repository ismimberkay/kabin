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

export async function pickSourceFile(): Promise<string | null> {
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
  const selected = await open({
    multiple: false,
    directory: true,
    title: "Kayıt Klasörü Seç",
  });
  return typeof selected === "string" ? selected : null;
}

export async function readSourceFile(path: string): Promise<SourceDocument> {
  return invoke<SourceDocument>("read_source_file", { path });
}

export async function prepareTts(request: TtsRequest): Promise<TtsResult> {
  return invoke<TtsResult>("prepare_tts", { request });
}

export async function previewVoice(
  engine: "gemini-lite" | "edge",
  voice: string,
  language: "en-tr" | "tr-en"
): Promise<TtsResult> {
  return invoke<TtsResult>("preview_voice", { engine, voice, language });
}

export async function readBinaryFile(path: string): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>("read_binary_file", { path });
  return new Uint8Array(buffer);
}

export async function getCacheStats(): Promise<CacheStats> {
  return invoke<CacheStats>("get_cache_stats");
}

export async function clearTtsCache(): Promise<CacheStats> {
  return invoke<CacheStats>("clear_tts_cache");
}

export async function saveSession(payload: SaveSessionPayload): Promise<SessionMetadata> {
  return invoke<SessionMetadata>("save_session", { payload });
}

export async function updateSessionMix(payload: UpdateMixPayload): Promise<SessionMetadata> {
  return invoke<SessionMetadata>("update_session_mix", { payload });
}

export async function saveSessionMixSettings(payload: {
  sessionId: string;
  originalGain: number;
  translationGain: number;
  syncOffsetMs: number;
  normalize: boolean;
  stereoSplit: boolean;
}): Promise<SessionMetadata> {
  return invoke<SessionMetadata>("save_session_mix_settings", { payload });
}

export async function saveSessionMp3(
  sessionId: string,
  fileName: "clean.mp3" | "mix.mp3",
  mp3Base64: string
): Promise<string> {
  return invoke<string>("save_session_mp3", { sessionId, fileName, mp3Base64 });
}

export async function listSessions(): Promise<SessionMetadata[]> {
  return invoke<SessionMetadata[]>("list_sessions");
}

export async function trashSession(sessionId: string): Promise<SessionMetadata[]> {
  return invoke<SessionMetadata[]>("trash_session", { sessionId });
}

export async function listTtsProviders(): Promise<ProviderInfo[]> {
  return invoke<ProviderInfo[]>("list_tts_providers");
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  return invoke<UpdateCheckResult>("check_for_updates");
}

export async function getSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("get_settings");
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>("save_settings", { settings });
}

export async function openPathInExplorer(path: string): Promise<void> {
  return invoke<void>("open_path_in_explorer", { path });
}

export async function openExternalUrl(url: string): Promise<void> {
  return openUrl(url);
}

export async function getDailyUsage(): Promise<DailyUsageStats> {
  return invoke<DailyUsageStats>("get_daily_usage");
}

export async function polishSpeechText(request: PolishTextRequest): Promise<PolishTextResult> {
  return invoke<PolishTextResult>("polish_speech_text", { request });
}

export async function generateSpeechTitle(
  text: string,
  language: string
): Promise<string | null> {
  return invoke<string | null>("generate_speech_title", {
    request: { text, language },
  });
}
