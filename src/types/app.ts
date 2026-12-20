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

export const SAMPLE_SPEECH_TR: SampleSpeech = {
  title: "İklim ve Adil Dönüşüm Zirvesi (Örnek)",
  language: "tr-en",
  speed: "intermediate",
  tonePresetId: "diplomatic",
  text: [
    "Sayın Başkan, değerli delegeler, bugün iklim direncini güçlendirmek ve adil enerji dönüşümünü hızlandırmak için kritik bir dönemeçte bir araya geldik. Avrupa'dan Akdeniz havzasına kadar pek çok bölgede aşırı sıcak dalgaları, uzun süreli kuraklık ve ani sel felaketleri artık uzak bir öngörü değil; günlük yaşamın doğrudan gerçeği haline geldi.",
    "Temiz suya, güvenli tarımsal üretime ve kesintisiz enerji altyapısına erişim zayıfladığında, iklim krizi aynı zamanda toplumsal eşitsizliği derinleştiren bir kalkınma sorununa dönüşür. Küresel emisyonlarda en düşük paya sahip bölgelerin en ağır bedeli ödemesi kabul edilemez; uluslararası politikalarımız bu sorumluluğu açık ve ölçülebilir hedeflerle karşılamalıdır.",
    "Bu nedenle emisyon azaltım taahhütlerimizi yerel belediyeler, sanayi çalışanları ve genç araştırmacılar için somut destek mekanizmalarıyla birleştirmek zorundayız. Yenilenebilir enerjiye geçiş yalnızca çevresel bir hedef değildir; ekonomik istikrarı koruyan, istihdamı güçlendiren ve gelecek kuşaklara yaşanabilir bir dünya bırakmayı amaçlayan ortak bir uzlaşıdır.",
  ].join("\n\n"),
};

export type DevTestSpeechKey = "short" | "medium" | "long";

export const DEV_TEST_SPEECHES: Readonly<Record<DevTestSpeechKey, SampleSpeech>> = {
  short: {
    title: "Kısa Test — Enerji Brifingi (10 sn)",
    language: "en-tr",
    speed: "intermediate",
    tonePresetId: "executive",
    text: "Good morning, colleagues. Today we adopt three practical measures to modernize regional energy grids and protect households from sudden winter price shocks.",
  },
  medium: SAMPLE_SPEECH,
  long: {
    title: "Uzun Test — Çok Parçalı Zirve Konuşması (~2.5 dk)",
    language: "en-tr",
    speed: "intermediate",
    tonePresetId: "state-address",
    text: [
      "Distinguished delegates, ministers, and partners from across the international community, thank you for convening today to address the future of resilient supply chains, digital infrastructure, and equitable trade.",
      "Over the past five years, global commerce has faced unprecedented disruption. Regional conflicts, extreme weather along critical maritime corridors, and concentrated manufacturing bottlenecks have demonstrated that efficiency without resilience leaves every economy exposed.",
      "In response, governments and industry leaders must build transparent early-warning networks capable of tracking vital inputs before shortages cascade into consumer markets. From medical supplies to clean-energy semiconductors, diversification is not an ideological retreat from trade—it is prudent risk management.",
      "At the same time, rapid advances in artificial intelligence and cross-border data flows require coherent international standards. Citizens expect innovation to expand economic opportunity without eroding privacy, labor protections, or democratic accountability.",
      "Small and medium-sized enterprises deserve particular attention in this transition. Without affordable financing, interoperable customs platforms, and practical technical assistance, smaller exporters risk being left behind by complex compliance regimes.",
      "Let us therefore commit to measurable milestones over the next twenty-four months: modernizing port digitization, expanding joint vocational training, and aligning green industrial standards so that sustainable growth benefits every region fairly.",
    ].join("\n\n"),
  },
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
  hasApiKey: boolean;
  apiKeyHint: string | null;
  apiKeyInKeyring?: boolean;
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
  hideTextDuringPractice: boolean;
  outputDir: string | null;
  onboardingCompleted: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  geminiApiKey: "",
  hasApiKey: false,
  apiKeyHint: null,
  apiKeyInKeyring: false,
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
  hideTextDuringPractice: true,
  outputDir: null,
  onboardingCompleted: false,
};

export interface ProviderInfo {
  id: string;
  displayName: string;
  supportsCustomTone: boolean;
  requiresApiKey: boolean;
  defaultModel: string | null;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  releaseNotes: string | null;
  status: "up_to_date" | "update_available" | "not_published" | "offline";
  message: string;
}

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

export interface DailyUsageStats {
  date: string;
  geminiTtsCalls: number;
  cacheHitsSaved: number;
  geminiTextPolishCalls: number;
  edgeTtsCalls: number;
  rateLimitedToday: boolean;
}

export interface PolishTextRequest {
  text: string;
  language: LanguageDirection;
  tone: string;
}

export interface PolishTextResult {
  text: string;
  mode: "gemini" | "local";
  notice: string | null;
}

export interface RecordingDiagnostics {
  captureEngine: "worklet" | "script-processor";
  sampleRate: number;
  peakLevel: number;
  rmsLevel: number;
  durationSec: number;
  isSilent: boolean;
}

declare global {
  interface ImportMetaEnv {
    readonly DEV: boolean;
    readonly PROD: boolean;
    readonly MODE: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}
