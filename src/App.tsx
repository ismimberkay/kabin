import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  Loader2,
  Play,
  Sparkles,
  Volume2,
} from "lucide-react";
import { listAudioInputDevices, MicMonitor } from "./audio/recorder";
import { decodeAudioBytes } from "./audio/syncPlayer";
import type { MicOptions, VuLevels } from "./audio/types";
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

function formatDurationClock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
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
  if (presetId === "eu-parliament") {
    return "parliament";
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

  const [echoCancellation, setEchoCancellation] = useState(false);
  const [autoGainControl, setAutoGainControl] = useState(false);
  const [noiseSuppression, setNoiseSuppression] = useState(false);

  const [isPreparingTts, setIsPreparingTts] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [preparedAudio, setPreparedAudio] = useState<PreparedAudioState | null>(null);

  const micMonitorRef = useRef<MicMonitor | null>(null);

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
      const monitor = micMonitorRef.current;
      micMonitorRef.current = null;
      if (monitor) {
        void monitor.stop();
      }
      setIsMicMonitoring(false);
      setVu({ rms: 0, peak: 0, clipping: false });
      return;
    }

    let cancelled = false;
    const monitor = new MicMonitor();
    micMonitorRef.current = monitor;

    const startMonitor = async () => {
      setMicError(null);
      try {
        await monitor.start(micOptions, (levels) => {
          if (!cancelled) {
            setVu(levels);
          }
        });
        if (!cancelled) {
          setIsMicMonitoring(true);
          const updatedDevices = await listAudioInputDevices();
          if (!cancelled && updatedDevices.length > 0) {
            setDevices(updatedDevices);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setIsMicMonitoring(false);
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
      void monitor.stop();
      if (micMonitorRef.current === monitor) {
        micMonitorRef.current = null;
      }
    };
  }, [activeView, studioStage, micOptions]);

  useEffect(() => {
    setPreparedAudio(null);
    setPrepareError(null);
  }, [sourceText, language, speed, tonePresetId, customTone, engine]);

  useEffect(() => {
    const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      const hasCommandMod = isApple ? event.metaKey : event.ctrlKey;
      if (hasCommandMod && event.key === ",") {
        event.preventDefault();
        if (!isRecording) {
          setIsShortcutsOpen(false);
          setIsSettingsOpen((prev) => !prev);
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
  }, [isRecording]);

  const handlePrepareSpeech = async () => {
    if (sourceText.trim().length === 0) {
      setPrepareError("Önce seslendirilecek konuşma metnini gir veya bir dosya yükle.");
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
  };

  const handleStartPractice = async () => {
    if (!preparedAudio) {
      return;
    }
    const monitor = micMonitorRef.current;
    micMonitorRef.current = null;
    if (monitor) {
      await monitor.stop();
    }
    setIsMicMonitoring(false);
    setStudioStage("booth");
  };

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
  const canPrepare = sourceText.trim().length > 0 && !isPreparingTts;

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
            setIsSettingsOpen(true);
          }
        }}
        onOpenShortcuts={() => {
          if (!isRecording) {
            setIsShortcutsOpen(true);
          }
        }}
      />

      <main className="studio-scrollbar min-w-0 flex-1 overflow-y-auto px-6 py-6 lg:px-8">
        {activeView === "studio" && studioStage === "setup" && (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
            <header className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <span className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-accent-amber">
                  Aşama 1 · Hazırlık
                </span>
                <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink-primary">
                  Simultane Pratik Stüdyosu
                </h1>
              </div>
              <p className="text-xs text-ink-muted">
                Önce metni seslendir, ardından 3-2-1 geri sayımla kabine gir.
              </p>
            </header>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <div className="flex flex-col xl:col-span-6">
                <SourceInputPanel
                  title={sourceTitle}
                  text={sourceText}
                  speed={speed}
                  onTitleChange={setSourceTitle}
                  onTextChange={setSourceText}
                  disabled={isPreparingTts}
                />
              </div>

              <div className="xl:col-span-6">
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
                  onOpenSettings={() => setIsSettingsOpen(true)}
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

            <section className="studio-card space-y-4 p-5" aria-label="Sesi hazırlama ve pratiği başlatma">
              {prepareError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-4 py-3 text-sm text-ink-primary"
                >
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-studio-crimson"
                    aria-hidden="true"
                  />
                  <span>{prepareError}</span>
                </div>
              )}

              {preparedAudio?.result.fallbackNotice && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-4 py-3 text-xs text-ink-primary"
                >
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-accent-amber"
                    aria-hidden="true"
                  />
                  <span>{preparedAudio.result.fallbackNotice}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handlePrepareSpeech()}
                    disabled={!canPrepare}
                    className="studio-btn inline-flex items-center gap-2 rounded-xl border border-accent-amber-border bg-accent-amber-soft px-5 py-3 text-sm font-semibold text-accent-amber hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isPreparingTts ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                    )}
                    {isPreparingTts
                      ? "Ses Hazırlanıyor..."
                      : preparedAudio
                        ? "Sesi Yeniden Hazırla"
                        : "Sesi Hazırla"}
                  </button>

                  {preparedAudio && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium ${
                          preparedAudio.result.fromCache
                            ? "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald"
                            : "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                        }`}
                      >
                        {preparedAudio.result.fromCache ? (
                          <Database className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {preparedAudio.result.fromCache ? "Önbellekten yüklendi" : "Yeni üretildi"}
                      </span>

                      <span className="inline-flex items-center gap-1.5 rounded-md border border-line-subtle bg-surface-input px-2.5 py-1 font-mono text-ink-secondary">
                        <Volume2 className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                        {preparedAudio.result.engineUsed}
                      </span>

                      <span className="rounded-md border border-line-subtle bg-surface-input px-2.5 py-1 font-mono tabular-nums text-ink-secondary">
                        Süre: {formatDurationClock(preparedAudio.durationSec)}
                      </span>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleStartPractice()}
                  disabled={!preparedAudio || isPreparingTts}
                  className="studio-btn inline-flex items-center gap-2 rounded-xl bg-accent-amber px-6 py-3 text-sm font-semibold text-ink-on-accent hover:bg-accent-amber-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                  Pratiğe Başla
                </button>
              </div>
            </section>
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
        settings={settings}
        cacheStats={cacheStats}
        onClose={() => setIsSettingsOpen(false)}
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
