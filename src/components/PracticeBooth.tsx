import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Radio,
  RotateCcw,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { mixTracksOffline } from "../audio/mixer";
import { PcmRecorder } from "../audio/recorder";
import { audioBufferToMono, BoothPlayback } from "../audio/syncPlayer";
import {
  computeActiveParagraphIndex,
  generateFallbackTitle,
  splitParagraphs,
} from "../audio/textProgress";
import type { MicOptions, VuLevels } from "../audio/types";
import { encodeMonoWav, uint8ToBase64 } from "../audio/wavEncoder";
import { saveSession } from "../lib/tauriApi";
import { SPEED_PRESETS } from "../types/app";
import type {
  LanguageDirection,
  RecordingDiagnostics,
  SessionMetadata,
  SpeedLevel,
  TtsResult,
} from "../types/app";
import { HiddenTextPanel } from "./HiddenTextPanel";
import { VuMeter } from "./VuMeter";

export interface PracticeBoothProps {
  sourceTitle: string;
  sourceText: string;
  language: LanguageDirection;
  speed: SpeedLevel;
  toneLabel: string;
  ttsResult: TtsResult;
  ttsAudioBytes: Uint8Array;
  micOptions: MicOptions;
  initialHideText: boolean;
  defaultOriginalGain: number;
  defaultTranslationGain: number;
  isModalOpen: boolean;
  onBackToSetup: () => void;
  onRecordingStateChange: (isRecording: boolean) => void;
  onSessionSaved: (session: SessionMetadata) => void;
  onRecordingDiagnostics?: (diagnostics: RecordingDiagnostics) => void;
}

type BoothPhase = "decoding" | "countdown" | "recording" | "saving" | "error";
type ErrorOrigin = "startup" | "saving";

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatEngineLabel(engineId: string): string {
  const normalized = engineId.trim().toLowerCase();
  if (normalized === "gemini-lite" || normalized.includes("flash-lite")) {
    return "Gemini Flash-Lite";
  }
  if (normalized === "gemini-flash" || normalized.includes("gemini")) {
    return "Gemini Flash";
  }
  if (normalized === "edge" || normalized.includes("edge")) {
    return "Edge Seslendirme";
  }
  return engineId;
}

export function PracticeBooth({
  sourceTitle,
  sourceText,
  language,
  speed,
  toneLabel,
  ttsResult,
  ttsAudioBytes,
  micOptions,
  initialHideText,
  defaultOriginalGain,
  defaultTranslationGain,
  isModalOpen,
  onBackToSetup,
  onRecordingStateChange,
  onSessionSaved,
  onRecordingDiagnostics,
}: PracticeBoothProps) {
  const [phase, setPhase] = useState<BoothPhase>("decoding");
  const [errorOrigin, setErrorOrigin] = useState<ErrorOrigin>("startup");
  const [countdown, setCountdown] = useState<number>(3);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [speechCurrentSec, setSpeechCurrentSec] = useState<number>(0);
  const [speechDurationSec, setSpeechDurationSec] = useState<number>(0);
  const [speechEnded, setSpeechEnded] = useState<boolean>(false);
  const [isTextVisible, setIsTextVisible] = useState<boolean>(!initialHideText);
  const [confirmAction, setConfirmAction] = useState<"restart" | "exit" | null>(null);
  const [speakerVolume, setSpeakerVolume] = useState<number>(1);
  const [retryNonce, setRetryNonce] = useState<number>(0);
  const [vu, setVu] = useState<VuLevels>({ rms: 0, peak: 0, clipping: false });

  const playbackRef = useRef<BoothPlayback | null>(null);
  const recorderRef = useRef<PcmRecorder | null>(null);
  const startingRef = useRef<boolean>(false);
  const isStoppingRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const speakerVolumeRef = useRef<number>(speakerVolume);
  speakerVolumeRef.current = speakerVolume;

  const paragraphs = useMemo(() => splitParagraphs(sourceText), [sourceText]);
  const speedPreset = useMemo(
    () => SPEED_PRESETS.find((item) => item.id === speed) ?? SPEED_PRESETS[1],
    [speed],
  );

  const progressRatio =
    speechDurationSec > 0 ? Math.max(0, Math.min(1, speechCurrentSec / speechDurationSec)) : 0;
  const activeParagraphIndex = useMemo(
    () =>
      computeActiveParagraphIndex(paragraphs, progressRatio, {
        currentSec: speechCurrentSec,
        durationSec: speechDurationSec,
        chunks: ttsResult.chunks,
      }),
    [paragraphs, progressRatio, speechCurrentSec, speechDurationSec, ttsResult.chunks],
  );

  const cleanupAudio = useCallback(async () => {
    const playback = playbackRef.current;
    playbackRef.current = null;
    if (playback) {
      await playback.dispose().catch(() => undefined);
    }

    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.isRecording()) {
      await recorder.stop().catch(() => undefined);
    }
    onRecordingStateChange(false);
  }, [onRecordingStateChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void cleanupAudio();
    };
  }, [cleanupAudio]);

  useEffect(() => {
    let cancelled = false;
    const playback = new BoothPlayback();
    playback.setVolume(speakerVolumeRef.current);
    playbackRef.current = playback;

    const prepareAndCountdown = async () => {
      try {
        setPhase("decoding");
        const buffer = await playback.load(ttsAudioBytes);
        if (cancelled) {
          await playback.dispose();
          return;
        }
        setSpeechDurationSec(buffer.duration);
        setPhase("countdown");
        setCountdown(3);
      } catch (err) {
        if (!cancelled) {
          setErrorOrigin("startup");
          setErrorMessage(
            err instanceof Error ? err.message : "Ses dosyası çözümlenemedi.",
          );
          setPhase("error");
        }
      }
    };

    void prepareAndCountdown();

    return () => {
      cancelled = true;
    };
  }, [ttsAudioBytes, retryNonce]);

  const startCaptureAndPlayback = useCallback(async () => {
    const playback = playbackRef.current;
    if (!playback || startingRef.current) {
      return;
    }

    startingRef.current = true;

    try {
      const recorder = new PcmRecorder();
      recorderRef.current = recorder;

      await recorder.start(micOptions, (levels) => {
        if (mountedRef.current) {
          setVu(levels);
        }
      });

      if (!mountedRef.current) {
        await recorder.stop().catch(() => undefined);
        return;
      }

      await playback.prepareContext();

      if (!mountedRef.current) {
        await recorder.stop().catch(() => undefined);
        return;
      }

      setPhase("recording");
      onRecordingStateChange(true);

      await playback.play(1.0, {
        onStarted: () => {
          recorder.markSyncStart();
        },
        onProgress: (currentSec, durationSec) => {
          if (mountedRef.current) {
            setSpeechCurrentSec(currentSec);
            setSpeechDurationSec(durationSec);
          }
        },
        onEnded: () => {
          if (mountedRef.current) {
            setSpeechEnded(true);
          }
        },
      });
    } catch (err) {
      startingRef.current = false;
      const activeRecorder = recorderRef.current;
      recorderRef.current = null;
      if (activeRecorder) {
        await activeRecorder.stop().catch(() => undefined);
      }
      onRecordingStateChange(false);
      if (mountedRef.current) {
        setErrorOrigin("startup");
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Mikrofon kaydı başlatılamadı. Mikrofon iznini kontrol et.",
        );
        setPhase("error");
      }
    }
  }, [micOptions, onRecordingStateChange]);

  useEffect(() => {
    if (phase !== "countdown") {
      return;
    }

    if (countdown <= 0) {
      void startCaptureAndPlayback();
      return;
    }

    const timer = window.setTimeout(() => {
      setCountdown((prev) => prev - 1);
    }, 900);

    return () => window.clearTimeout(timer);
  }, [phase, countdown, startCaptureAndPlayback]);

  useEffect(() => {
    if (phase !== "recording") {
      return;
    }

    const interval = window.setInterval(() => {
      const recorder = recorderRef.current;
      if (recorder) {
        setElapsedSec(recorder.getElapsedSec());
      }
    }, 100);

    return () => window.clearInterval(interval);
  }, [phase]);

  const handleStopAndSave = useCallback(async () => {
    if (phase !== "recording" || isStoppingRef.current) {
      return;
    }

    isStoppingRef.current = true;
    setPhase("saving");

    try {
      const playback = playbackRef.current;
      const recorder = recorderRef.current;

      playback?.stop();
      const recorded = recorder ? await recorder.stop() : null;
      onRecordingStateChange(false);

      if (recorded) {
        onRecordingDiagnostics?.({
          captureEngine: recorded.captureEngine,
          sampleRate: recorded.sampleRate,
          peakLevel: recorded.peakLevel,
          rmsLevel: recorded.rmsLevel,
          durationSec: recorded.durationSec,
          isSilent: recorded.isSilent,
        });
      }

      if (!recorded || recorded.samples.length === 0) {
        throw new Error("Kayıt verisi alınamadı. Mikrofon bağlantısını kontrol et.");
      }

      if (recorded.isSilent) {
        throw new Error(
          "Mikrofondan ses sinyali alınamadı (kayıt tamamen sessiz). Seçili mikrofonu ve ses seviyesini kontrol et.",
        );
      }

      const cleanWavBytes = encodeMonoWav(recorded.samples, recorded.sampleRate);
      const cleanWavBase64 = uint8ToBase64(cleanWavBytes);

      const originalBuffer = playback?.getBuffer() ?? null;
      const originalMono = originalBuffer ? audioBufferToMono(originalBuffer) : new Float32Array(0);
      const originalSampleRate = originalBuffer ? originalBuffer.sampleRate : recorded.sampleRate;

      const mixResult = mixTracksOffline(
        originalMono,
        originalSampleRate,
        recorded.samples,
        recorded.sampleRate,
        {
          originalGain: defaultOriginalGain,
          translationGain: defaultTranslationGain,
          syncOffsetMs: 0,
          normalize: true,
          stereoSplit: false,
        },
      );

      const resolvedTitle =
        sourceTitle.trim().length > 0 ? sourceTitle.trim() : generateFallbackTitle(sourceText);

      const saved = await saveSession({
        sourceTitle: resolvedTitle,
        sourceText,
        language,
        speed,
        tone: toneLabel,
        engineUsed: ttsResult.engineUsed,
        ttsAudioPath: ttsResult.audioPath,
        cleanWavBase64,
        mixWavBase64: mixResult.wavBase64,
        originalGain: defaultOriginalGain,
        translationGain: defaultTranslationGain,
        syncOffsetMs: 0,
        normalize: true,
        stereoSplit: false,
        durationSec: Math.max(recorded.durationSec, mixResult.durationSec),
      });

      await playback?.dispose().catch(() => undefined);
      playbackRef.current = null;
      recorderRef.current = null;

      if (mountedRef.current) {
        onSessionSaved(saved);
      }
    } catch (err) {
      isStoppingRef.current = false;
      onRecordingStateChange(false);
      if (mountedRef.current) {
        setErrorOrigin("saving");
        setErrorMessage(err instanceof Error ? err.message : "Oturum kaydedilemedi.");
        setPhase("error");
      }
    }
  }, [
    defaultOriginalGain,
    defaultTranslationGain,
    language,
    onRecordingDiagnostics,
    onRecordingStateChange,
    onSessionSaved,
    phase,
    sourceText,
    sourceTitle,
    speed,
    toneLabel,
    ttsResult.audioPath,
    ttsResult.engineUsed,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isModalOpen) {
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

      if ((event.key === "t" || event.key === "T") && phase === "recording") {
        event.preventDefault();
        setIsTextVisible((prev) => !prev);
      } else if (event.code === "Space" && phase === "recording" && speechEnded && tagName !== "BUTTON") {
        event.preventDefault();
        void handleStopAndSave();
      } else if (event.key === "Escape" && phase === "recording" && confirmAction !== null) {
        event.preventDefault();
        setConfirmAction(null);
      } else if (event.key === "Escape" && (phase === "countdown" || phase === "error")) {
        event.preventDefault();
        void cleanupAudio().then(() => onBackToSetup());
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [cleanupAudio, confirmAction, handleStopAndSave, isModalOpen, onBackToSetup, phase, speechEnded]);

  const handleSpeakerVolumeChange = (nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, nextVolume));
    setSpeakerVolume(clamped);
    speakerVolumeRef.current = clamped;
    playbackRef.current?.setVolume(clamped);
  };

  const handleCancelBooth = async () => {
    setConfirmAction(null);
    await cleanupAudio();
    onBackToSetup();
  };

  const handleRestartBooth = async () => {
    const playback = playbackRef.current;
    const recorder = recorderRef.current;
    recorderRef.current = null;

    startingRef.current = false;
    isStoppingRef.current = false;
    setConfirmAction(null);

    playback?.stop();
    if (recorder && recorder.isRecording()) {
      await recorder.stop().catch(() => undefined);
    }
    onRecordingStateChange(false);

    if (!mountedRef.current) {
      return;
    }

    setErrorMessage(null);
    setElapsedSec(0);
    setSpeechCurrentSec(0);
    setSpeechEnded(false);
    setVu({ rms: 0, peak: 0, clipping: false });

    if (playback && playback.getBuffer()) {
      playback.setVolume(speakerVolumeRef.current);
      setCountdown(3);
      setPhase("countdown");
      return;
    }

    await cleanupAudio();
    if (!mountedRef.current) {
      return;
    }
    setCountdown(3);
    setPhase("decoding");
    setRetryNonce((prev) => prev + 1);
  };

  const handleRetryBooth = async () => {
    startingRef.current = false;
    isStoppingRef.current = false;
    await cleanupAudio();
    if (!mountedRef.current) {
      return;
    }
    setErrorMessage(null);
    setElapsedSec(0);
    setSpeechCurrentSec(0);
    setSpeechEnded(false);
    setConfirmAction(null);
    setVu({ rms: 0, peak: 0, clipping: false });
    setCountdown(3);
    setPhase("decoding");
    setRetryNonce((prev) => prev + 1);
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {phase !== "recording" && phase !== "saving" && (
            <button
              type="button"
              onClick={handleCancelBooth}
              className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-default bg-surface-card px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Hazırlığa Dön
            </button>
          )}
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-ink-primary">
              {sourceTitle.trim() || "Simultane Kabin Oturumu"}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-xs text-ink-muted">
              <span>{language === "tr-en" ? "TR → EN" : "EN → TR"}</span>
              <span>·</span>
              <span className="tabular-nums">
                {speedPreset.label} ({speedPreset.wpmLabel})
              </span>
              <span>·</span>
              <span>{formatEngineLabel(ttsResult.engineUsed)}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {(phase === "recording" || phase === "countdown") && (
            <div className="inline-flex items-center gap-2 rounded-[10px] border border-line-default bg-surface-card px-3 py-1.5">
              {speakerVolume === 0 ? (
                <VolumeX className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
              )}
              <label
                htmlFor="booth-speaker-volume"
                className="whitespace-nowrap text-[11px] font-medium text-ink-secondary"
              >
                Konuşmacı Sesi
              </label>
              <input
                id="booth-speaker-volume"
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round(speakerVolume * 100)}
                onChange={(event) => handleSpeakerVolumeChange(Number(event.target.value) / 100)}
                aria-valuetext={`Yüzde ${Math.round(speakerVolume * 100)}`}
                style={
                  {
                    "--range-progress": `${Math.round(speakerVolume * 100)}%`,
                  } as CSSProperties
                }
                className="studio-range studio-range-amber w-24 sm:w-28"
              />
              <span className="w-9 text-right font-mono text-[11px] font-semibold tabular-nums text-accent-amber">
                %{Math.round(speakerVolume * 100)}
              </span>
            </div>
          )}
          {phase === "recording" && (
            <span className="inline-flex items-center gap-2 rounded-[10px] border border-studio-crimson-border bg-studio-crimson-soft px-3 py-1.5 font-mono text-xs font-semibold text-ink-primary">
              <span className="rec-dot-pulse h-2 w-2 rounded-full bg-studio-crimson" />
              KAYIT · CANLI KABİN
            </span>
          )}
          {phase === "countdown" && (
            <span className="inline-flex items-center gap-2 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-1.5 font-mono text-xs font-semibold text-accent-amber">
              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
              BAŞLIYOR
            </span>
          )}
        </div>
      </div>

      {phase === "decoding" && (
        <section className="studio-card flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-accent-amber" aria-hidden="true" />
          <p className="text-sm font-medium text-ink-primary">Konuşma sesi kabine yükleniyor…</p>
        </section>
      )}

      {phase === "countdown" && (
        <section
          aria-live="assertive"
          className="studio-card flex flex-col items-center justify-center gap-4 px-6 py-16 text-center"
        >
          <span className="font-mono text-xs uppercase tracking-[0.2em] text-ink-muted">
            Kabin Hazır — Kulaklığını Tak
          </span>
          <div className="flex h-28 w-28 items-center justify-center rounded-full border-2 border-accent-amber-border bg-accent-amber-soft font-mono text-6xl font-bold tabular-nums text-accent-amber">
            {Math.max(1, countdown)}
          </div>
          <p className="text-sm text-ink-secondary">
            Mikrofon ve konuşma sesi eşzamanlı olarak başlayacak.
          </p>
          <button
            type="button"
            onClick={handleCancelBooth}
            className="studio-btn mt-2 inline-flex items-center gap-2 rounded-lg border border-line-default bg-surface-raised px-4 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary"
          >
            İptal Et
            <kbd className="studio-kbd">Esc</kbd>
          </button>
        </section>
      )}

      {phase === "error" && (
        <section
          role="alert"
          className="studio-card space-y-4 border-studio-crimson-border p-6"
        >
          <p className="text-sm font-semibold text-studio-crimson">
            {errorOrigin === "saving" ? "Kayıt kaydedilemedi" : "Kabin oturumu başlatılamadı"}
          </p>
          <p className="text-sm text-ink-secondary">{errorMessage}</p>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleRetryBooth()}
              className="studio-btn inline-flex items-center gap-2 rounded-[10px] bg-accent-amber px-4 py-2 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Tekrar Dene
            </button>
            <button
              type="button"
              onClick={handleCancelBooth}
              className="studio-btn inline-flex items-center gap-2 rounded-[10px] border border-line-default bg-surface-raised px-4 py-2 text-xs font-medium text-ink-primary hover:border-line-strong"
            >
              Hazırlığa Dön
              <kbd className="studio-kbd">Esc</kbd>
            </button>
          </div>
        </section>
      )}

      {phase === "saving" && (
        <section className="studio-card flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-studio-emerald" aria-hidden="true" />
          <p className="text-base font-semibold text-ink-primary">
            Çeviri kaydı ve varsayılan miks hazırlanıyor…
          </p>
          <p className="text-xs text-ink-muted">
            Temiz ses kaydın ve simülasyon miksin oturum klasörüne yazılıyor.
          </p>
        </section>
      )}

      {phase === "recording" && (
        <>
          {speechEnded && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-start gap-3 rounded-xl border border-studio-emerald-border bg-studio-emerald-soft px-5 py-3.5"
            >
              <CheckCircle2
                className="mt-0.5 h-5 w-5 shrink-0 text-studio-emerald"
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-semibold text-ink-primary">
                  Konuşma bitti — çevirini tamamlayınca aşağıdan kaydı durdurup kaydet
                </p>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  Mikrofon kaydı décalage süren için açık kalmaya devam ediyor.
                </p>
              </div>
            </div>
          )}

          <section className="studio-card space-y-5 p-6">
            <div className="flex flex-wrap items-center justify-between gap-6">
              <div className="flex items-center gap-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-studio-crimson-border bg-studio-crimson-soft">
                  <span className="rec-dot-pulse h-3.5 w-3.5 rounded-full bg-studio-crimson" />
                </div>
                <div>
                  <span className="block text-xs font-medium uppercase tracking-wider text-ink-muted">
                    Kayıt Süresi
                  </span>
                  <span className="font-mono text-3xl font-semibold tabular-nums text-ink-primary">
                    {formatClock(elapsedSec)}
                  </span>
                </div>
              </div>

              <div className="flex flex-col items-end gap-2">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {confirmAction === "restart" ? (
                    <div
                      role="group"
                      aria-label="Baştan alma onayı"
                      className="inline-flex flex-wrap items-center gap-2 rounded-[10px] border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-ink-primary">Kaydetmeden baştan al?</span>
                      <button
                        type="button"
                        onClick={() => void handleRestartBooth()}
                        className="studio-btn rounded-lg bg-accent-amber px-2.5 py-1 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
                      >
                        Evet, Baştan Al
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="studio-btn rounded-lg border border-line-default bg-surface-card px-2.5 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                      >
                        Vazgeç
                      </button>
                    </div>
                  ) : confirmAction === "exit" ? (
                    <div
                      role="group"
                      aria-label="Hazırlığa dönme onayı"
                      className="inline-flex flex-wrap items-center gap-2 rounded-[10px] border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-ink-primary">Kaydetmeden çık?</span>
                      <button
                        type="button"
                        onClick={() => void handleCancelBooth()}
                        className="studio-btn rounded-lg border border-studio-crimson-border bg-studio-crimson-fill px-2.5 py-1 text-xs font-semibold text-ink-primary hover:bg-studio-crimson-fill-hover"
                      >
                        Evet, Çık
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="studio-btn rounded-lg border border-line-default bg-surface-card px-2.5 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                      >
                        Vazgeç
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setConfirmAction("exit")}
                        className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-default bg-surface-raised px-3 py-2.5 text-xs font-medium text-ink-secondary hover:border-line-strong hover:text-ink-primary"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        Hazırlığa Dön
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction("restart")}
                        className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-default bg-surface-raised px-3 py-2.5 text-xs font-medium text-ink-secondary hover:border-line-strong hover:text-ink-primary"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        Baştan Al
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleStopAndSave()}
                    title={!speechEnded ? "Space kısayolu konuşma bitince etkinleşir" : undefined}
                    className={`studio-btn inline-flex items-center gap-2.5 rounded-[10px] px-5 py-3 text-sm font-semibold ${
                      speechEnded
                        ? "bg-accent-amber text-ink-on-accent hover:bg-accent-amber-hover"
                        : "bg-studio-crimson-fill text-ink-primary hover:bg-studio-crimson-fill-hover"
                    }`}
                  >
                    <Square className="h-4 w-4 fill-current" aria-hidden="true" />
                    Kaydı Durdur ve Kaydet
                    {speechEnded && <kbd className="studio-kbd-on-accent">Space</kbd>}
                  </button>
                </div>

                {!speechEnded && (
                  <span className="text-[11px] text-ink-muted">
                    <kbd className="studio-kbd mr-1">Space</kbd> kısayolu konuşma bitince etkinleşir
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-2 border-t border-line-subtle pt-4">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-ink-secondary">
                  <Volume2 className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                  Orijinal Konuşma İlerlemesi
                </span>
                <span className="font-mono tabular-nums text-ink-secondary">
                  {speechEnded
                    ? `Tamamlandı (${formatClock(speechDurationSec)})`
                    : `${formatClock(speechCurrentSec)} / ${formatClock(speechDurationSec)}`}
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-surface-input">
                <div
                  className="booth-progress-fill h-full rounded-full"
                  style={{
                    width: `${Math.round((speechEnded ? 1 : progressRatio) * 100)}%`,
                    backgroundColor: speechEnded
                      ? "var(--color-studio-emerald)"
                      : "var(--color-accent-amber)",
                  }}
                />
              </div>
            </div>

            <div className="border-t border-line-subtle pt-4">
              <VuMeter
                rms={vu.rms}
                peak={vu.peak}
                clipping={vu.clipping}
                label="Kabin Mikrofon Girişi"
                isActive
              />
            </div>
          </section>

          <HiddenTextPanel
            paragraphs={paragraphs}
            activeParagraphIndex={activeParagraphIndex}
            isVisible={isTextVisible}
            isPlaying={!speechEnded}
            onToggle={() => setIsTextVisible((prev) => !prev)}
            currentSec={speechCurrentSec}
            durationSec={speechDurationSec}
            chunks={ttsResult.chunks}
          />
        </>
      )}
    </div>
  );
}
