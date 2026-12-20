import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  FileAudio,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sliders,
  Square,
} from "lucide-react";
import { mixTracksOffline } from "../audio/mixer";
import { encodeMixToMp3Async, encodeMonoMp3Async } from "../audio/mp3Encoder";
import { DualTrackPreview } from "../audio/syncPlayer";
import type { PreviewMonitorMode } from "../audio/syncPlayer";
import { uint8ToBase64 } from "../audio/wavEncoder";
import {
  openPathInExplorer,
  readBinaryFile,
  saveSessionMixSettings,
  saveSessionMp3,
  updateSessionMix,
} from "../lib/tauriApi";
import { SPEED_PRESETS } from "../types/app";
import type { MixSettings, SessionMetadata } from "../types/app";

export interface MixStudioProps {
  session: SessionMetadata;
  defaultOriginalGain?: number;
  defaultTranslationGain?: number;
  isModalOpen?: boolean;
  onSessionUpdated: (updated: SessionMetadata) => void;
  onRetryWithSameText: (session: SessionMetadata) => void;
  onUnsavedChange?: (hasUnsaved: boolean) => void;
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

function formatTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatDateTr(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return parsed.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function MixStudio({
  session,
  defaultOriginalGain = 0.3,
  defaultTranslationGain = 0.8,
  isModalOpen = false,
  onSessionUpdated,
  onRetryWithSameText,
  onUnsavedChange,
}: MixStudioProps) {
  const [mixSettings, setMixSettings] = useState<MixSettings>({
    originalGain: session.originalGain,
    translationGain: session.translationGain,
    syncOffsetMs: session.syncOffsetMs,
    normalize: session.normalize,
    stereoSplit: session.stereoSplit,
  });
  const [wavSavedSettings, setWavSavedSettings] = useState<MixSettings>({
    originalGain: session.originalGain,
    translationGain: session.translationGain,
    syncOffsetMs: session.syncOffsetMs,
    normalize: session.normalize,
    stereoSplit: session.stereoSplit,
  });

  const [loadNonce, setLoadNonce] = useState(0);
  const [isLoadingAudio, setIsLoadingAudio] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [originalPeaks, setOriginalPeaks] = useState<number[]>([]);
  const [translationPeaks, setTranslationPeaks] = useState<number[]>([]);
  const [originalDurationSec, setOriginalDurationSec] = useState(session.durationSec);
  const [translationDurationSec, setTranslationDurationSec] = useState(session.durationSec);
  const [durationSec, setDurationSec] = useState(session.durationSec);
  const [currentSec, setCurrentSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [monitorMode, setMonitorMode] = useState<PreviewMonitorMode>("mix");

  const [isExportingWav, setIsExportingWav] = useState(false);
  const [exportingMp3Target, setExportingMp3Target] = useState<"mix.mp3" | "clean.mp3" | null>(null);
  const [exportNotice, setExportNotice] = useState<{ fileName: string; detail: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const previewRef = useRef<DualTrackPreview | null>(null);
  const mixSettingsRef = useRef<MixSettings>(mixSettings);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const initial: MixSettings = {
      originalGain: session.originalGain,
      translationGain: session.translationGain,
      syncOffsetMs: session.syncOffsetMs,
      normalize: session.normalize,
      stereoSplit: session.stereoSplit,
    };
    mixSettingsRef.current = initial;
    setMixSettings(initial);
    setWavSavedSettings(initial);
    setMonitorMode("mix");
    setCurrentSec(0);
    setIsPlaying(false);
    setExportNotice(null);
    setActionError(null);
  }, [session.id]);

  useEffect(() => {
    let cancelled = false;
    const preview = new DualTrackPreview();
    previewRef.current = preview;

    const loadSessionTracks = async () => {
      setIsLoadingAudio(true);
      setLoadError(null);
      try {
        const [origBytes, cleanBytes] = await Promise.all([
          readBinaryFile(session.originalAudioPath),
          readBinaryFile(session.cleanAudioPath),
        ]);
        if (cancelled) {
          await preview.dispose();
          return;
        }
        const loaded = await preview.load(origBytes, cleanBytes, 110, {
          originalGain: session.originalGain,
          translationGain: session.translationGain,
          syncOffsetMs: session.syncOffsetMs,
          normalize: session.normalize,
          stereoSplit: session.stereoSplit,
        });
        if (cancelled) {
          await preview.dispose();
          return;
        }
        setOriginalPeaks(loaded.originalPeaks);
        setTranslationPeaks(loaded.translationPeaks);
        setOriginalDurationSec(loaded.originalDurationSec);
        setTranslationDurationSec(loaded.translationDurationSec);
        setDurationSec(loaded.durationSec);
        preview.setMonitorMode("mix");
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : "Oturum ses dosyaları yüklenemedi.",
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoadingAudio(false);
        }
      }
    };

    void loadSessionTracks();

    return () => {
      cancelled = true;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      void preview.dispose();
      previewRef.current = null;
    };
  }, [session.id, session.originalAudioPath, session.cleanAudioPath, loadNonce]);

  const showToast = useCallback((fileName: string, detail: string) => {
    setExportNotice({ fileName, detail });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setExportNotice(null);
    }, 9000);
  }, []);

  const updateMixField = useCallback((patch: Partial<MixSettings>) => {
    const next: MixSettings = { ...mixSettingsRef.current, ...patch };
    mixSettingsRef.current = next;
    setMixSettings(next);
    const preview = previewRef.current;
    if (preview) {
      preview.updateSettings(next);
      if (patch.syncOffsetMs !== undefined) {
        setOriginalPeaks(preview.getOriginalPeaks());
        setTranslationPeaks(preview.getTranslationPeaks());
        setDurationSec(preview.getDurationSec());
      }
    }
  }, []);

  const handleMonitorModeChange = useCallback((mode: PreviewMonitorMode) => {
    setMonitorMode(mode);
    previewRef.current?.setMonitorMode(mode);
  }, []);

  const startPlaybackFrom = useCallback(
    async (fromSec: number) => {
      const preview = previewRef.current;
      if (!preview) {
        return;
      }
      try {
        setIsPlaying(true);
        await preview.play(fromSec, mixSettingsRef.current, {
          onProgress: (sec, total) => {
            setCurrentSec(sec);
            setDurationSec(total);
          },
          onEnded: () => {
            setIsPlaying(false);
            setCurrentSec(0);
          },
        });
      } catch (err) {
        setIsPlaying(false);
        setActionError(err instanceof Error ? err.message : "Önizleme oynatılamadı.");
      }
    },
    [],
  );

  const handleTogglePlay = useCallback(() => {
    const preview = previewRef.current;
    if (!preview || isLoadingAudio || Boolean(loadError)) {
      return;
    }
    if (isPlaying) {
      preview.pause();
      setIsPlaying(false);
    } else {
      void startPlaybackFrom(currentSec >= Math.max(0, durationSec - 0.05) ? 0 : currentSec);
    }
  }, [currentSec, durationSec, isLoadingAudio, isPlaying, loadError, startPlaybackFrom]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isModalOpen || isLoadingAudio || Boolean(loadError)) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName ?? "";
      const isInteractive =
        tagName === "INPUT" ||
        tagName === "TEXTAREA" ||
        tagName === "SELECT" ||
        tagName === "BUTTON" ||
        Boolean(target?.isContentEditable);

      if (isInteractive || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (event.code === "Space") {
        event.preventDefault();
        handleTogglePlay();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleTogglePlay, isLoadingAudio, isModalOpen, loadError]);

  const handleStop = () => {
    previewRef.current?.stop();
    setIsPlaying(false);
    setCurrentSec(0);
  };

  const handleScrub = (event: React.MouseEvent<HTMLDivElement>) => {
    if (isLoadingAudio || Boolean(loadError) || durationSec <= 0) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const targetSec = ratio * durationSec;
    setCurrentSec(targetSec);
    if (isPlaying) {
      void startPlaybackFrom(targetSec);
    }
  };

  const handleReExportMix = async () => {
    const preview = previewRef.current;
    if (!preview) {
      return;
    }

    setIsExportingWav(true);
    setActionError(null);

    try {
      const rendered = mixTracksOffline(
        preview.getOriginalMono(),
        preview.getOriginalSampleRate(),
        preview.getTranslationMono(),
        preview.getTranslationSampleRate(),
        mixSettings,
      );

      const updated = await updateSessionMix({
        sessionId: session.id,
        mixWavBase64: rendered.wavBase64,
        originalGain: mixSettings.originalGain,
        translationGain: mixSettings.translationGain,
        syncOffsetMs: mixSettings.syncOffsetMs,
        normalize: mixSettings.normalize,
        stereoSplit: mixSettings.stereoSplit,
      });

      setWavSavedSettings({ ...mixSettings });
      onSessionUpdated(updated);
      showToast("mix.wav", "güncellendi ve oturum klasörüne kaydedildi.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Miks yeniden dışa aktarılamadı.");
    } finally {
      setIsExportingWav(false);
    }
  };

  const handleExportMp3 = async (target: "mix.mp3" | "clean.mp3") => {
    const preview = previewRef.current;
    if (!preview) {
      return;
    }

    setExportingMp3Target(target);
    setActionError(null);

    try {
      let mp3Base64: string;
      if (target === "mix.mp3") {
        const rendered = await encodeMixToMp3Async(
          preview.getOriginalMono(),
          preview.getOriginalSampleRate(),
          preview.getTranslationMono(),
          preview.getTranslationSampleRate(),
          mixSettings,
        );
        mp3Base64 = rendered.mp3Base64;
      } else {
        const cleanMp3Bytes = await encodeMonoMp3Async(
          preview.getTranslationMono(),
          preview.getTranslationSampleRate(),
        );
        mp3Base64 = uint8ToBase64(cleanMp3Bytes);
      }

      await saveSessionMp3(session.id, target, mp3Base64);
      if (target === "mix.mp3") {
        const updated = await saveSessionMixSettings({
          sessionId: session.id,
          originalGain: mixSettings.originalGain,
          translationGain: mixSettings.translationGain,
          syncOffsetMs: mixSettings.syncOffsetMs,
          normalize: mixSettings.normalize,
          stereoSplit: mixSettings.stereoSplit,
        });
        onSessionUpdated(updated);
      }
      showToast(target, "oturum klasörüne kaydedildi (paylaşmaya hazır).");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `${target} dışa aktarılamadı.`);
    } finally {
      setExportingMp3Target(null);
    }
  };

  const handleOpenFolder = async () => {
    setActionError(null);
    try {
      await openPathInExplorer(session.folderPath);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Klasör açılamadı.");
    }
  };

  const speedPreset = SPEED_PRESETS.find((item) => item.id === session.speed);
  const playheadPercent = durationSec > 0 ? Math.min(100, (currentSec / durationSec) * 100) : 0;
  const syncOffsetSec = mixSettings.syncOffsetMs / 1000;
  const translationStartSec = Math.max(0, syncOffsetSec);
  const translationEndSec = Math.max(0, translationDurationSec + syncOffsetSec);
  const hasUnsavedMix =
    Math.round(mixSettings.originalGain * 100) !== Math.round(session.originalGain * 100) ||
    Math.round(mixSettings.translationGain * 100) !== Math.round(session.translationGain * 100) ||
    mixSettings.syncOffsetMs !== session.syncOffsetMs ||
    mixSettings.normalize !== session.normalize ||
    mixSettings.stereoSplit !== session.stereoSplit;
  const hasUnsavedWav =
    Math.round(mixSettings.originalGain * 100) !== Math.round(wavSavedSettings.originalGain * 100) ||
    Math.round(mixSettings.translationGain * 100) !== Math.round(wavSavedSettings.translationGain * 100) ||
    mixSettings.syncOffsetMs !== wavSavedSettings.syncOffsetMs ||
    mixSettings.normalize !== wavSavedSettings.normalize ||
    mixSettings.stereoSplit !== wavSavedSettings.stereoSplit;

  useEffect(() => {
    onUnsavedChange?.(hasUnsavedMix);
    return () => {
      onUnsavedChange?.(false);
    };
  }, [hasUnsavedMix, onUnsavedChange]);
  const isAtDefaultMix =
    Math.round(mixSettings.originalGain * 100) === Math.round(defaultOriginalGain * 100) &&
    Math.round(mixSettings.translationGain * 100) === Math.round(defaultTranslationGain * 100) &&
    mixSettings.syncOffsetMs === 0 &&
    mixSettings.normalize === true &&
    mixSettings.stereoSplit === false;
  const isBusyExport = isExportingWav || exportingMp3Target !== null;

  const handleResetToDefaults = () => {
    updateMixField({
      originalGain: defaultOriginalGain,
      translationGain: defaultTranslationGain,
      syncOffsetMs: 0,
      normalize: true,
      stereoSplit: false,
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md border border-accent-amber-border bg-accent-amber-soft px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-accent-amber">
              Deneme #{session.attemptNumber}
            </span>
            <span className="font-mono text-xs text-ink-muted">
              {session.language === "tr-en" ? "TR → EN" : "EN → TR"}
            </span>
            <span className="text-xs text-ink-muted">·</span>
            <span className="text-xs tabular-nums text-ink-muted">
              {speedPreset ? `${speedPreset.label} (${speedPreset.wpmLabel})` : session.speed}
            </span>
            <span className="text-xs text-ink-muted">·</span>
            <span className="text-xs tabular-nums text-ink-muted">{formatDateTr(session.createdAt)}</span>
          </div>
          <h2 className="mt-1.5 text-xl font-semibold tracking-tight text-ink-primary">
            {session.sourceTitle}
          </h2>
          <p className="mt-0.5 font-mono text-xs text-ink-muted">
            Motor: {formatEngineLabel(session.engineUsed)} · Profil:{" "}
            {session.tone || "Standart"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleOpenFolder()}
            className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-default bg-surface-card px-3.5 py-2 text-xs font-medium text-ink-primary hover:bg-surface-raised"
          >
            <FolderOpen className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            Klasörü Aç
          </button>

          <button
            type="button"
            onClick={() => onRetryWithSameText(session)}
            className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-accent-amber-border bg-accent-amber-soft px-3.5 py-2 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Aynı Metinle Yeni Deneme
          </button>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-studio-crimson-border bg-studio-crimson-soft px-4 py-3 text-sm text-ink-primary"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-studio-crimson" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      <section className="studio-card space-y-5 p-5" aria-labelledby="mix-waveform-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={isLoadingAudio || Boolean(loadError)}
              aria-label={isPlaying ? "Duraklat (Space)" : "Oynat (Space)"}
              className="studio-btn inline-flex h-10 items-center gap-2 rounded-[10px] border border-line-strong bg-surface-raised px-3.5 text-xs font-semibold text-ink-primary hover:border-accent-amber-border disabled:opacity-45"
            >
              {isPlaying ? (
                <>
                  <Pause className="h-3.5 w-3.5 fill-current text-accent-amber" aria-hidden="true" />
                  Duraklat
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current text-accent-amber" aria-hidden="true" />
                  Oynat
                </>
              )}
              <kbd className="studio-kbd">Space</kbd>
            </button>

            <button
              type="button"
              onClick={handleStop}
              disabled={isLoadingAudio || Boolean(loadError) || (!isPlaying && currentSec === 0)}
              aria-label="Başa sar"
              className="studio-btn flex h-10 w-10 items-center justify-center rounded-[10px] border border-line-default bg-surface-raised text-ink-secondary hover:text-ink-primary disabled:opacity-45"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            </button>

            <div className="ml-1">
              <h3 id="mix-waveform-heading" className="text-sm font-semibold text-ink-primary">
                Çift Kanallı Miks Önizleme
              </h3>
              <p className="font-mono text-xs tabular-nums text-ink-secondary">
                {formatTime(currentSec)} / {formatTime(durationSec)}
              </p>
            </div>
          </div>

          <div
            role="group"
            aria-label="Dinleme kanalı seçimi"
            className="inline-flex items-center gap-1 rounded-lg border border-line-subtle bg-surface-input p-1 text-xs"
          >
            <button
              type="button"
              onClick={() => handleMonitorModeChange("mix")}
              aria-pressed={monitorMode === "mix"}
              className={`studio-btn rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                monitorMode === "mix"
                  ? "bg-surface-raised text-ink-primary shadow-sm"
                  : "text-ink-muted hover:text-ink-secondary"
              }`}
            >
              Miks
            </button>
            <button
              type="button"
              onClick={() => handleMonitorModeChange("original")}
              aria-pressed={monitorMode === "original"}
              className={`studio-btn inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                monitorMode === "original"
                  ? "bg-accent-amber-soft text-accent-amber"
                  : "text-ink-muted hover:text-ink-secondary"
              }`}
            >
              <span className="h-2 w-2 rounded-sm bg-accent-amber" />
              Sadece Orijinal
            </button>
            <button
              type="button"
              onClick={() => handleMonitorModeChange("translation")}
              aria-pressed={monitorMode === "translation"}
              className={`studio-btn inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                monitorMode === "translation"
                  ? "bg-studio-emerald-soft text-studio-emerald"
                  : "text-ink-muted hover:text-ink-secondary"
              }`}
            >
              <span className="h-2 w-2 rounded-sm bg-studio-emerald" />
              Sadece Çeviri
            </button>
          </div>
        </div>

        {isLoadingAudio ? (
          <div className="flex h-40 items-center justify-center gap-2.5 rounded-xl border border-line-subtle bg-surface-input text-xs text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent-amber" aria-hidden="true" />
            Dalga formları hazırlanıyor…
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="flex flex-col items-center justify-center gap-3 rounded-xl border border-studio-crimson-border bg-studio-crimson-soft px-5 py-8 text-center"
          >
            <AlertTriangle className="h-5 w-5 text-studio-crimson" aria-hidden="true" />
            <p className="max-w-md text-xs leading-relaxed text-ink-primary">{loadError}</p>
            <button
              type="button"
              onClick={() => setLoadNonce((prev) => prev + 1)}
              className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-default bg-surface-card px-3.5 py-2 text-xs font-medium text-ink-primary hover:bg-surface-raised"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Tekrar Dene
            </button>
          </div>
        ) : (
          <div className="rounded-xl border border-line-subtle bg-surface-input p-3.5">
            <div
              onClick={handleScrub}
              role="slider"
              tabIndex={0}
              aria-label="Miks zaman çizelgesi"
              aria-valuemin={0}
              aria-valuemax={Math.round(durationSec)}
              aria-valuenow={Math.round(currentSec)}
              aria-valuetext={`${formatTime(currentSec)} / ${formatTime(durationSec)}`}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  const next = Math.min(durationSec, currentSec + 5);
                  setCurrentSec(next);
                  if (isPlaying) {
                    void startPlaybackFrom(next);
                  }
                } else if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  const next = Math.max(0, currentSec - 5);
                  setCurrentSec(next);
                  if (isPlaying) {
                    void startPlaybackFrom(next);
                  }
                } else if (event.key === "Home") {
                  event.preventDefault();
                  setCurrentSec(0);
                  if (isPlaying) {
                    void startPlaybackFrom(0);
                  }
                } else if (event.key === "End") {
                  event.preventDefault();
                  setCurrentSec(durationSec);
                  if (isPlaying) {
                    void startPlaybackFrom(durationSec);
                  }
                }
              }}
              className="relative cursor-pointer select-none space-y-2.5 overflow-hidden"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-ink-muted">
                  <span className="inline-flex items-center gap-2">
                    <span>Orijinal Kanal</span>
                    <span className="font-mono text-[10px] tabular-nums opacity-75">
                      {formatTime(originalDurationSec)}
                    </span>
                    {monitorMode === "translation" && (
                      <span className="rounded border border-line-subtle bg-surface-card px-1.5 py-0.5 text-[10px] text-ink-muted">
                        Sessizde
                      </span>
                    )}
                  </span>
                  <span className="font-mono tabular-nums">
                    {monitorMode === "original"
                      ? "Solo"
                      : monitorMode === "translation"
                        ? "%0"
                        : `%${Math.round(mixSettings.originalGain * 100)}`}
                  </span>
                </div>
                <div className="flex h-14 items-center gap-[2px]">
                  {originalPeaks.map((peak, index) => {
                    const count = Math.max(1, originalPeaks.length);
                    const barStartSec = (index / count) * durationSec;
                    const barEndSec = ((index + 1) / count) * durationSec;
                    const inRange = barStartSec < originalDurationSec && barEndSec > 0;
                    const barMidPercent = ((index + 0.5) / count) * 100;
                    const passed = barMidPercent <= playheadPercent;
                    const muted = monitorMode === "translation";
                    const heightPercent = inRange ? Math.max(8, Math.round(peak * 100)) : 4;
                    const opacity = !inRange
                      ? 0.12
                      : muted
                        ? passed
                          ? 0.25
                          : 0.14
                        : passed
                          ? 0.95
                          : 0.36;
                    return (
                      <span
                        key={index}
                        className="flex-1 rounded-full"
                        style={{
                          height: `${heightPercent}%`,
                          backgroundColor: "var(--color-accent-amber)",
                          opacity,
                        }}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1 border-t border-line-subtle pt-2.5">
                <div className="flex items-center justify-between text-[11px] text-ink-muted">
                  <span className="inline-flex items-center gap-2">
                    <span>Çeviri Kanalı</span>
                    <span className="font-mono text-[10px] tabular-nums opacity-75">
                      {formatTime(translationDurationSec)}
                    </span>
                    {monitorMode === "original" && (
                      <span className="rounded border border-line-subtle bg-surface-card px-1.5 py-0.5 text-[10px] text-ink-muted">
                        Sessizde
                      </span>
                    )}
                  </span>
                  <span className="font-mono tabular-nums">
                    {monitorMode === "translation"
                      ? "Solo"
                      : monitorMode === "original"
                        ? "%0"
                        : `%${Math.round(mixSettings.translationGain * 100)}`}
                  </span>
                </div>
                <div className="flex h-14 items-center gap-[2px]">
                  {translationPeaks.map((peak, index) => {
                    const count = Math.max(1, translationPeaks.length);
                    const barStartSec = (index / count) * durationSec;
                    const barEndSec = ((index + 1) / count) * durationSec;
                    const inRange = barEndSec > translationStartSec && barStartSec < translationEndSec;
                    const barMidPercent = ((index + 0.5) / count) * 100;
                    const passed = barMidPercent <= playheadPercent;
                    const muted = monitorMode === "original";
                    const heightPercent = inRange ? Math.max(8, Math.round(peak * 100)) : 4;
                    const opacity = !inRange
                      ? 0.12
                      : muted
                        ? passed
                          ? 0.25
                          : 0.14
                        : passed
                          ? 0.95
                          : 0.36;
                    return (
                      <span
                        key={index}
                        className="flex-1 rounded-full"
                        style={{
                          height: `${heightPercent}%`,
                          backgroundColor: "var(--color-studio-emerald)",
                          opacity,
                        }}
                      />
                    );
                  })}
                </div>
              </div>

              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-[2px] bg-ink-primary"
                style={{ left: `${playheadPercent}%` }}
              />
            </div>
          </div>
        )}
      </section>

      <section className="studio-card space-y-5 p-5" aria-labelledby="mix-controls-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
              <Sliders className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h3 id="mix-controls-heading" className="text-sm font-semibold text-ink-primary">
                Miks ve Senkron Konsolu
              </h3>
              <p className="text-xs text-ink-muted">
                Değişiklikler anlık olarak önizlemeye yansır; beğendiğinde MP3 veya WAV olarak kaydedebilirsin
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasUnsavedMix ? (
              <span className="rounded-md border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-[11px] font-medium text-accent-amber">
                Kaydedilmemiş miks değişikliği
              </span>
            ) : hasUnsavedWav ? (
              <span className="rounded-md border border-line-default bg-surface-raised px-2.5 py-1 text-[11px] font-medium text-ink-secondary">
                MP3 güncel · WAV eski ayarlarda
              </span>
            ) : null}
            <button
              type="button"
              onClick={handleResetToDefaults}
              disabled={isAtDefaultMix || isLoadingAudio || Boolean(loadError)}
              className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-default bg-surface-raised px-3 py-1.5 text-xs font-medium text-ink-secondary hover:border-line-strong hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Varsayılana Sıfırla
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="space-y-2.5 rounded-xl border border-line-subtle bg-surface-input p-4">
            <div className="flex items-center justify-between">
              <label htmlFor="mix-orig-slider" className="text-xs font-medium text-ink-secondary">
                Orijinal Konuşma
              </label>
              <span className="font-mono text-sm font-semibold tabular-nums text-accent-amber">
                %{Math.round(mixSettings.originalGain * 100)}
              </span>
            </div>
            <input
              id="mix-orig-slider"
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(mixSettings.originalGain * 100)}
              onChange={(event) =>
                updateMixField({ originalGain: Number(event.target.value) / 100 })
              }
              style={
                {
                  "--range-progress": `${Math.min(100, Math.max(0, Math.round(mixSettings.originalGain * 100)))}%`,
                } as CSSProperties
              }
              className="studio-range studio-range-amber"
            />
            <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
              <span>%0</span>
              <span>Varsayılan %{Math.round(defaultOriginalGain * 100)}</span>
              <span>%100</span>
            </div>
          </div>

          <div className="space-y-2.5 rounded-xl border border-line-subtle bg-surface-input p-4">
            <div className="flex items-center justify-between">
              <label htmlFor="mix-trans-slider" className="text-xs font-medium text-ink-secondary">
                Çeviri Sesim
              </label>
              <span className="font-mono text-sm font-semibold tabular-nums text-studio-emerald">
                %{Math.round(mixSettings.translationGain * 100)}
              </span>
            </div>
            <input
              id="mix-trans-slider"
              type="range"
              min={0}
              max={150}
              step={1}
              value={Math.round(mixSettings.translationGain * 100)}
              onChange={(event) =>
                updateMixField({ translationGain: Number(event.target.value) / 100 })
              }
              style={
                {
                  "--range-progress": `${Math.min(100, Math.max(0, Math.round((mixSettings.translationGain / 1.5) * 100)))}%`,
                } as CSSProperties
              }
              className="studio-range studio-range-emerald"
            />
            <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
              <span>%0</span>
              <span>Varsayılan %{Math.round(defaultTranslationGain * 100)}</span>
              <span>%150</span>
            </div>
          </div>

          <div className="space-y-2.5 rounded-xl border border-line-subtle bg-surface-input p-4">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="mix-sync-slider" className="text-xs font-medium text-ink-secondary">
                Senkron İnce Ayarı
              </label>
              <div className="flex items-center gap-1.5">
                {mixSettings.syncOffsetMs !== 0 && (
                  <button
                    type="button"
                    onClick={() => updateMixField({ syncOffsetMs: 0 })}
                    className="studio-btn inline-flex min-h-[24px] items-center rounded border border-line-subtle bg-surface-card px-2 py-0.5 font-mono text-[11px] text-ink-secondary hover:border-line-default hover:text-ink-primary"
                  >
                    Sıfırla
                  </button>
                )}
                <span className="font-mono text-sm font-semibold tabular-nums text-ink-primary">
                  {mixSettings.syncOffsetMs > 0
                    ? `+${mixSettings.syncOffsetMs} ms`
                    : `${mixSettings.syncOffsetMs} ms`}
                </span>
              </div>
            </div>
            <input
              id="mix-sync-slider"
              type="range"
              min={-500}
              max={500}
              step={10}
              value={mixSettings.syncOffsetMs}
              onChange={(event) =>
                updateMixField({ syncOffsetMs: Number(event.target.value) })
              }
              className="studio-range studio-range-neutral"
            />
            <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
              <span>-500 ms</span>
              <span>0 ms</span>
              <span>+500 ms</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div
            onClick={() => updateMixField({ normalize: !mixSettings.normalize })}
            className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-line-subtle bg-surface-input px-4 py-3 hover:border-line-default"
          >
            <div>
              <span id="mix-normalize-label" className="block text-xs font-semibold text-ink-primary">
                Ses Yüksekliği Dengeleme
              </span>
              <span className="mt-0.5 block text-[11px] text-ink-muted">
                İki kanalın ses düzeyini dengeler
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={mixSettings.normalize}
              aria-labelledby="mix-normalize-label"
              onClick={(event) => {
                event.stopPropagation();
                updateMixField({ normalize: !mixSettings.normalize });
              }}
              className={`studio-switch-track relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border ${
                mixSettings.normalize
                  ? "border-accent-amber bg-accent-amber"
                  : "border-line-default bg-surface-raised"
              }`}
            >
              <span
                aria-hidden="true"
                className={`studio-switch-thumb inline-block h-3.5 w-3.5 rounded-full ${
                  mixSettings.normalize
                    ? "translate-x-4 bg-ink-on-accent"
                    : "translate-x-0.5 bg-ink-secondary"
                }`}
              />
            </button>
          </div>

          <div
            onClick={() => updateMixField({ stereoSplit: !mixSettings.stereoSplit })}
            className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-line-subtle bg-surface-input px-4 py-3 hover:border-line-default"
          >
            <div>
              <span id="mix-stereo-label" className="block text-xs font-semibold text-ink-primary">
                Hafif Stereo Ayrım
              </span>
              <span className="mt-0.5 block text-[11px] text-ink-muted">
                Orijinal konuşmayı hafif sola, çeviri sesini hafif sağa yerleştirir
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={mixSettings.stereoSplit}
              aria-labelledby="mix-stereo-label"
              onClick={(event) => {
                event.stopPropagation();
                updateMixField({ stereoSplit: !mixSettings.stereoSplit });
              }}
              className={`studio-switch-track relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border ${
                mixSettings.stereoSplit
                  ? "border-accent-amber bg-accent-amber"
                  : "border-line-default bg-surface-raised"
              }`}
            >
              <span
                aria-hidden="true"
                className={`studio-switch-thumb inline-block h-3.5 w-3.5 rounded-full ${
                  mixSettings.stereoSplit
                    ? "translate-x-4 bg-ink-on-accent"
                    : "translate-x-0.5 bg-ink-secondary"
                }`}
              />
            </button>
          </div>
        </div>

        <div className="space-y-3 border-t border-line-subtle pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportMp3("mix.mp3")}
                disabled={isBusyExport || isLoadingAudio || Boolean(loadError)}
                className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] bg-accent-amber px-4 py-2 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {exportingMp3Target === "mix.mp3" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <FileAudio className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {exportingMp3Target === "mix.mp3"
                    ? "MP3 Hazırlanıyor…"
                    : "Ödev / WhatsApp için MP3 Kaydet (Miks)"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleExportMp3("clean.mp3")}
                disabled={isBusyExport || isLoadingAudio || Boolean(loadError)}
                className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-default bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-45"
              >
                {exportingMp3Target === "clean.mp3" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <FileAudio className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
                )}
                <span>
                  {exportingMp3Target === "clean.mp3" ? "MP3 Hazırlanıyor…" : "Temiz Ses MP3"}
                </span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleReExportMix()}
              disabled={isBusyExport || isLoadingAudio || Boolean(loadError)}
              className={`studio-btn inline-flex items-center gap-2 rounded-[10px] border px-3.5 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
                hasUnsavedWav
                  ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                  : "border-line-default bg-surface-raised text-ink-secondary hover:border-line-strong hover:text-ink-primary"
              }`}
            >
              {isExportingWav ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isExportingWav ? "Dışa Aktarılıyor…" : "WAV Miksini Güncelle"}</span>
            </button>
          </div>

          {exportNotice && (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-studio-emerald-border bg-studio-emerald-soft px-3.5 py-2.5 text-xs text-ink-primary"
            >
              <span className="inline-flex items-center gap-2 font-medium">
                <Check className="h-4 w-4 shrink-0 text-studio-emerald" aria-hidden="true" />
                <span>
                  <code translate="no" className="rounded bg-surface-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-studio-emerald">
                    {exportNotice.fileName}
                  </code>{" "}
                  {exportNotice.detail}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void handleOpenFolder()}
                className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-studio-emerald-border bg-surface-card px-2.5 py-1 text-xs font-semibold text-studio-emerald hover:bg-surface-raised"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                Klasörü Aç
              </button>
            </div>
          )}

          <p className="text-xs text-ink-muted">
            MP3 dosyaları <span translate="no">Google Classroom</span> ve{" "}
            <span translate="no">WhatsApp</span> paylaşımı için küçük boyutlu (<span translate="no">128 kbps</span>) kaydedilir.
          </p>
        </div>
      </section>

      {session.sourceText.trim().length > 0 && (
        <section className="studio-card space-y-2.5 p-5" aria-labelledby="archive-source-text-heading">
          <h3 id="archive-source-text-heading" className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
            Oturum Kaynak Metni
          </h3>
          <div className="studio-scrollbar max-h-56 overflow-y-auto rounded-lg border border-line-subtle bg-surface-input p-4">
            <p className="mx-auto max-w-[65ch] whitespace-pre-wrap font-serif text-[15px] leading-relaxed text-ink-secondary">
              {session.sourceText}
            </p>
          </div>
        </section>
      )}
    </div>
  );
}
