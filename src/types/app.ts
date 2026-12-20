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
  description: string;
  promptHint: string;
}

export const TONE_PRESETS: readonly TonePreset[] = [
  {
    id: "diplomatic",
    label: "Diplomatik / Parlamento",
    description: "AB Parlamentosu / BM genel kurul konuşması",
    promptHint: "Measured diplomatic delegate delivering a formal parliamentary floor speech",
  },
  {
    id: "state-address",
    label: "Resmi Devlet Konuşması",
    description: "Zirve / protokol hitabı, dengeli ve otoriter",
    promptHint: "Authoritative head of state delivering a dignified, poised summit address",
  },
  {
    id: "executive",
    label: "Yönetici Brifingi",
    description: "Kurumsal sunum / strateji toplantısı",
    promptHint: "Focused corporate executive delivering a concise strategic boardroom briefing",
  },
  {
    id: "broadcast-anchor",
    label: "Haber Spikeri",
    description: "Net diksiyon, stüdyo haber bülteni",
    promptHint: "Crisp studio news anchor reading a broadcast bulletin with clear articulation",
  },
  {
    id: "academic",
    label: "Akademik Konferans",
    description: "Üniversite dersi / sempozyum sunumu",
    promptHint: "Articulate university professor presenting research at an academic symposium",
  },
  {
    id: "conversational",
    label: "Doğal Söyleşi",
    description: "Podcast / röportaj akışında sıcak, gündelik ton",
    promptHint: "Warm, natural podcast speaker conversing smoothly in an interview setting",
  },
] as const;

export interface SampleSpeech {
  title: string;
  language: LanguageDirection;
  speed: SpeedLevel;
  tonePresetId: string;
  text: string;
}

export const SAMPLE_SPEECH: SampleSpeech = {
  title: "Avrupa Parlamentosu — İklim ve İnsan Hakları (Örnek)",
  language: "en-tr",
  speed: "intermediate",
  tonePresetId: "diplomatic",
  text: [
    "Madam President, honorable members, we gather today at a defining moment for both climate policy and fundamental human rights. Across every region of Europe and the wider world, extreme heat, prolonged drought, and rising seas are no longer distant projections—they are daily realities.",
    "When communities lose access to clean water, stable housing, and reliable food supplies, climate change becomes an immediate human rights crisis. Those who contributed least to global emissions are too often paying the highest price, and our policies must reflect that moral responsibility with clarity.",
    "Therefore, this Parliament must pair ambitious emissions reductions with concrete protections for vulnerable workers and displaced families. Transitioning to clean energy is not merely an environmental target; it is our shared commitment to human dignity, economic fairness, and a secure future for generations to come.",
  ].join("\n\n"),
};

export interface SourceDocument {
  title: string;
  text: string;
  paragraphs: string[];
  wordCount: number;
}

export interface WordTiming {
  startSec: number;
  endSec: number;
  text: string;
}

export interface TextChunkMeta {
  index: number;
  text: string;
  startChar: number;
  endChar: number;
  weight: number;
  startSec?: number;
  durationSec?: number;
  speechStartSec?: number;
  speechEndSec?: number;
  wordTimings?: WordTiming[];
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
  onboardingCompleted: boolean;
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
  onboardingCompleted: false,
};

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}
