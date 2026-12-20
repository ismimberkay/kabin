import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive } from "lucide-react";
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
  clearTtsCache,
  generateSpeechTitle,
  getCacheStats,
  getDailyUsage,
  getSettings,
  listSessions,
  polishSpeechText,
  prepareTts,
  readBinaryFile,
  saveSettings,
} from "./lib/tauriApi";
import {
  DEFAULT_APP_SETTINGS,
  DEV_TEST_SPEECHES,
  SAMPLE_SPEECH,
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
  "Anahtarsız temizlik yalnızca temel paragraf ve biçim düzenlemesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarınızı girin.";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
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

function polishSpeechBrowserFallback(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const paragraphs: string[] = [];
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (current.length > 0) {
        paragraphs.push(current.join(" "));
        current = [];
      }
      continue;
    }
    if (/^(-{3,}|_{3,}|={3,}|\*{3,})$/.test(trimmed)) {
      continue;
    }
    if (/^(?:[-–—]?\s*\d{1,4}\s*[-–—]?|(?:page|sayfa)\s+\d+(?:\s*(?:of|\/)\s*\d+)?)$/i.test(trimmed)) {
      continue;
    }
    current.push(trimmed);
  }
  if (current.length > 0) {
    paragraphs.push(current.join(" "));
  }

  return paragraphs
    .map((p) => p.replace(/[ \t]{2,}/g, " ").replace(/\s+([,.;:!?])/g, "$1").trim())
    .filter(Boolean)
    .join("\n\n");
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
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [preparedAudio, setPreparedAudio] = useState<PreparedAudioState | null>(null);
  const [lastTtsDiag, setLastTtsDiag] = useState<TtsDiagnostics | null>(null);
  const [lastRecordingDiagnostics, setLastRecordingDiagnostics] =
    useState<RecordingDiagnostics | null>(null);

  const micMonitorRef = useRef<MicMonitor | null>(null);
  const loopbackRef = useRef<boolean>(false);
  const filePickerTriggerRef = useRef<(() => void) | null>(null);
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
        setSettings(normalizedSettings);
        setSelectedMicId(normalizedSettings.preferredMicId);
        setEchoCancellation(normalizedSettings.echoCancellation);
        setAutoGainControl(normalizedSettings.autoGainControl);
        setNoiseSuppression(normalizedSettings.noiseSuppression);
        setHideTextDuringPractice(normalizedSettings.hideTextDuringPractice);
        if (normalizedSettings.defaultGeminiModel === "gemini-3.8-flash-tts") {
          setEngine("gemini-flash");
        } else if (
          normalizedSettings.onboardingCompleted &&
          normalizedSettings.geminiApiKey.trim().length === 0
        ) {
          setEngine("edge");
        }
        if (
          !normalizedSettings.onboardingCompleted &&
          normalizedSettings.geminiApiKey.trim().length === 0
        ) {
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
        settings.geminiApiKey.trim().length === 0 ||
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
    [refreshDailyUsage, settings.geminiApiKey],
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
    setSourceTitle(SAMPLE_SPEECH.title);
    setSourceText(SAMPLE_SPEECH.text);
    setLanguage(SAMPLE_SPEECH.language);
    setSpeed(SAMPLE_SPEECH.speed);
    setTonePresetId(SAMPLE_SPEECH.tonePresetId);
    setCustomTone("");
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
  }, []);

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
        const changes = computeInlineTextChanges(originalSnapshot, cleaned);
        setPrePolishText(changes.length > 0 ? originalSnapshot : null);
        setSourceText(cleaned);
        setInlineChanges(changes);
        setPolishFeedback({
          mode: "local",
          notice: KEYLESS_POLISH_NOTICE,
          unchanged: changes.length === 0,
        });
        return;
      }

      const result = await polishSpeechText({
        text: originalSnapshot,
        language,
        tone: resolveToneRequestKey(tonePresetId, customTone),
      });

      const changes = computeInlineTextChanges(originalSnapshot, result.text);
      setPrePolishText(changes.length > 0 ? originalSnapshot : null);
      setSourceText(result.text);
      setInlineChanges(changes);
      setPolishFeedback({
        mode: result.mode,
        notice: result.notice,
        unchanged: changes.length === 0,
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

  const handlePrepareSpeech = useCallback(async () => {
    if (sourceText.trim().length === 0) {
      setPrepareError("Önce seslendirilecek konuşma metnini gir veya bir dosya yükle.");
      return;
    }
    if (isPreparingTts || isPolishing) {
      return;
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

      setPreparedAudio({
        result,
        bytes,
        durationSec: decoded.duration,
      });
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
    } catch (err) {
      setPrepareError(err instanceof Error ? err.message : "Konuşma sesi hazırlanamadı.");
      await refreshDailyUsage();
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
    if (!preparedAudio || isPreparingTts) {
      return;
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
  }, [isPreparingTts, preparedAudio]);

  const completeOnboarding = useCallback((openGeminiGuide: boolean) => {
    setIsWelcomeOpen(false);
    if (!openGeminiGuide) {
      setEngine("edge");
    }
    setSettings((prev) => {
      const next: AppSettings = { ...prev, onboardingCompleted: true };
      void saveSettings(next).catch(() => undefined);
      return next;
    });
    if (openGeminiGuide) {
      setExpandSettingsApiGuide(true);
      setIsSettingsOpen(true);
    }
  }, []);

  const handleResetOnboarding = useCallback(() => {
    setIsSettingsOpen(false);
    setIsShortcutsOpen(false);
    setExpandSettingsApiGuide(false);
    setSettings((prev) => {
      const next: AppSettings = { ...prev, onboardingCompleted: false };
      void saveSettings(next).catch(() => undefined);
      return next;
    });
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

  const anyModalOpen = isWelcomeOpen || isSettingsOpen || isShortcutsOpen;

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
          if (preparedAudio && !isPreparingTts) {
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

  const handleSaveSettings = async (next: AppSettings) => {
    const payload: AppSettings = { ...next, onboardingCompleted: true };
    const saved = await saveSettings(payload);
    setSettings(saved);
    if (saved.preferredMicId) {
      setSelectedMicId(saved.preferredMicId);
    }
    if (saved.geminiApiKey.trim().length > 0) {
      if (saved.defaultGeminiModel === "gemini-3.8-flash-tts") {
        setEngine("gemini-flash");
      } else if (engine === "edge") {
        setEngine("gemini-lite");
      } else if (engine === "gemini-flash" && saved.defaultGeminiModel !== "gemini-3.8-flash-tts") {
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
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        void saveSettings(next).catch(() => undefined);
        return next;
      });
    },
    [],
  );

  const handleClearCache = useCallback(async () => {
    const nextStats = await clearTtsCache();
    setCacheStats(nextStats);
    setPreparedAudio(null);
  }, []);

  const handleSelectSession = (session: SessionMetadata) => {
    if (isRecording) {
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

  const handleRetryWithSameText = (session: SessionMetadata) => {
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
  };

  const handleSelectView = (view: AppViewMode) => {
    if (isRecording) {
      return;
    }
    setActiveView(view);
    if (view === "studio") {
      setStudioStage("setup");
    }
  };

  const selectedSession = useMemo(
    () => sessions.find((item) => item.id === selectedSessionId) ?? sessions[0] ?? null,
    [sessions, selectedSessionId],
  );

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

      <main className="studio-scrollbar min-w-0 flex-1 overflow-y-auto px-4 py-4 lg:px-6 lg:py-5">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
          <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-line-subtle pb-3">
            <div className="flex items-baseline gap-2.5">
              <h1 className="text-lg font-semibold tracking-tight text-ink-primary">
                Simultane Pratik Stüdyosu
              </h1>
              <span className="hidden font-mono text-[11px] uppercase tracking-[0.14em] text-accent-amber sm:inline">
                {activeStep === 1
                  ? "Hazırlık Masası"
                  : activeStep === 2
                    ? "Canlı Kabin"
                    : "Miks Konsolu"}
              </span>
            </div>

            <nav aria-label="Çalışma akışı" className="flex items-center gap-1.5 font-mono text-[11px] text-ink-muted">
              <span
                className={`rounded border px-2 py-0.5 ${
                  activeStep === 1
                    ? "border-accent-amber-border bg-accent-amber-soft font-medium text-accent-amber"
                    : "border-line-subtle bg-surface-card text-ink-muted"
                }`}
              >
                1 · Metin & Ses
              </span>
              <span aria-hidden="true">→</span>
              <span
                className={`rounded border px-2 py-0.5 ${
                  activeStep === 2
                    ? "border-accent-amber-border bg-accent-amber-soft font-medium text-accent-amber"
                    : "border-line-subtle bg-surface-card text-ink-muted"
                }`}
              >
                2 · Canlı Kabin
              </span>
              <span aria-hidden="true">→</span>
              <span
                className={`rounded border px-2 py-0.5 ${
                  activeStep === 3
                    ? "border-accent-amber-border bg-accent-amber-soft font-medium text-accent-amber"
                    : "border-line-subtle bg-surface-card text-ink-muted"
                }`}
              >
                3 · Miks
              </span>
            </nav>
          </header>

          {activeView === "studio" && studioStage === "setup" && (
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              <div className="lg:sticky lg:top-0 lg:col-span-6">
                <SourceInputPanel
                  title={sourceTitle}
                  text={sourceText}
                  speed={speed}
                  hasGeminiApiKey={settings.geminiApiKey.trim().length > 0}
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
                  prepareError={prepareError}
                  preparedSummary={preparedSummary}
                  filePickerTriggerRef={filePickerTriggerRef}
                  disabled={isPreparingTts}
                />
              </div>

              <div className="lg:col-span-6">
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
                  hasGeminiApiKey={settings.geminiApiKey.trim().length > 0}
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
                    className="studio-btn mt-1 rounded-xl bg-accent-amber px-5 py-2.5 text-sm font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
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
        onClearCache={handleClearCache}
      />

      <ShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={handleCloseShortcuts}
      />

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
