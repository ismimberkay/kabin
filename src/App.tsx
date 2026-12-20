import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Archive } from "lucide-react";
import { listAudioInputDevices, MicMonitor } from "./audio/recorder";
import { decodeAudioBytes } from "./audio/syncPlayer";
import {
  computeInlineTextChanges,
  reconcileChangesAfterEdit,
  revertInlineTextChange,
} from "./audio/textDiff";
import type { TextDiffChange } from "./audio/textDiff";
import type { AppliedMicConstraints, MicOptions, VuLevels } from "./audio/types";
import { DevToolsPanel } from "./components/DevToolsPanel";
import { MixStudio } from "./components/MixStudio";
import { PracticeBooth } from "./components/PracticeBooth";
import { SessionArchive } from "./components/SessionArchive";
import type { AppViewMode } from "./components/SessionArchive";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { SourceInputPanel } from "./components/SourceInputPanel";
import type { PolishFeedback } from "./components/SourceInputPanel";
import { SpeechControls } from "./components/SpeechControls";
import { WelcomeOnboardingModal } from "./components/WelcomeOnboardingModal";
import {
  clearGeminiApiKey,
  clearTtsCache,
  generateSpeechTitle,
  getCacheStats,
  getDailyUsage,
  getSettings,
  isTauriRuntime,
  listSessions,
  polishSpeechText,
  prepareTts,
  readBinaryFile,
  saveSettings,
  setGeminiApiKey,
  trashSession,
} from "./lib/tauriApi";
import {
  DEFAULT_APP_SETTINGS,
  DEV_TEST_SPEECHES,
  SAMPLE_SPEECH,
  SAMPLE_SPEECH_TR,
  TONE_PRESETS,
} from "./types/app";
import type {
  AppSettings,
  AudioInputDevice,
  CacheStats,
  DailyUsageStats,
  DevTestSpeechKey,
  LanguageDirection,
  RecordingDiagnostics,
  SessionMetadata,
  SpeedLevel,
  TtsEngine,
  TtsResult,
} from "./types/app";

type StudioStage = "setup" | "booth";

type PendingNavigation =
  | { type: "view"; view: AppViewMode }
  | { type: "session"; session: SessionMetadata }
  | { type: "retry"; session: SessionMetadata };

interface PreparedAudioState {
  result: TtsResult;
  bytes: Uint8Array;
  durationSec: number;
}

interface TtsDiagnostics {
  engine: string;
  fromCache: boolean;
  durationSec: number;
}

const KEYLESS_POLISH_NOTICE =
  "Anahtarsız temizlik yalnızca temel paragraf ve biçim düzenlemesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarını gir.";

function hasStoredGeminiKey(appSettings: AppSettings): boolean {
  return Boolean(appSettings.hasApiKey || appSettings.geminiApiKey.trim().length > 0);
}

function createEmptyDailyUsage(): DailyUsageStats {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return {
    date: `${yyyy}-${mm}-${dd}`,
    geminiTtsCalls: 0,
    cacheHitsSaved: 0,
    geminiTextPolishCalls: 0,
    edgeTtsCalls: 0,
    rateLimitedToday: false,
  };
}

const STAGE_CUE_CORE_WORDS = new Set([
  "applause",
  "laughter",
  "laughs",
  "laughing",
  "chuckles",
  "cheers",
  "cheering",
  "inaudible",
  "unintelligible",
  "crosstalk",
  "music",
  "silence",
  "pause",
  "sighs",
  "coughs",
  "alkış",
  "alkışlar",
  "gülüşme",
  "gülüşmeler",
  "kahkaha",
  "kahkahalar",
  "müzik",
  "sessizlik",
  "duraklama",
]);

const STAGE_CUE_MODIFIER_WORDS = new Set([
  "and",
  "ve",
  "prolonged",
  "sustained",
  "light",
  "loud",
  "brief",
  "long",
  "scattered",
  "playing",
  "background",
  "noise",
  "overlapping",
  "speech",
  "clears",
  "throat",
  "uzun",
  "kısa",
  "sesleri",
]);

function isStageCueInner(inner: string): boolean {
  const cleaned = inner
    .trim()
    .replace(/^[.,!;:\s]+|[.,!;:\s]+$/g, "")
    .toLocaleLowerCase("tr");
  if (!cleaned) {
    return false;
  }
  const words = cleaned.split(/\s+/);
  if (words.length === 0 || words.length > 4) {
    return false;
  }
  let hasCore = false;
  for (const word of words) {
    if (STAGE_CUE_CORE_WORDS.has(word)) {
      hasCore = true;
    } else if (!STAGE_CUE_MODIFIER_WORDS.has(word)) {
      return false;
    }
  }
  return (
    hasCore ||
    cleaned === "clears throat" ||
    cleaned === "background noise" ||
    cleaned === "overlapping speech"
  );
}

function cleanFallbackInlineNoise(line: string): string {
  const normalized = line
    .replace(/[\u00A0\u2007\u202F\t]/g, " ")
    .replace(/[\u200B\u200C\u200D\uFEFF\u00AD]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2010\u2011\u2013]/g, "-")
    .replace(/\u2014/g, " — ");

  const withoutUrls = normalized.replace(
    /(^|[\s([<"'])(?:https?:\/\/|www\.)[^\s)\]>'"`]+/gi,
    (match, prefix: string) => {
      const urlPart = match.slice(prefix.length);
      const trailing = urlPart.match(/[.,;:!?]+$/)?.[0] ?? "";
      return `${prefix}${trailing}`;
    },
  );

  const withoutBrackets = withoutUrls
    .replace(/\[([^\[\]]*)\]/g, (full, inner: string) => {
      const trimmed = inner.trim();
      if (
        trimmed.length === 0 ||
        (/^[\d,\-–—\s]+$/.test(trimmed) && /\d/.test(trimmed)) ||
        isStageCueInner(trimmed)
      ) {
        return " ";
      }
      return full;
    })
    .replace(/\(([^()]*)\)/g, (full, inner: string) => {
      const trimmed = inner.trim();
      if (trimmed.length === 0 || isStageCueInner(trimmed)) {
        return " ";
      }
      return full;
    });

  return withoutBrackets
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
}

function isFallbackListItem(line: string): boolean {
  return /^(?:[-*•▪◦–—]\s+|\d{1,3}[.)]\s+)/.test(line);
}

function shouldFallbackDehyphenate(prev: string, next: string): boolean {
  if (!prev.endsWith("-") || prev.length < 2 || next.length === 0) {
    return false;
  }
  const beforeHyphen = prev.charAt(prev.length - 2);
  const firstNext = next.charAt(0);
  return /\p{L}/u.test(beforeHyphen) && /\p{Ll}/u.test(firstNext);
}

function polishSpeechBrowserFallback(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  type FallbackBlock = { kind: "prose"; lines: string[] } | { kind: "list"; items: string[] };
  const blocks: FallbackBlock[] = [];
  let current: FallbackBlock | null = null;

  for (const rawLine of lines) {
    const preTrimmed = rawLine
      .replace(/[\u00A0\u2007\u202F\t]/g, " ")
      .replace(/[\u200B\u200C\u200D\uFEFF\u00AD]/g, "")
      .trim();

    if (preTrimmed.length === 0) {
      if (current) {
        blocks.push(current);
        current = null;
      }
      continue;
    }

    if (
      /^(-{3,}|_{3,}|={3,}|\*{3,}|~{3,}|•{3,}|─{3,}|━{3,}|—{3,}|–{3,})$/.test(preTrimmed) ||
      /^(?:[-–—[\](|/]?\s*\d{1,5}(?:\s*\/\s*\d{1,4})?\s*[-–—[\])|/]?(?:\s*)?|(?:page|sayfa|p\.|pp\.|s\.)\s+\d+(?:\s*(?:of|\/|-)\s*\d+)?)$/i.test(
        preTrimmed,
      )
    ) {
      if (current) {
        blocks.push(current);
        current = null;
      }
      continue;
    }

    const cleaned = cleanFallbackInlineNoise(rawLine);
    if (cleaned.length === 0) {
      continue;
    }

    if (isFallbackListItem(cleaned)) {
      if (current?.kind === "list") {
        current.items.push(cleaned);
      } else {
        if (current) {
          blocks.push(current);
        }
        current = { kind: "list", items: [cleaned] };
      }
      continue;
    }

    if (current?.kind === "list") {
      const lastIdx = current.items.length - 1;
      if (lastIdx >= 0 && shouldFallbackDehyphenate(current.items[lastIdx], cleaned)) {
        current.items[lastIdx] = `${current.items[lastIdx].slice(0, -1)}${cleaned}`;
        continue;
      }
      blocks.push(current);
      current = { kind: "prose", lines: [cleaned] };
    } else if (current?.kind === "prose") {
      current.lines.push(cleaned);
    } else {
      current = { kind: "prose", lines: [cleaned] };
    }
  }

  if (current) {
    blocks.push(current);
  }

  const paragraphs: string[] = [];
  for (const block of blocks) {
    if (block.kind === "list") {
      const tidyItems = block.items
        .map((item) => item.replace(/[ \t]{2,}/g, " ").replace(/\s+([,.;:!?])/g, "$1").trim())
        .filter(Boolean);
      if (tidyItems.length > 0) {
        paragraphs.push(tidyItems.join("\n"));
      }
    } else {
      let merged = "";
      for (const line of block.lines) {
        if (merged.length === 0) {
          merged = line;
        } else if (shouldFallbackDehyphenate(merged, line)) {
          merged = `${merged.slice(0, -1)}${line}`;
        } else {
          merged = `${merged} ${line}`;
        }
      }
      const tidy = merged
        .replace(/[ \t]{2,}/g, " ")
        .replace(/\s+([,.;:!?])/g, "$1")
        .trim();
      if (tidy.length > 0) {
        paragraphs.push(tidy);
      }
    }
  }

  return paragraphs.join("\n\n");
}

function isValidSpeedLevel(value: string): value is SpeedLevel {
  return (
    value === "beginner" ||
    value === "intermediate" ||
    value === "conversational" ||
    value === "fast"
  );
}

function resolveToneRequestKey(presetId: string, customTone: string): string {
  const trimmed = customTone.trim();
  if (trimmed.length > 0) {
    return trimmed;
  }
  return presetId;
}

function resolveToneDisplayLabel(presetId: string, customTone: string): string {
  const trimmed = customTone.trim();
  if (trimmed.length > 0) {
    return trimmed;
  }
  const found = TONE_PRESETS.find((item) => item.id === presetId);
  return found ? found.label : presetId;
}

export function App() {
  const [activeView, setActiveView] = useState<AppViewMode>("studio");
  const [studioStage, setStudioStage] = useState<StudioStage>("setup");

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [cacheStatsLoaded, setCacheStatsLoaded] = useState(false);
  const [dailyUsage, setDailyUsage] = useState<DailyUsageStats | null>(null);
  const [sessions, setSessions] = useState<SessionMetadata[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  const [isWelcomeOpen, setIsWelcomeOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [expandSettingsApiGuide, setExpandSettingsApiGuide] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  const [sourceTitle, setSourceTitle] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [language, setLanguage] = useState<LanguageDirection>("en-tr");
  const [speed, setSpeed] = useState<SpeedLevel>("intermediate");
  const [tonePresetId, setTonePresetId] = useState<string>(TONE_PRESETS[0].id);
  const [customTone, setCustomTone] = useState("");
  const [engine, setEngine] = useState<TtsEngine>("gemini-lite");
  const [hideTextDuringPractice, setHideTextDuringPractice] = useState(true);

  const [isPolishing, setIsPolishing] = useState(false);
  const [prePolishText, setPrePolishText] = useState<string | null>(null);
  const [inlineChanges, setInlineChanges] = useState<TextDiffChange[]>([]);
  const [polishFeedback, setPolishFeedback] = useState<PolishFeedback | null>(null);
  const [polishError, setPolishError] = useState<string | null>(null);

  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [isRefreshingDevices, setIsRefreshingDevices] = useState(false);
  const [micRetryNonce, setMicRetryNonce] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const [vu, setVu] = useState<VuLevels>({ rms: 0, peak: 0, clipping: false });
  const [isMicMonitoring, setIsMicMonitoring] = useState(false);
  const [isLoopbackEnabled, setIsLoopbackEnabled] = useState(false);
  const [appliedConstraints, setAppliedConstraints] = useState<AppliedMicConstraints | null>(null);

  const [echoCancellation, setEchoCancellation] = useState(false);
  const [autoGainControl, setAutoGainControl] = useState(false);
  const [noiseSuppression, setNoiseSuppression] = useState(false);

  const [isPreparingTts, setIsPreparingTts] = useState(false);
  const [isStartingPractice, setIsStartingPractice] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [preparedAudio, setPreparedAudio] = useState<PreparedAudioState | null>(null);
  const [hasUnsavedMix, setHasUnsavedMix] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<PendingNavigation | null>(null);
  const [lastTtsDiag, setLastTtsDiag] = useState<TtsDiagnostics | null>(null);
  const [lastRecordingDiagnostics, setLastRecordingDiagnostics] =
    useState<RecordingDiagnostics | null>(null);

  const micMonitorRef = useRef<MicMonitor | null>(null);
  const loopbackRef = useRef<boolean>(false);
  const filePickerTriggerRef = useRef<(() => void) | null>(null);
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;
  const sourceTextRef = useRef<string>(sourceText);
  sourceTextRef.current = sourceText;
  const sourceTitleRef = useRef<string>(sourceTitle);
  sourceTitleRef.current = sourceTitle;
  const inlineChangesRef = useRef<TextDiffChange[]>(inlineChanges);
  inlineChangesRef.current = inlineChanges;

  const refreshDailyUsage = useCallback(async () => {
    if (!isTauriRuntime()) {
      setDailyUsage((prev) => prev ?? createEmptyDailyUsage());
      return;
    }
    try {
      const stats = await getDailyUsage();
      setDailyUsage(stats);
    } catch {
      setDailyUsage((prev) => prev ?? createEmptyDailyUsage());
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    setIsRefreshingDevices(true);
    try {
      const list = await listAudioInputDevices();
      setDevices(list);
      setSelectedMicId((current) => {
        if (current && list.some((d) => d.deviceId === current)) {
          return current;
        }
        return list[0]?.deviceId ?? "";
      });
    } catch {
      setDevices([]);
    } finally {
      setIsRefreshingDevices(false);
    }
  }, []);

  const reloadSessionsAndCache = useCallback(async () => {
    try {
      const [loadedSessions, loadedCache] = await Promise.all([
        listSessions(),
        getCacheStats(),
      ]);
      setSessions(loadedSessions);
      setCacheStats(loadedCache);
    } catch {
      return;
    } finally {
      setCacheStatsLoaded(true);
    }
  }, []);

  useEffect(() => {
    const boot = async () => {
      try {
        const [loadedSettings, loadedSessions, loadedCache, loadedUsage] = await Promise.all([
          getSettings(),
          listSessions(),
          getCacheStats(),
          getDailyUsage().catch(() => createEmptyDailyUsage()),
        ]);
        const normalizedSettings: AppSettings = {
          ...DEFAULT_APP_SETTINGS,
          ...loadedSettings,
        };
        const hasKey = hasStoredGeminiKey(normalizedSettings);
        settingsRef.current = normalizedSettings;
        setSettings(normalizedSettings);
        setSelectedMicId(normalizedSettings.preferredMicId);
        setEchoCancellation(normalizedSettings.echoCancellation);
        setAutoGainControl(normalizedSettings.autoGainControl);
        setNoiseSuppression(normalizedSettings.noiseSuppression);
        setHideTextDuringPractice(normalizedSettings.hideTextDuringPractice);
        if (normalizedSettings.defaultGeminiModel === "gemini-3.8-flash-tts" && hasKey) {
          setEngine("gemini-flash");
        } else if (normalizedSettings.onboardingCompleted && !hasKey) {
          setEngine("edge");
        }
        if (!normalizedSettings.onboardingCompleted && !hasKey) {
          setIsWelcomeOpen(true);
        }
        setSessions(loadedSessions);
        setCacheStats(loadedCache);
        setDailyUsage(loadedUsage);
        if (loadedSessions.length > 0) {
          setSelectedSessionId(loadedSessions[0].id);
        }
      } catch {
        setSettings(DEFAULT_APP_SETTINGS);
        setDailyUsage(createEmptyDailyUsage());
        setIsWelcomeOpen(true);
      } finally {
        setCacheStatsLoaded(true);
      }
      await refreshDevices();
    };

    void boot();
  }, [refreshDevices]);

  const micOptions = useMemo<MicOptions>(
    () => ({
      deviceId: selectedMicId || undefined,
      echoCancellation,
      autoGainControl,
      noiseSuppression,
    }),
    [selectedMicId, echoCancellation, autoGainControl, noiseSuppression],
  );

  useEffect(() => {
    const shouldMonitor = activeView === "studio" && studioStage === "setup";

    if (!shouldMonitor) {
      loopbackRef.current = false;
      setIsLoopbackEnabled(false);
      const monitor = micMonitorRef.current;
      micMonitorRef.current = null;
      if (monitor) {
        monitor.setMonitorOutput(false);
        void monitor.stop();
      }
      setIsMicMonitoring(false);
      setAppliedConstraints(null);
      setVu({ rms: 0, peak: 0, clipping: false });
      return;
    }

    let cancelled = false;
    const monitor = new MicMonitor();
    micMonitorRef.current = monitor;

    const startMonitor = async () => {
      setMicError(null);
      try {
        const applied = await monitor.start(
          micOptions,
          (levels) => {
            if (!cancelled) {
              setVu(levels);
            }
          },
          loopbackRef.current,
        );
        if (!cancelled) {
          setIsMicMonitoring(true);
          setAppliedConstraints(applied);
          const updatedDevices = await listAudioInputDevices();
          if (!cancelled && updatedDevices.length > 0) {
            setDevices(updatedDevices);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setIsMicMonitoring(false);
          setAppliedConstraints(null);
          loopbackRef.current = false;
          setIsLoopbackEnabled(false);
          setMicError(
            err instanceof Error
              ? err.message
              : "Mikrofona erişilemedi. Sistem izinlerini kontrol et.",
          );
        }
      }
    };

    void startMonitor();

    return () => {
      cancelled = true;
      monitor.setMonitorOutput(false);
      void monitor.stop();
      if (micMonitorRef.current === monitor) {
        micMonitorRef.current = null;
      }
    };
  }, [activeView, studioStage, micOptions, micRetryNonce]);

  const handleToggleLoopback = useCallback((enabled: boolean) => {
    loopbackRef.current = enabled;
    setIsLoopbackEnabled(enabled);
    micMonitorRef.current?.setMonitorOutput(enabled);
  }, []);

  useEffect(() => {
    setPreparedAudio(null);
    setPrepareError(null);
  }, [sourceText, language, speed, tonePresetId, customTone, engine]);

  const triggerAutoTitleIfBlank = useCallback(
    (textForTitle: string, dir: LanguageDirection) => {
      if (
        sourceTitleRef.current.trim().length > 0 ||
        !hasStoredGeminiKey(settingsRef.current) ||
        !isTauriRuntime()
      ) {
        return;
      }

      void generateSpeechTitle(textForTitle, dir)
        .then((generated) => {
          if (
            generated &&
            generated.trim().length > 0 &&
            sourceTitleRef.current.trim().length === 0
          ) {
            setSourceTitle(generated.trim());
          }
          void refreshDailyUsage();
        })
        .catch(() => null);
    },
    [refreshDailyUsage],
  );

  const handleSourceTextChange = useCallback((nextText: string) => {
    const prevText = sourceTextRef.current;
    setSourceText(nextText);
    if (nextText.trim().length === 0) {
      setPrePolishText(null);
      setInlineChanges([]);
      setPolishFeedback(null);
      setPolishError(null);
      return;
    }
    const prevChanges = inlineChangesRef.current;
    if (prevChanges.length > 0) {
      const reconciled = reconcileChangesAfterEdit(prevText, nextText, prevChanges);
      setInlineChanges(reconciled);
    }
  }, []);

  const handleFileTextLoaded = useCallback((loadedText: string, loadedTitle: string) => {
    setSourceText(loadedText);
    if (loadedTitle.length > 0) {
      setSourceTitle(loadedTitle);
    }
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
  }, []);

  const handleLoadSampleSpeech = useCallback(() => {
    const sample = language === "tr-en" ? SAMPLE_SPEECH_TR : SAMPLE_SPEECH;
    setSourceTitle(sample.title);
    setSourceText(sample.text);
    setLanguage(sample.language);
    setSpeed(sample.speed);
    setTonePresetId(sample.tonePresetId);
    setCustomTone("");
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
  }, [language]);

  const handleLoadDevSpeech = useCallback((key: DevTestSpeechKey) => {
    const sample = DEV_TEST_SPEECHES[key];
    setSourceTitle(sample.title);
    setSourceText(sample.text);
    setLanguage(sample.language);
    setSpeed(sample.speed);
    setTonePresetId(sample.tonePresetId);
    setCustomTone("");
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
    if (!isRecording) {
      setActiveView("studio");
      setStudioStage("setup");
    }
  }, [isRecording]);

  const handlePolishSpeech = useCallback(async () => {
    if (sourceText.trim().length === 0 || isPolishing || isPreparingTts) {
      return;
    }

    const originalSnapshot = sourceText;
    setIsPolishing(true);
    setPolishError(null);

    triggerAutoTitleIfBlank(originalSnapshot.trim(), language);

    try {
      if (!isTauriRuntime()) {
        const cleaned = polishSpeechBrowserFallback(originalSnapshot);
        const didChange = cleaned !== originalSnapshot;
        const changes = computeInlineTextChanges(originalSnapshot, cleaned);
        setPrePolishText(didChange ? originalSnapshot : null);
        setSourceText(cleaned);
        setInlineChanges(changes);
        setPolishFeedback({
          mode: "local",
          notice: KEYLESS_POLISH_NOTICE,
          unchanged: !didChange,
        });
        return;
      }

      const result = await polishSpeechText({
        text: originalSnapshot,
        language,
        tone: resolveToneRequestKey(tonePresetId, customTone),
      });

      const didChange = result.text !== originalSnapshot;
      const changes = computeInlineTextChanges(originalSnapshot, result.text);
      setPrePolishText(didChange ? originalSnapshot : null);
      setSourceText(result.text);
      setInlineChanges(changes);
      setPolishFeedback({
        mode: result.mode,
        notice: result.notice,
        unchanged: !didChange,
      });
      await refreshDailyUsage();
    } catch (err) {
      setPolishError(err instanceof Error ? err.message : "Konuşma metni düzenlenemedi.");
    } finally {
      setIsPolishing(false);
    }
  }, [
    customTone,
    isPolishing,
    isPreparingTts,
    language,
    refreshDailyUsage,
    sourceText,
    tonePresetId,
    triggerAutoTitleIfBlank,
  ]);

  const handleUndoPolish = useCallback(() => {
    if (prePolishText === null) {
      return;
    }
    setSourceText(prePolishText);
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
  }, [prePolishText]);

  const handleRevertSingleChange = useCallback((changeId: string) => {
    const reverted = revertInlineTextChange(
      sourceTextRef.current,
      inlineChangesRef.current,
      changeId,
    );
    setSourceText(reverted.text);
    setInlineChanges(reverted.changes);
    if (reverted.changes.length === 0) {
      setPrePolishText(null);
      setPolishFeedback(null);
    }
  }, []);

  const handlePrepareSpeech = useCallback(async (): Promise<PreparedAudioState | null> => {
    if (sourceText.trim().length === 0) {
      setPrepareError("Önce seslendirilecek konuşma metnini gir veya bir dosya yükle.");
      return null;
    }
    if (isPreparingTts || isPolishing) {
      return null;
    }

    setIsPreparingTts(true);
    setPrepareError(null);
    setPreparedAudio(null);

    try {
      const model =
        engine === "gemini-lite"
          ? settings.defaultGeminiModel === "gemini-3.8-flash-tts"
            ? "gemini-3.8-flash-lite-tts"
            : settings.defaultGeminiModel || "gemini-3.8-flash-lite-tts"
          : engine === "gemini-flash"
            ? "gemini-3.8-flash-tts"
            : undefined;

      const voice =
        engine === "edge"
          ? language === "tr-en"
            ? settings.defaultEdgeVoiceTr
            : settings.defaultEdgeVoiceEn
          : settings.defaultGeminiVoice;

      triggerAutoTitleIfBlank(sourceText.trim(), language);

      const result = await prepareTts({
        text: sourceText.trim(),
        language,
        speed,
        tone: resolveToneRequestKey(tonePresetId, customTone),
        engine,
        model,
        voice,
      });

      const bytes = await readBinaryFile(result.audioPath);
      const decoded = await decodeAudioBytes(bytes);

      const nextPrepared: PreparedAudioState = {
        result,
        bytes,
        durationSec: decoded.duration,
      };
      setPreparedAudio(nextPrepared);
      setLastTtsDiag({
        engine: result.engineUsed,
        fromCache: result.fromCache,
        durationSec: decoded.duration,
      });

      const [updatedCache] = await Promise.all([
        getCacheStats().catch(() => null),
        refreshDailyUsage(),
      ]);
      if (updatedCache) {
        setCacheStats(updatedCache);
      }
      return nextPrepared;
    } catch (err) {
      setPrepareError(err instanceof Error ? err.message : "Konuşma sesi hazırlanamadı.");
      await refreshDailyUsage();
      return null;
    } finally {
      setIsPreparingTts(false);
    }
  }, [
    customTone,
    engine,
    isPolishing,
    isPreparingTts,
    language,
    refreshDailyUsage,
    settings.defaultEdgeVoiceEn,
    settings.defaultEdgeVoiceTr,
    settings.defaultGeminiModel,
    settings.defaultGeminiVoice,
    sourceText,
    speed,
    tonePresetId,
    triggerAutoTitleIfBlank,
  ]);

  const handleStartPractice = useCallback(async () => {
    if (sourceText.trim().length === 0 || isPreparingTts || isPolishing) {
      return;
    }

    let readyAudio = preparedAudio;
    if (!readyAudio) {
      setIsStartingPractice(true);
      try {
        readyAudio = await handlePrepareSpeech();
      } finally {
        setIsStartingPractice(false);
      }
      if (!readyAudio) {
        return;
      }
    }

    loopbackRef.current = false;
    setIsLoopbackEnabled(false);
    const monitor = micMonitorRef.current;
    micMonitorRef.current = null;
    if (monitor) {
      monitor.setMonitorOutput(false);
      await monitor.stop();
    }
    setIsMicMonitoring(false);
    setAppliedConstraints(null);
    setStudioStage("booth");
  }, [handlePrepareSpeech, isPolishing, isPreparingTts, preparedAudio, sourceText]);

  const completeOnboarding = useCallback((openGeminiGuide: boolean) => {
    setIsWelcomeOpen(false);
    if (!openGeminiGuide) {
      setEngine("edge");
    }
    const next: AppSettings = { ...settingsRef.current, onboardingCompleted: true };
    settingsRef.current = next;
    setSettings(next);
    void saveSettings({ ...next, geminiApiKey: "" }).catch(() => undefined);
    if (openGeminiGuide) {
      setExpandSettingsApiGuide(true);
      setIsSettingsOpen(true);
    }
  }, []);

  const handleResetOnboarding = useCallback(() => {
    setIsSettingsOpen(false);
    setIsShortcutsOpen(false);
    setExpandSettingsApiGuide(false);
    const next: AppSettings = { ...settingsRef.current, onboardingCompleted: false };
    settingsRef.current = next;
    setSettings(next);
    void saveSettings({ ...next, geminiApiKey: "" }).catch(() => undefined);
    setIsWelcomeOpen(true);
  }, []);

  const handleChooseGeminiSetup = useCallback(() => {
    completeOnboarding(true);
  }, [completeOnboarding]);

  const handleContinueWithEdge = useCallback(() => {
    completeOnboarding(false);
  }, [completeOnboarding]);

  const handleCloseSettings = useCallback(() => {
    setIsSettingsOpen(false);
    setExpandSettingsApiGuide(false);
  }, []);

  const handleCloseShortcuts = useCallback(() => {
    setIsShortcutsOpen(false);
  }, []);

  const handleReloadPage = useCallback(() => {
    window.location.reload();
  }, []);

  const anyModalOpen = isWelcomeOpen || isSettingsOpen || isShortcutsOpen || pendingNavigation !== null;

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPendingNavigation(null);
      }
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [pendingNavigation]);

  useEffect(() => {
    const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      const hasCommandMod = isApple ? event.metaKey : event.ctrlKey;

      if (import.meta.env.DEV && hasCommandMod && event.shiftKey && (event.key === "r" || event.key === "R")) {
        event.preventDefault();
        window.location.reload();
        return;
      }

      if (hasCommandMod && event.key === ",") {
        event.preventDefault();
        if (!isRecording && !isWelcomeOpen) {
          setIsShortcutsOpen(false);
          setExpandSettingsApiGuide(false);
          setIsSettingsOpen((prev) => !prev);
        }
        return;
      }

      const isSetupVisible =
        activeView === "studio" && studioStage === "setup" && !anyModalOpen;

      if (isSetupVisible && hasCommandMod && event.key === "Enter") {
        event.preventDefault();
        if (event.shiftKey) {
          if (sourceText.trim().length > 0 && !isPreparingTts && !isPolishing) {
            void handleStartPractice();
          }
        } else if (sourceText.trim().length > 0 && !isPreparingTts && !isPolishing) {
          void handlePrepareSpeech();
        }
        return;
      }

      if (isSetupVisible && hasCommandMod && !event.shiftKey && (event.key === "o" || event.key === "O")) {
        event.preventDefault();
        if (!isPreparingTts && !isPolishing) {
          filePickerTriggerRef.current?.();
        }
        return;
      }

      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName ?? "";
      const isEditable =
        tagName === "INPUT" ||
        tagName === "TEXTAREA" ||
        tagName === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (isEditable || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (event.key === "?" && !isRecording && !isWelcomeOpen) {
        event.preventDefault();
        setIsSettingsOpen(false);
        setIsShortcutsOpen((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [
    activeView,
    anyModalOpen,
    handlePrepareSpeech,
    handleStartPractice,
    isPolishing,
    isPreparingTts,
    isRecording,
    isWelcomeOpen,
    preparedAudio,
    sourceText,
    studioStage,
  ]);

  const handleSaveApiKey = async (apiKey: string) => {
    const saved = await setGeminiApiKey(apiKey);
    const normalized: AppSettings = { ...DEFAULT_APP_SETTINGS, ...saved };
    settingsRef.current = normalized;
    setSettings(normalized);
    if (hasStoredGeminiKey(normalized)) {
      if (normalized.defaultGeminiModel === "gemini-3.8-flash-tts") {
        setEngine("gemini-flash");
      } else if (engine === "edge") {
        setEngine("gemini-lite");
      }
    }
  };

  const handleClearApiKey = async () => {
    const saved = await clearGeminiApiKey();
    const normalized: AppSettings = { ...DEFAULT_APP_SETTINGS, ...saved };
    settingsRef.current = normalized;
    setSettings(normalized);
    if (!hasStoredGeminiKey(normalized)) {
      setEngine("edge");
    }
  };

  const handleSaveSettings = async (next: AppSettings, pendingApiKey?: string) => {
    if (pendingApiKey && pendingApiKey.trim().length > 0) {
      const withKey = await setGeminiApiKey(pendingApiKey.trim());
      const normalizedKey: AppSettings = { ...DEFAULT_APP_SETTINGS, ...withKey };
      settingsRef.current = normalizedKey;
      setSettings(normalizedKey);
    }
    const payload: AppSettings = { ...next, geminiApiKey: "", onboardingCompleted: true };
    const saved = await saveSettings(payload);
    const normalized: AppSettings = { ...DEFAULT_APP_SETTINGS, ...saved };
    settingsRef.current = normalized;
    setSettings(normalized);
    if (normalized.preferredMicId) {
      setSelectedMicId(normalized.preferredMicId);
    }
    if (hasStoredGeminiKey(normalized)) {
      if (normalized.defaultGeminiModel === "gemini-3.8-flash-tts") {
        setEngine("gemini-flash");
      } else if (engine === "edge") {
        setEngine("gemini-lite");
      } else if (
        engine === "gemini-flash" &&
        normalized.defaultGeminiModel !== "gemini-3.8-flash-tts"
      ) {
        setEngine("gemini-lite");
      }
    }
    await reloadSessionsAndCache();
  };

  const persistAudioPref = useCallback(
    (
      patch: Partial<
        Pick<
          AppSettings,
          | "preferredMicId"
          | "echoCancellation"
          | "autoGainControl"
          | "noiseSuppression"
          | "hideTextDuringPractice"
        >
      >,
    ) => {
      const next: AppSettings = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      setSettings(next);
      void saveSettings({ ...next, geminiApiKey: "" }).catch(() => undefined);
    },
    [],
  );

  const handleClearCache = useCallback(async () => {
    const nextStats = await clearTtsCache();
    setCacheStats(nextStats);
    setPreparedAudio(null);
  }, []);

  const selectedSession = useMemo(
    () => sessions.find((item) => item.id === selectedSessionId) ?? sessions[0] ?? null,
    [sessions, selectedSessionId],
  );

  const applyNavigation = useCallback((nav: PendingNavigation) => {
    setHasUnsavedMix(false);
    setPendingNavigation(null);
    if (nav.type === "view") {
      setActiveView(nav.view);
      if (nav.view === "studio") {
        setStudioStage("setup");
      }
      return;
    }
    if (nav.type === "session") {
      setSelectedSessionId(nav.session.id);
      setActiveView("archive");
      return;
    }
    const session = nav.session;
    setSourceTitle(session.sourceTitle);
    setSourceText(session.sourceText);
    setLanguage(session.language === "tr-en" ? "tr-en" : "en-tr");
    if (isValidSpeedLevel(session.speed)) {
      setSpeed(session.speed);
    }
    setPreparedAudio(null);
    setPrepareError(null);
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
    setStudioStage("setup");
    setActiveView("studio");
  }, []);

  const handleSelectSession = (session: SessionMetadata) => {
    if (isRecording) {
      return;
    }
    if (activeView === "archive" && hasUnsavedMix && selectedSession?.id !== session.id) {
      setPendingNavigation({ type: "session", session });
      return;
    }
    setSelectedSessionId(session.id);
    setActiveView("archive");
  };

  const handleSessionSaved = async (saved: SessionMetadata) => {
    setStudioStage("setup");
    setSelectedSessionId(saved.id);
    setActiveView("archive");
    await reloadSessionsAndCache();
  };

  const handleSessionUpdated = (updated: SessionMetadata) => {
    setSessions((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item)),
    );
  };

  const handleTrashSession = useCallback(
    async (sessionId: string) => {
      if (isRecording) {
        return;
      }
      const prevIndex = sessions.findIndex((item) => item.id === sessionId);
      const remaining = await trashSession(sessionId);
      setSessions(remaining);
      if (selectedSessionId === sessionId || selectedSession?.id === sessionId) {
        setHasUnsavedMix(false);
        setPendingNavigation(null);
        if (remaining.length === 0) {
          setSelectedSessionId(null);
        } else {
          const nextIndex = Math.min(Math.max(0, prevIndex), remaining.length - 1);
          setSelectedSessionId(remaining[nextIndex].id);
        }
      }
    },
    [isRecording, selectedSession?.id, selectedSessionId, sessions],
  );

  const handleRetryWithSameText = (session: SessionMetadata) => {
    if (activeView === "archive" && hasUnsavedMix) {
      setPendingNavigation({ type: "retry", session });
      return;
    }
    applyNavigation({ type: "retry", session });
  };

  const handleSelectView = (view: AppViewMode) => {
    if (isRecording) {
      return;
    }
    if (activeView === "archive" && view !== "archive" && hasUnsavedMix) {
      setPendingNavigation({ type: "view", view });
      return;
    }
    setActiveView(view);
    if (view === "studio") {
      setStudioStage("setup");
    }
  };

  const toneDisplayLabel = resolveToneDisplayLabel(tonePresetId, customTone);
  const preparedSummary = preparedAudio
    ? {
        fromCache: preparedAudio.result.fromCache,
        engineUsed: preparedAudio.result.engineUsed,
        durationSec: preparedAudio.durationSec,
        fallbackNotice: preparedAudio.result.fallbackNotice,
      }
    : null;

  const activeStep: 1 | 2 | 3 =
    activeView === "archive" ? 3 : studioStage === "booth" ? 2 : 1;

  return (
    <div className="flex h-[100dvh] overflow-hidden bg-surface-canvas text-ink-primary">
      <SessionArchive
        activeView={activeView}
        onSelectView={handleSelectView}
        sessions={sessions}
        selectedSessionId={selectedSession?.id ?? null}
        onSelectSession={handleSelectSession}
        onTrashSession={handleTrashSession}
        cacheStats={cacheStats}
        isRecording={isRecording}
        onOpenSettings={() => {
          if (!isRecording) {
            setExpandSettingsApiGuide(false);
            setIsSettingsOpen(true);
          }
        }}
        onOpenShortcuts={() => {
          if (!isRecording) {
            setIsShortcutsOpen(true);
          }
        }}
      />

      <main
        className={`studio-scrollbar min-w-0 flex-1 overflow-y-auto px-4 py-4 lg:px-6 lg:py-5 ${
          import.meta.env.DEV ? "pb-12" : ""
        }`}
      >
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
          <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-line-subtle pb-3">
            <h1 className="text-base font-semibold tracking-tight text-ink-primary">
              {activeView === "archive" ? "Miks ve Kayıt Arşivi" : "Simultane Çeviri Stüdyosu"}
            </h1>

            <nav aria-label="Çalışma akışı" className="flex items-center gap-2 font-mono text-[11px] text-ink-muted">
              <button
                type="button"
                disabled={isRecording}
                aria-current={activeStep === 1 ? "step" : undefined}
                onClick={() => handleSelectView("studio")}
                className={`studio-btn inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 disabled:cursor-not-allowed disabled:opacity-50 ${
                  activeStep === 1
                    ? "font-semibold text-ink-primary"
                    : "text-ink-muted hover:text-ink-primary"
                }`}
              >
                {activeStep === 1 && (
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent-amber" />
                )}
                <span>1 · Metin & Ses</span>
              </button>
              <span aria-hidden="true" className="text-line-strong">
                →
              </span>
              <span
                aria-current={activeStep === 2 ? "step" : undefined}
                className={`inline-flex items-center gap-1.5 px-1 py-0.5 ${
                  activeStep === 2 ? "font-semibold text-accent-amber" : "text-ink-muted"
                }`}
              >
                {activeStep === 2 && (
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent-amber" />
                )}
                <span>2 · Canlı Kabin</span>
              </span>
              <span aria-hidden="true" className="text-line-strong">
                →
              </span>
              <button
                type="button"
                disabled={isRecording}
                aria-current={activeStep === 3 ? "step" : undefined}
                onClick={() => handleSelectView("archive")}
                className={`studio-btn inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 disabled:cursor-not-allowed disabled:opacity-50 ${
                  activeStep === 3
                    ? "font-semibold text-ink-primary"
                    : "text-ink-muted hover:text-ink-primary"
                }`}
              >
                {activeStep === 3 && (
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent-amber" />
                )}
                <span>3 · Miks</span>
              </button>
            </nav>
          </header>

          {activeView === "studio" && studioStage === "setup" && (
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              <div className="lg:sticky lg:top-0 lg:col-span-7">
                <SourceInputPanel
                  title={sourceTitle}
                  text={sourceText}
                  language={language}
                  speed={speed}
                  hasGeminiApiKey={hasStoredGeminiKey(settings)}
                  onTitleChange={setSourceTitle}
                  onTextChange={handleSourceTextChange}
                  onFileTextLoaded={handleFileTextLoaded}
                  onLoadSampleSpeech={handleLoadSampleSpeech}
                  onPolishSpeech={() => void handlePolishSpeech()}
                  isPolishing={isPolishing}
                  canUndoPolish={prePolishText !== null}
                  onUndoPolish={handleUndoPolish}
                  inlineChanges={inlineChanges}
                  onRevertSingleChange={handleRevertSingleChange}
                  polishFeedback={polishFeedback}
                  polishError={polishError}
                  onPrepareSpeech={() => void handlePrepareSpeech()}
                  onStartPractice={() => void handleStartPractice()}
                  onOpenApiTutorial={() => {
                    setExpandSettingsApiGuide(true);
                    setIsSettingsOpen(true);
                  }}
                  isPreparingTts={isPreparingTts}
                  isStartingPractice={isStartingPractice}
                  prepareError={prepareError}
                  preparedSummary={preparedSummary}
                  filePickerTriggerRef={filePickerTriggerRef}
                  disabled={isPreparingTts}
                />
              </div>

              <div className="lg:col-span-5">
                <SpeechControls
                  language={language}
                  onLanguageChange={setLanguage}
                  speed={speed}
                  onSpeedChange={setSpeed}
                  tonePresetId={tonePresetId}
                  customTone={customTone}
                  onSelectTonePreset={(presetId) => {
                    setTonePresetId(presetId);
                    setCustomTone("");
                  }}
                  onCustomToneChange={setCustomTone}
                  engine={engine}
                  onEngineChange={setEngine}
                  hasGeminiApiKey={hasStoredGeminiKey(settings)}
                  dailyUsage={dailyUsage}
                  onOpenApiTutorial={() => {
                    setExpandSettingsApiGuide(true);
                    setIsSettingsOpen(true);
                  }}
                  hideTextDuringPractice={hideTextDuringPractice}
                  onHideTextChange={(val) => {
                    setHideTextDuringPractice(val);
                    persistAudioPref({ hideTextDuringPractice: val });
                  }}
                  devices={devices}
                  selectedMicId={selectedMicId}
                  onSelectMic={(micId) => {
                    setSelectedMicId(micId);
                    persistAudioPref({ preferredMicId: micId });
                  }}
                  onRefreshDevices={() => void refreshDevices()}
                  onRetryMic={() => setMicRetryNonce((prev) => prev + 1)}
                  isRefreshingDevices={isRefreshingDevices}
                  micError={micError}
                  vuRms={vu.rms}
                  vuPeak={vu.peak}
                  vuClipping={vu.clipping}
                  isMicMonitoring={isMicMonitoring}
                  isLoopbackEnabled={isLoopbackEnabled}
                  onToggleLoopback={handleToggleLoopback}
                  appliedConstraints={appliedConstraints}
                  echoCancellation={echoCancellation}
                  autoGainControl={autoGainControl}
                  noiseSuppression={noiseSuppression}
                  onToggleEchoCancellation={(val) => {
                    setEchoCancellation(val);
                    persistAudioPref({ echoCancellation: val });
                  }}
                  onToggleAutoGainControl={(val) => {
                    setAutoGainControl(val);
                    persistAudioPref({ autoGainControl: val });
                  }}
                  onToggleNoiseSuppression={(val) => {
                    setNoiseSuppression(val);
                    persistAudioPref({ noiseSuppression: val });
                  }}
                  disabled={isPreparingTts}
                />
              </div>
            </div>
          )}

          {activeView === "studio" && studioStage === "booth" && preparedAudio && (
            <PracticeBooth
              sourceTitle={sourceTitle}
              sourceText={sourceText}
              language={language}
              speed={speed}
              toneLabel={toneDisplayLabel}
              ttsResult={preparedAudio.result}
              ttsAudioBytes={preparedAudio.bytes}
              micOptions={micOptions}
              initialHideText={hideTextDuringPractice}
              defaultOriginalGain={settings.defaultOriginalGain}
              defaultTranslationGain={settings.defaultTranslationGain}
              isModalOpen={anyModalOpen}
              onBackToSetup={() => setStudioStage("setup")}
              onRecordingStateChange={setIsRecording}
              onSessionSaved={(saved) => void handleSessionSaved(saved)}
              onRecordingDiagnostics={setLastRecordingDiagnostics}
            />
          )}

          {activeView === "archive" && (
            <>
              {selectedSession ? (
                <MixStudio
                  session={selectedSession}
                  defaultOriginalGain={settings.defaultOriginalGain}
                  defaultTranslationGain={settings.defaultTranslationGain}
                  isModalOpen={anyModalOpen}
                  onSessionUpdated={handleSessionUpdated}
                  onRetryWithSameText={handleRetryWithSameText}
                  onUnsavedChange={setHasUnsavedMix}
                />
              ) : (
                <div className="mx-auto flex min-h-[65dvh] max-w-lg flex-col items-center justify-center gap-4 text-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line-default bg-surface-card text-accent-amber">
                    <Archive className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-semibold text-ink-primary">
                      Miks Arşivin Henüz Boş
                    </h2>
                    <p className="text-sm leading-relaxed text-ink-secondary">
                      Stüdyo görünümünde ilk simultane pratiğini tamamladığında temiz kaydın ve simülasyon miksin burada açılacak.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectView("studio")}
                    className="studio-btn mt-1 rounded-[10px] bg-accent-amber px-5 py-2.5 text-sm font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
                  >
                    Stüdyoya Geç
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </main>

      <WelcomeOnboardingModal
        isOpen={isWelcomeOpen}
        onChooseGeminiSetup={handleChooseGeminiSetup}
        onContinueWithEdge={handleContinueWithEdge}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        initialExpandApiGuide={expandSettingsApiGuide}
        settings={settings}
        cacheStats={cacheStats}
        cacheStatsLoaded={cacheStatsLoaded}
        onClose={handleCloseSettings}
        onSave={handleSaveSettings}
        onSaveApiKey={handleSaveApiKey}
        onClearApiKey={handleClearApiKey}
        onClearCache={handleClearCache}
      />

      <ShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={handleCloseShortcuts}
      />

      {pendingNavigation && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "var(--color-surface-overlay)" }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-mix-dialog-title"
          onClick={() => setPendingNavigation(null)}
        >
          <div
            className="w-full max-w-md space-y-4 border border-line-default bg-surface-card p-5"
            style={{ borderRadius: "var(--radius-panel)", boxShadow: "var(--shadow-modal)" }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent-amber-border bg-accent-amber-soft text-accent-amber">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="space-y-1">
                <h2 id="unsaved-mix-dialog-title" className="text-sm font-semibold text-ink-primary">
                  Kaydedilmemiş miks değişiklikleri var
                </h2>
                <p className="text-xs leading-relaxed text-ink-secondary">
                  Miks ayarlarında yaptığın değişiklikleri henüz kaydetmedin. Çıkarsan bu ayarlar kaybolacak.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingNavigation(null)}
                className="studio-btn rounded-[10px] border border-line-default bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-strong"
              >
                Kal ve Düzenle
              </button>
              <button
                type="button"
                onClick={() => applyNavigation(pendingNavigation)}
                className="studio-btn rounded-[10px] border border-studio-crimson-border bg-studio-crimson-fill px-3.5 py-2 text-xs font-semibold text-ink-primary hover:bg-studio-crimson-fill-hover"
              >
                Kaydetmeden Çık
              </button>
            </div>
          </div>
        </div>
      )}

      {import.meta.env.DEV && (
        <DevToolsPanel
          onReload={handleReloadPage}
          onResetOnboarding={handleResetOnboarding}
          onLoadDevSpeech={handleLoadDevSpeech}
          onClearCache={handleClearCache}
          lastTtsEngine={lastTtsDiag?.engine ?? null}
          lastTtsFromCache={lastTtsDiag?.fromCache ?? null}
          lastTtsDurationSec={lastTtsDiag?.durationSec ?? null}
          dailyUsage={dailyUsage}
          lastRecordingDiagnostics={lastRecordingDiagnostics}
        />
      )}
    </div>
  );
}
