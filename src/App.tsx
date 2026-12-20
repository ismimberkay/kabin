import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive } from "lucide-react";
import { listAudioInputDevices, MicMonitor } from "./audio/recorder";
import { decodeAudioBytes } from "./audio/syncPlayer";
import type { AppliedMicConstraints, MicOptions, VuLevels } from "./audio/types";
import { MixStudio } from "./components/MixStudio";
import { PracticeBooth } from "./components/PracticeBooth";
import { SessionArchive } from "./components/SessionArchive";
import type { AppViewMode } from "./components/SessionArchive";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { SourceInputPanel } from "./components/SourceInputPanel";
import { SpeechControls } from "./components/SpeechControls";
import {
  clearTtsCache,
  getCacheStats,
  getSettings,
  listSessions,
  prepareTts,
  readBinaryFile,
  saveSettings,
} from "./lib/tauriApi";
import { DEFAULT_APP_SETTINGS, TONE_PRESETS } from "./types/app";
import type {
  AppSettings,
  AudioInputDevice,
  CacheStats,
  LanguageDirection,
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
  const [sessions, setSessions] = useState<SessionMetadata[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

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

  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [isRefreshingDevices, setIsRefreshingDevices] = useState(false);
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

  const micMonitorRef = useRef<MicMonitor | null>(null);
  const loopbackRef = useRef<boolean>(false);
  const filePickerTriggerRef = useRef<(() => void) | null>(null);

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
    }
  }, []);

  useEffect(() => {
    const boot = async () => {
      try {
        const [loadedSettings, loadedSessions, loadedCache] = await Promise.all([
          getSettings(),
          listSessions(),
          getCacheStats(),
        ]);
        setSettings(loadedSettings);
        setSelectedMicId(loadedSettings.preferredMicId);
        setEchoCancellation(loadedSettings.echoCancellation);
        setAutoGainControl(loadedSettings.autoGainControl);
        setNoiseSuppression(loadedSettings.noiseSuppression);
        if (loadedSettings.defaultGeminiModel === "gemini-3.8-flash-tts") {
          setEngine("gemini-flash");
        }
        setSessions(loadedSessions);
        setCacheStats(loadedCache);
        if (loadedSessions.length > 0) {
          setSelectedSessionId(loadedSessions[0].id);
        }
      } catch {
        setSettings(DEFAULT_APP_SETTINGS);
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
  }, [activeView, studioStage, micOptions]);

  const handleToggleLoopback = useCallback((enabled: boolean) => {
    loopbackRef.current = enabled;
    setIsLoopbackEnabled(enabled);
    micMonitorRef.current?.setMonitorOutput(enabled);
  }, []);

  useEffect(() => {
    setPreparedAudio(null);
    setPrepareError(null);
  }, [sourceText, language, speed, tonePresetId, customTone, engine]);

  const handlePrepareSpeech = useCallback(async () => {
    if (sourceText.trim().length === 0) {
      setPrepareError("Önce seslendirilecek konuşma metnini gir veya bir dosya yükle.");
      return;
    }
    if (isPreparingTts) {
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

      const updatedCache = await getCacheStats().catch(() => null);
      if (updatedCache) {
        setCacheStats(updatedCache);
      }
    } catch (err) {
      setPrepareError(err instanceof Error ? err.message : "Konuşma sesi hazırlanamadı.");
    } finally {
      setIsPreparingTts(false);
    }
  }, [
    customTone,
    engine,
    isPreparingTts,
    language,
    settings.defaultEdgeVoiceEn,
    settings.defaultEdgeVoiceTr,
    settings.defaultGeminiModel,
    settings.defaultGeminiVoice,
    sourceText,
    speed,
    tonePresetId,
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

  useEffect(() => {
    const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      const hasCommandMod = isApple ? event.metaKey : event.ctrlKey;

      if (hasCommandMod && event.key === ",") {
        event.preventDefault();
        if (!isRecording) {
          setIsShortcutsOpen(false);
          setExpandSettingsApiGuide(false);
          setIsSettingsOpen((prev) => !prev);
        }
        return;
      }

      const isSetupVisible =
        activeView === "studio" &&
        studioStage === "setup" &&
        !isSettingsOpen &&
        !isShortcutsOpen;

      if (isSetupVisible && hasCommandMod && event.key === "Enter") {
        event.preventDefault();
        if (event.shiftKey) {
          if (preparedAudio && !isPreparingTts) {
            void handleStartPractice();
          }
        } else if (sourceText.trim().length > 0 && !isPreparingTts) {
          void handlePrepareSpeech();
        }
        return;
      }

      if (isSetupVisible && hasCommandMod && !event.shiftKey && (event.key === "o" || event.key === "O")) {
        event.preventDefault();
        if (!isPreparingTts) {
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

      if (event.key === "?" && !isRecording) {
        event.preventDefault();
        setIsSettingsOpen(false);
        setIsShortcutsOpen((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [
    activeView,
    handlePrepareSpeech,
    handleStartPractice,
    isPreparingTts,
    isRecording,
    isSettingsOpen,
    isShortcutsOpen,
    preparedAudio,
    sourceText,
    studioStage,
  ]);

  const handleSaveSettings = async (next: AppSettings) => {
    const saved = await saveSettings(next);
    setSettings(saved);
    if (saved.preferredMicId) {
      setSelectedMicId(saved.preferredMicId);
    }
    if (saved.defaultGeminiModel === "gemini-3.8-flash-tts") {
      setEngine("gemini-flash");
    } else if (engine === "gemini-flash" && saved.defaultGeminiModel !== "gemini-3.8-flash-tts") {
      setEngine("gemini-lite");
    }
    await reloadSessionsAndCache();
  };

  const persistAudioPref = useCallback(
    (patch: Partial<Pick<AppSettings, "preferredMicId" | "echoCancellation" | "autoGainControl" | "noiseSuppression">>) => {
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        void saveSettings(next).catch(() => undefined);
        return next;
      });
    },
    [],
  );

  const handleClearCache = async () => {
    const nextStats = await clearTtsCache();
    setCacheStats(nextStats);
    setPreparedAudio(null);
  };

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

  return (
    <div className="flex min-h-[100dvh] bg-surface-canvas text-ink-primary">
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

      <main className="studio-scrollbar min-w-0 flex-1 overflow-y-auto px-5 py-5 lg:px-7">
        {activeView === "studio" && studioStage === "setup" && (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle pb-3.5">
              <div className="flex items-baseline gap-3">
                <h1 className="text-xl font-semibold tracking-tight text-ink-primary">
                  Simultane Pratik Stüdyosu
                </h1>
                <span className="hidden font-mono text-[11px] uppercase tracking-[0.14em] text-accent-amber sm:inline">
                  Hazırlık Masası
                </span>
              </div>

              <div className="flex items-center gap-2 font-mono text-[11px] text-ink-muted">
                <span className="rounded border border-accent-amber-border bg-accent-amber-soft px-2 py-0.5 font-medium text-accent-amber">
                  1 · Metin & Ses
                </span>
                <span>→</span>
                <span className="rounded border border-line-subtle bg-surface-card px-2 py-0.5">
                  2 · Canlı Kabin
                </span>
                <span>→</span>
                <span className="rounded border border-line-subtle bg-surface-card px-2 py-0.5">
                  3 · Miks
                </span>
              </div>
            </header>

            <div className="grid grid-cols-1 items-stretch gap-4 xl:grid-cols-12">
              <div className="flex flex-col xl:col-span-6">
                <SourceInputPanel
                  title={sourceTitle}
                  text={sourceText}
                  speed={speed}
                  onTitleChange={setSourceTitle}
                  onTextChange={setSourceText}
                  onPrepareSpeech={() => void handlePrepareSpeech()}
                  onStartPractice={() => void handleStartPractice()}
                  isPreparingTts={isPreparingTts}
                  prepareError={prepareError}
                  preparedSummary={preparedSummary}
                  filePickerTriggerRef={filePickerTriggerRef}
                  disabled={isPreparingTts}
                />
              </div>

              <div className="flex flex-col xl:col-span-6">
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
                  onOpenApiTutorial={() => {
                    setExpandSettingsApiGuide(true);
                    setIsSettingsOpen(true);
                  }}
                  hideTextDuringPractice={hideTextDuringPractice}
                  onHideTextChange={setHideTextDuringPractice}
                  devices={devices}
                  selectedMicId={selectedMicId}
                  onSelectMic={(micId) => {
                    setSelectedMicId(micId);
                    persistAudioPref({ preferredMicId: micId });
                  }}
                  onRefreshDevices={() => void refreshDevices()}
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
            isModalOpen={isSettingsOpen || isShortcutsOpen}
            onBackToSetup={() => setStudioStage("setup")}
            onRecordingStateChange={setIsRecording}
            onSessionSaved={(saved) => void handleSessionSaved(saved)}
          />
        )}

        {activeView === "archive" && (
          <>
            {selectedSession ? (
              <MixStudio
                session={selectedSession}
                isModalOpen={isSettingsOpen || isShortcutsOpen}
                onSessionUpdated={handleSessionUpdated}
                onRetryWithSameText={handleRetryWithSameText}
              />
            ) : (
              <div className="mx-auto flex min-h-[70dvh] max-w-lg flex-col items-center justify-center gap-4 text-center">
                <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line-default bg-surface-card text-accent-amber">
                  <Archive className="h-6 w-6" aria-hidden="true" />
                </span>
                <div className="space-y-1.5">
                  <h1 className="text-lg font-semibold text-ink-primary">
                    Miks Arşivin Henüz Boş
                  </h1>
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
      </main>

      <SettingsModal
        isOpen={isSettingsOpen}
        initialExpandApiGuide={expandSettingsApiGuide}
        settings={settings}
        cacheStats={cacheStats}
        onClose={() => {
          setIsSettingsOpen(false);
          setExpandSettingsApiGuide(false);
        }}
        onSave={handleSaveSettings}
        onClearCache={handleClearCache}
      />

      <ShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={() => setIsShortcutsOpen(false)}
      />
    </div>
  );
}
