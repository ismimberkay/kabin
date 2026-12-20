export type LanguageDirection = "en-tr" | "tr-en";

export type SpeedLevel = "beginner" | "intermediate" | "conversational" | "fast";

export type TtsEngine = "gemini-lite" | "gemini-flash" | "edge";

export interface SpeedPreset {
  id: SpeedLevel;
  label: string;
  wpmLabel: string;
  targetWpm: number;
  playbackRate: number;
}

export const SPEED_PRESETS: readonly SpeedPreset[] = [
  { id: "beginner", label: "Başlangıç", wpmLabel: "~100 WPM", targetWpm: 100, playbackRate: 0.88 },
  { id: "intermediate", label: "Orta", wpmLabel: "~120 WPM", targetWpm: 120, playbackRate: 1.0 },
  { id: "conversational", label: "Gündelik", wpmLabel: "~145 WPM", targetWpm: 145, playbackRate: 1.08 },
  { id: "fast", label: "Hızlı Konuşmacı", wpmLabel: "~170 WPM", targetWpm: 170, playbackRate: 1.18 },
] as const;

export interface TonePreset {
  id: string;
  label: string;
  promptHint: string;
}

export const TONE_PRESETS: readonly TonePreset[] = [
  {
    id: "eu-parliament",
    label: "Avrupa Parlamentosu",
    promptHint: "Formal European Parliament delegate delivering a structured policy floor speech",
  },
  {
    id: "president",
    label: "Cumhurbaşkanı",
    promptHint: "Authoritative head of state giving a dignified, measured official address",
  },
  {
    id: "boss",
    label: "Patron",
    promptHint: "Direct, brisk corporate executive speaking decisively in a boardroom briefing",
  },
  {
    id: "villager",
    label: "Köylü",
    promptHint: "Warm, plainspoken rural speaker with natural folksy cadence and everyday phrasing",
  },
  {
    id: "student",
    label: "Üniversite Öğrencisi",
    promptHint: "Natural everyday university student speaking casually in a seminar presentation",
  },
] as const;

export interface SourceDocument {
  title: string;
  text: string;
  paragraphs: string[];
  wordCount: number;
}

export interface TextChunkMeta {
  index: number;
  text: string;
  startChar: number;
  endChar: number;
  weight: number;
}

export interface TtsRequest {
  text: string;
  language: string;
  speed: SpeedLevel;
  tone: string;
  engine: TtsEngine;
  model?: string;
  voice?: string;
}

export interface TtsResult {
  cacheKey: string;
  audioPath: string;
  mimeType: string;
  fromCache: boolean;
  engineUsed: string;
  fallbackNotice: string | null;
  chunks: TextChunkMeta[];
}

export interface CacheStats {
  entryCount: number;
  totalBytes: number;
  cacheDir: string;
}

export interface MixSettings {
  originalGain: number;
  translationGain: number;
  syncOffsetMs: number;
  normalize: boolean;
  stereoSplit: boolean;
}

export interface SaveSessionPayload extends MixSettings {
  sourceTitle: string;
  sourceText: string;
  language: LanguageDirection;
  speed: SpeedLevel;
  tone: string;
  engineUsed: string;
  ttsAudioPath: string;
  cleanWavBase64: string;
  mixWavBase64: string;
  durationSec: number;
}

export interface UpdateMixPayload extends MixSettings {
  sessionId: string;
  mixWavBase64: string;
}

export interface SessionMetadata extends MixSettings {
  id: string;
  folderName: string;
  folderPath: string;
  sourceTitle: string;
  attemptNumber: number;
  createdAt: string;
  language: string;
  speed: string;
  tone: string;
  engineUsed: string;
  sourceText: string;
  originalAudioPath: string;
  cleanAudioPath: string;
  mixAudioPath: string;
  durationSec: number;
}

export interface AppSettings {
  geminiApiKey: string;
  defaultGeminiModel: string;
  defaultGeminiVoice: string;
  defaultEdgeVoiceEn: string;
  defaultEdgeVoiceTr: string;
  preferredMicId: string;
  defaultOriginalGain: number;
  defaultTranslationGain: number;
  echoCancellation: boolean;
  autoGainControl: boolean;
  noiseSuppression: boolean;
  outputDir: string | null;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  geminiApiKey: "",
  defaultGeminiModel: "gemini-3.8-flash-lite-tts",
  defaultGeminiVoice: "Kore",
  defaultEdgeVoiceEn: "en-US-AndrewMultilingualNeural",
  defaultEdgeVoiceTr: "tr-TR-AhmetNeural",
  preferredMicId: "",
  defaultOriginalGain: 0.3,
  defaultTranslationGain: 0.8,
  echoCancellation: false,
  autoGainControl: false,
  noiseSuppression: false,
  outputDir: null,
};

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}
