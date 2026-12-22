import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  Loader2,
  Lock,
  LockOpen,
  Mic,
  MicOff,
  Radio,
  RotateCcw,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { mixAndEncodeWavAsync } from "../audio/mixer";
import { PcmRecorder } from "../audio/recorder";
import { audioBufferToMono, BoothPlayback } from "../audio/syncPlayer";
import { generateFallbackTitle, splitParagraphs } from "../audio/textProgress";
import type { MicOptions } from "../audio/types";
import { assertWavWithinSessionLimit, encodeMonoWavAsync, uint8ToBase64 } from "../audio/wavEncoder";
import { saveSession } from "../lib/tauriApi";
import { interpolate, resolveToneLabel, resolveTonePresetId, useI18n } from "../i18n";
import type { Messages } from "../i18n";
import { SPEED_PRESETS } from "../types/app";
import type {
  BoothPeekStats,
  LanguageDirection,
  SaveSessionPayload,
  SessionMetadata,
  SpeedLevel,
  TextChunkMeta,
  TtsResult,
  UiMode,
} from "../types/app";
import { HiddenTextPanel } from "./HiddenTextPanel";
import type { BoothGlossaryItem } from "./HiddenTextPanel";
import { VuMeter } from "./VuMeter";
import type { VuMeterLevels } from "./VuMeter";

export interface PeekStats {
  peekCount: number;
  peekDurationSec: number;
}

export interface PracticeBoothProps {
  sourceTitle: string;
  sourceText: string;
  language: LanguageDirection;
  speed: SpeedLevel;
  toneLabel: string;
  voice?: string;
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
  initialExamLocked?: boolean;
  blindMode?: boolean;
  boothNotes?: string;
  onBoothNotesChange?: (notes: string) => void;
  glossaryItems?: BoothGlossaryItem[];
  onGlossaryChange?: (items: BoothGlossaryItem[]) => void;
  onPeekStatsChange?: (stats: PeekStats) => void;
  uiMode?: UiMode;
}

type BoothPhase = "decoding" | "countdown" | "recording" | "saving" | "error";
type ErrorOrigin = "startup" | "saving";

interface MutableRecorderLike {
  setMuted?: (muted: boolean) => void;
}

const PUSH_TO_MUTE_HOLD_MS = 250;

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatEngineLabel(
  engineId: string,
  engines: Messages["common"]["engines"],
): string {
  const normalized = engineId.trim().toLowerCase();
  if (normalized === "external") {
    return engines.external;
  }
  if (normalized === "gemini-lite" || normalized.includes("flash-lite")) {
    return engines.geminiLite;
  }
  if (normalized.includes("2.5")) {
    return engines.geminiLegacy;
  }
  if (normalized === "gemini-flash" || normalized.includes("gemini")) {
    return engines.geminiFlash;
  }
  if (normalized === "edge" || normalized.includes("edge")) {
    return engines.edge;
  }
  return engineId;
}

export function PracticeBooth({
  sourceTitle,
  sourceText,
  language,
  speed,
  toneLabel,
  voice,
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
  initialExamLocked = false,
  blindMode = false,
  boothNotes,
  onBoothNotesChange,
  glossaryItems,
  onGlossaryChange,
  onPeekStatsChange,
  uiMode = "detailed",
}: PracticeBoothProps) {
  const { lang, messages, t, format } = useI18n();
  const isSimple = uiMode === "simple";
  const isDetailed = uiMode === "detailed";
  const paragraphs = useMemo(() => splitParagraphs(sourceText), [sourceText]);
  const isExternalAudio = ttsResult.engineUsed.trim().toLowerCase() === "external";
  const isEdgeAudio = ttsResult.engineUsed.trim().toLowerCase() === "edge";
  const rawFallbackNotice = !isExternalAudio ? (ttsResult.fallbackNotice?.trim() ?? "") : "";
  const fallbackNotice = rawFallbackNotice ? format.backendMessage(rawFallbackNotice) : "";
  const confirmBannerId = useId();

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const formatRef = useRef(format);
  formatRef.current = format;

  const [phase, setPhase] = useState<BoothPhase>("decoding");
  const [errorOrigin, setErrorOrigin] = useState<ErrorOrigin>("startup");
  const [countdown, setCountdown] = useState<number>(3);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDeviceLost, setIsDeviceLost] = useState<boolean>(false);
  const [recordingLimitNotice, setRecordingLimitNotice] = useState<string | null>(null);
  const handleStopAndSaveRef = useRef<(() => Promise<void>) | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [speechCurrentSec, setSpeechCurrentSec] = useState<number>(0);
  const [speechDurationSec, setSpeechDurationSec] = useState<number>(0);
  const [speechEnded, setSpeechEnded] = useState<boolean>(false);
  const [examLocked, setExamLocked] = useState<boolean>(initialExamLocked);
  const [isTextVisible, setIsTextVisible] = useState<boolean>(
    () => !initialHideText && !initialExamLocked && !blindMode && paragraphs.length > 0,
  );
  const [isMicMuted, setIsMicMuted] = useState<boolean>(false);
  const [peekCount, setPeekCount] = useState<number>(0);
  const [peekDurationSec, setPeekDurationSec] = useState<number>(0);
  const [confirmAction, setConfirmAction] = useState<"restart" | "exit" | null>(null);
  const [speakerVolume, setSpeakerVolume] = useState<number>(1);
  const [retryNonce, setRetryNonce] = useState<number>(0);
  const [hasPendingSaveRetry, setHasPendingSaveRetry] = useState<boolean>(false);

  const playbackRef = useRef<BoothPlayback | null>(null);
  const recorderRef = useRef<PcmRecorder | null>(null);
  const unsubscribeRecorderLevelsRef = useRef<(() => void) | null>(null);
  const vuSubscribersRef = useRef<Set<(levels: VuMeterLevels) => void>>(new Set());
  const startingRef = useRef<boolean>(false);
  const startRunIdRef = useRef<number>(0);
  const isStoppingRef = useRef<boolean>(false);
  const isTransitioningRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const lastCommittedSecRef = useRef<number>(-1);
  const lastSpeechDurationSecRef = useRef<number>(0);
  const exitConfirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const restartConfirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelConfirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmOriginRef = useRef<"exit" | "restart" | null>(null);
  const speakerVolumeRef = useRef<number>(speakerVolume);
  speakerVolumeRef.current = speakerVolume;
  const elapsedSecRef = useRef<number>(elapsedSec);
  elapsedSecRef.current = elapsedSec;
  const phaseRef = useRef<BoothPhase>(phase);
  phaseRef.current = phase;
  const examLockedRef = useRef<boolean>(examLocked);
  examLockedRef.current = examLocked;
  const isTextVisibleRef = useRef<boolean>(isTextVisible);
  isTextVisibleRef.current = isTextVisible;
  const onRecordingStateChangeRef = useRef(onRecordingStateChange);
  onRecordingStateChangeRef.current = onRecordingStateChange;

  const isMicMutedRef = useRef<boolean>(false);
  const muteKeyPressedAtMsRef = useRef<number | null>(null);
  const saveAbortRef = useRef<AbortController | null>(null);

  const peekStartedAtMsRef = useRef<number | null>(null);
  const accumulatedPeekSecRef = useRef<number>(0);
  const peekCountRef = useRef<number>(0);
  const lastPeekAtSecRef = useRef<number | null>(null);
  const pendingSavePayloadRef = useRef<
    (SaveSessionPayload & { peekStats?: BoothPeekStats; voice?: string; chunks?: TextChunkMeta[] }) | null
  >(null);

  const emitVuLevels = useCallback((levels: VuMeterLevels) => {
    for (const listener of vuSubscribersRef.current) {
      listener(levels);
    }
  }, []);

  const subscribeVuLevels = useCallback((cb: (levels: VuMeterLevels) => void) => {
    vuSubscribersRef.current.add(cb);
    return () => {
      vuSubscribersRef.current.delete(cb);
    };
  }, []);

  const speedPreset = useMemo(
    () => SPEED_PRESETS.find((item) => item.id === speed) ?? SPEED_PRESETS[1],
    [speed],
  );

  const progressRatio =
    speechDurationSec > 0 ? Math.max(0, Math.min(1, speechCurrentSec / speechDurationSec)) : 0;

  const resetMuteTracking = useCallback(() => {
    isMicMutedRef.current = false;
    muteKeyPressedAtMsRef.current = null;
    setIsMicMuted(false);
  }, []);

  const resetPeekTracking = useCallback(() => {
    peekStartedAtMsRef.current = null;
    accumulatedPeekSecRef.current = 0;
    peekCountRef.current = 0;
    lastPeekAtSecRef.current = null;
    setPeekCount(0);
    setPeekDurationSec(0);
  }, []);

  const setRecorderMuteState = useCallback(
    (nextMuted: boolean) => {
      if (isMicMutedRef.current === nextMuted) {
        return;
      }
      const recorder = recorderRef.current;

      if (nextMuted) {
        emitVuLevels({ rms: 0, peak: 0, clipped: false });
      }

      isMicMutedRef.current = nextMuted;
      setIsMicMuted(nextMuted);

      if (recorder) {
        const mutable = recorder as unknown as MutableRecorderLike;
        if (typeof mutable.setMuted === "function") {
          mutable.setMuted(nextMuted);
        }
      }
    },
    [emitVuLevels],
  );

  const flushActivePeekWindow = useCallback(() => {
    if (peekStartedAtMsRef.current !== null) {
      if (peekCountRef.current > 0) {
        const deltaSec = Math.max(0, (performance.now() - peekStartedAtMsRef.current) / 1000);
        accumulatedPeekSecRef.current += deltaSec;
        const total = Math.round(accumulatedPeekSecRef.current);
        setPeekDurationSec(total);
        onPeekStatsChange?.({ peekCount: peekCountRef.current, peekDurationSec: total });
      }
      peekStartedAtMsRef.current = null;
    }
  }, [onPeekStatsChange]);

  const handleToggleTextVisibility = useCallback(() => {
    if (examLockedRef.current || paragraphs.length === 0) {
      return;
    }
    const next = !isTextVisibleRef.current;
    isTextVisibleRef.current = next;
    setIsTextVisible(next);

    if (phaseRef.current === "recording") {
      if (next) {
        peekCountRef.current += 1;
        setPeekCount(peekCountRef.current);
        peekStartedAtMsRef.current = performance.now();
        const atSec = recorderRef.current
          ? recorderRef.current.getElapsedSec()
          : elapsedSecRef.current;
        lastPeekAtSecRef.current = Number(Math.max(0, atSec).toFixed(2));
        onPeekStatsChange?.({
          peekCount: peekCountRef.current,
          peekDurationSec: Math.round(accumulatedPeekSecRef.current),
        });
      } else {
        flushActivePeekWindow();
      }
    }
  }, [flushActivePeekWindow, onPeekStatsChange, paragraphs.length]);

  const handleToggleExamLock = useCallback(() => {
    const next = !examLockedRef.current;
    examLockedRef.current = next;
    setExamLocked(next);
    if (next) {
      flushActivePeekWindow();
      isTextVisibleRef.current = false;
      setIsTextVisible(false);
    }
  }, [flushActivePeekWindow]);

  useEffect(() => {
    if (phase !== "recording" || !isTextVisible || examLocked || peekCountRef.current === 0) {
      return;
    }
    if (peekStartedAtMsRef.current === null) {
      peekStartedAtMsRef.current = performance.now();
    }
    const timer = window.setInterval(() => {
      if (peekStartedAtMsRef.current !== null && peekCountRef.current > 0) {
        const liveTotal = Math.round(
          accumulatedPeekSecRef.current + (performance.now() - peekStartedAtMsRef.current) / 1000,
        );
        setPeekDurationSec(liveTotal);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [examLocked, isTextVisible, phase, peekCount]);

  const cleanupAudio = useCallback(async () => {
    startRunIdRef.current += 1;
    startingRef.current = false;
    saveAbortRef.current?.abort();
    saveAbortRef.current = null;

    unsubscribeRecorderLevelsRef.current?.();
    unsubscribeRecorderLevelsRef.current = null;

    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder) {
      await recorder.dispose().catch(() => undefined);
    }

    const playback = playbackRef.current;
    playbackRef.current = null;
    if (playback) {
      await playback.dispose().catch(() => undefined);
    }
    pendingSavePayloadRef.current = null;
    setHasPendingSaveRetry(false);
    emitVuLevels({ rms: 0, peak: 0, clipped: false });
    resetMuteTracking();
    if (!mountedRef.current) {
      onRecordingStateChangeRef.current(false);
    }
  }, [emitVuLevels, resetMuteTracking]);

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
        onRecordingStateChangeRef.current(true);
        setPhase("decoding");
        const buffer = await playback.load(ttsAudioBytes);
        if (cancelled) {
          await playback.dispose().catch(() => undefined);
          return;
        }
        lastSpeechDurationSecRef.current = buffer.duration;
        setSpeechDurationSec(buffer.duration);
        setPhase("countdown");
        setCountdown(3);
      } catch (err) {
        if (!cancelled) {
          onRecordingStateChangeRef.current(false);
          setErrorOrigin("startup");
          setErrorMessage(
            err instanceof Error && err.message
              ? formatRef.current.backendMessage(err.message)
              : messagesRef.current.booth.errors.decodeFailed,
          );
          setPhase("error");
        }
      }
    };

    void prepareAndCountdown();

    return () => {
      cancelled = true;
      startRunIdRef.current += 1;
      startingRef.current = false;
      unsubscribeRecorderLevelsRef.current?.();
      unsubscribeRecorderLevelsRef.current = null;
      const activeRecorder = recorderRef.current;
      if (activeRecorder) {
        recorderRef.current = null;
        void activeRecorder.dispose().catch(() => undefined);
      }
      if (playbackRef.current === playback) {
        playbackRef.current = null;
      }
      void playback.dispose().catch(() => undefined);
    };
  }, [ttsAudioBytes, retryNonce]);

  const startCaptureAndPlayback = useCallback(async () => {
    const playback = playbackRef.current;
    if (!playback || startingRef.current) {
      return;
    }

    const runId = ++startRunIdRef.current;
    startingRef.current = true;
    lastCommittedSecRef.current = -1;
    setIsDeviceLost(false);
    setRecordingLimitNotice(null);
    resetMuteTracking();
    resetPeekTracking();

    const recorder = new PcmRecorder();
    recorderRef.current = recorder;

    unsubscribeRecorderLevelsRef.current?.();
    unsubscribeRecorderLevelsRef.current = recorder.subscribeLevels((levels) => {
      if (!mountedRef.current || startRunIdRef.current !== runId) {
        return;
      }
      if (isMicMutedRef.current) {
        emitVuLevels({ rms: 0, peak: 0, clipped: false });
      } else {
        emitVuLevels({ rms: levels.rms, peak: levels.peak, clipped: levels.clipping });
      }
    });

    try {
      await playback.prepareContext();
      if (!mountedRef.current || startRunIdRef.current !== runId) {
        if (recorderRef.current === recorder) {
          recorderRef.current = null;
          unsubscribeRecorderLevelsRef.current?.();
          unsubscribeRecorderLevelsRef.current = null;
        }
        await recorder.dispose().catch(() => undefined);
        playback.stop();
        return;
      }

      await recorder.start(
        {
          ...micOptions,
          onDeviceLost: () => {
            if (mountedRef.current && startRunIdRef.current === runId) {
              emitVuLevels({ rms: 0, peak: 0, clipped: false });
              setIsDeviceLost(true);
            }
          },
          onMaxDurationReached: (info) => {
            if (mountedRef.current && startRunIdRef.current === runId) {
              const maxMb = Math.round(info.maxBytes / (1024 * 1024));
              const minutes = Math.max(1, Math.floor(info.durationSec / 60));
              setRecordingLimitNotice(
                interpolate(messagesRef.current.audio.recordingLimitReached, {
                  maxMb,
                  minutes,
                }),
              );
              void handleStopAndSaveRef.current?.();
            }
          },
        },
        undefined,
        playback.getAudioContext() ?? undefined,
      );

      if (!mountedRef.current || startRunIdRef.current !== runId) {
        if (recorderRef.current === recorder) {
          recorderRef.current = null;
          unsubscribeRecorderLevelsRef.current?.();
          unsubscribeRecorderLevelsRef.current = null;
        }
        await recorder.dispose().catch(() => undefined);
        playback.stop();
        return;
      }

      await playback.play(1.0, {
        onStarted: () => {
          if (mountedRef.current && startRunIdRef.current === runId) {
            recorder.markSyncStart();
          }
        },
        onProgress: (currentSec, durationSec) => {
          if (mountedRef.current && startRunIdRef.current === runId) {
            const prevSec = lastCommittedSecRef.current;
            const atEnd = durationSec > 0 && currentSec >= durationSec - 0.02;
            if (
              prevSec < 0 ||
              atEnd ||
              Math.abs(currentSec - prevSec) >= 0.08 ||
              Math.floor(currentSec) !== Math.floor(prevSec)
            ) {
              lastCommittedSecRef.current = currentSec;
              setSpeechCurrentSec(currentSec);
            }
            if (durationSec !== lastSpeechDurationSecRef.current) {
              lastSpeechDurationSecRef.current = durationSec;
              setSpeechDurationSec(durationSec);
            }
          }
        },
        onEnded: () => {
          if (mountedRef.current && startRunIdRef.current === runId) {
            if (lastSpeechDurationSecRef.current > 0) {
              lastCommittedSecRef.current = lastSpeechDurationSecRef.current;
              setSpeechCurrentSec(lastSpeechDurationSecRef.current);
            }
            setSpeechEnded(true);
          }
        },
      });

      if (!mountedRef.current || startRunIdRef.current !== runId) {
        if (recorderRef.current === recorder) {
          recorderRef.current = null;
          unsubscribeRecorderLevelsRef.current?.();
          unsubscribeRecorderLevelsRef.current = null;
        }
        await recorder.dispose().catch(() => undefined);
        playback.stop();
        return;
      }

      setPhase("recording");
      onRecordingStateChangeRef.current(true);
    } catch (err) {
      if (recorderRef.current === recorder) {
        recorderRef.current = null;
        unsubscribeRecorderLevelsRef.current?.();
        unsubscribeRecorderLevelsRef.current = null;
      }
      await recorder.dispose().catch(() => undefined);
      playback.stop();
      if (!mountedRef.current || startRunIdRef.current !== runId) {
        return;
      }
      onRecordingStateChangeRef.current(false);
      setErrorOrigin("startup");
      setErrorMessage(
        err instanceof Error && err.message
          ? formatRef.current.backendMessage(err.message)
          : messagesRef.current.booth.errors.micStartFailed,
      );
      setPhase("error");
    } finally {
      if (startRunIdRef.current === runId) {
        startingRef.current = false;
      }
    }
  }, [emitVuLevels, micOptions, resetMuteTracking, resetPeekTracking]);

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
        const nextElapsed = recorder.getElapsedSec();
        elapsedSecRef.current = nextElapsed;
        setElapsedSec(nextElapsed);
      }
    }, 100);

    return () => window.clearInterval(interval);
  }, [phase]);

  const handleStopAndSave = useCallback(async () => {
    if (
      phaseRef.current !== "recording" ||
      isStoppingRef.current ||
      isTransitioningRef.current
    ) {
      return;
    }

    isStoppingRef.current = true;
    flushActivePeekWindow();
    setPhase("saving");
    onRecordingStateChangeRef.current(true);

    try {
      const playback = playbackRef.current;
      const recorder = recorderRef.current;

      resetMuteTracking();

      playback?.stop();
      unsubscribeRecorderLevelsRef.current?.();
      unsubscribeRecorderLevelsRef.current = null;
      emitVuLevels({ rms: 0, peak: 0, clipped: false });
      const recorded = recorder ? await recorder.stop() : null;

      if (!recorded || recorded.samples.length === 0) {
        throw new Error(messagesRef.current.booth.errors.noRecordingData);
      }

      if (recorded.isSilent) {
        throw new Error(messagesRef.current.booth.errors.silentRecording);
      }

      const initialSyncOffsetMs =
        typeof recorded.recommendedSyncOffsetMs === "number" &&
        Number.isFinite(recorded.recommendedSyncOffsetMs)
          ? Math.round(recorded.recommendedSyncOffsetMs)
          : 0;

      const originalBuffer = playback?.getBuffer() ?? null;
      const originalMono = originalBuffer ? audioBufferToMono(originalBuffer) : new Float32Array(0);
      const originalSampleRate = originalBuffer ? originalBuffer.sampleRate : recorded.sampleRate;

      saveAbortRef.current?.abort();
      const saveController = new AbortController();
      saveAbortRef.current = saveController;

      let cleanWavResult: Awaited<ReturnType<typeof encodeMonoWavAsync>> | null =
        await encodeMonoWavAsync(recorded.samples, recorded.sampleRate, {
          signal: saveController.signal,
        });
      try {
        assertWavWithinSessionLimit(cleanWavResult.wavBytes);
      } catch (limitErr) {
        cleanWavResult = null;
        throw limitErr;
      }
      const cleanWavBase64 = uint8ToBase64(cleanWavResult.wavBytes);
      cleanWavResult = null;

      let mixResult: Awaited<ReturnType<typeof mixAndEncodeWavAsync>> | null =
        await mixAndEncodeWavAsync(
          originalMono,
          originalSampleRate,
          recorded.samples,
          recorded.sampleRate,
          {
            originalGain: defaultOriginalGain,
            translationGain: defaultTranslationGain,
            syncOffsetMs: initialSyncOffsetMs,
            normalize: true,
            stereoSplit: false,
          },
          { signal: saveController.signal },
        );
      try {
        assertWavWithinSessionLimit(mixResult.wavBytes);
      } catch (limitErr) {
        mixResult = null;
        throw limitErr;
      }
      const mixDurationSec = mixResult.durationSec;
      const mixWavBase64 = uint8ToBase64(mixResult.wavBytes);
      mixResult = null;

      if (saveAbortRef.current === saveController) {
        saveAbortRef.current = null;
      }

      if (!mountedRef.current || saveController.signal.aborted) {
        isStoppingRef.current = false;
        return;
      }

      const resolvedTitle =
        sourceTitle.trim().length > 0 ? sourceTitle.trim() : generateFallbackTitle(sourceText);

      const payload: SaveSessionPayload & {
        peekStats?: BoothPeekStats;
        voice?: string;
        chunks?: TextChunkMeta[];
      } = {
        sourceTitle: resolvedTitle,
        sourceText,
        language,
        speed,
        tone:
          isExternalAudio || isEdgeAudio
            ? ""
            : (resolveTonePresetId(toneLabel) ?? toneLabel),
        engineUsed: ttsResult.engineUsed,
        ttsAudioPath: ttsResult.audioPath,
        cleanWavBase64,
        mixWavBase64,
        originalGain: defaultOriginalGain,
        translationGain: defaultTranslationGain,
        syncOffsetMs: initialSyncOffsetMs,
        normalize: true,
        stereoSplit: false,
        durationSec: Math.max(recorded.durationSec, mixDurationSec),
        peekStats: {
          peekCount: peekCountRef.current,
          totalPeekDurationSec: Number(accumulatedPeekSecRef.current.toFixed(2)),
          lastPeekAtSec: lastPeekAtSecRef.current,
        },
        ...(voice ? { voice } : {}),
        ...(ttsResult.chunks.length > 0 ? { chunks: ttsResult.chunks } : {}),
      };

      pendingSavePayloadRef.current = payload;
      setHasPendingSaveRetry(true);

      if (!mountedRef.current) {
        isStoppingRef.current = false;
        return;
      }

      const saved = await saveSession(payload);
      pendingSavePayloadRef.current = null;
      setHasPendingSaveRetry(false);

      await playback?.dispose().catch(() => undefined);
      playbackRef.current = null;
      recorderRef.current = null;
      onRecordingStateChangeRef.current(false);

      if (mountedRef.current) {
        onSessionSaved(saved);
      }
    } catch (err) {
      isStoppingRef.current = false;
      onRecordingStateChangeRef.current(false);
      if (
        (err instanceof Error && err.name === "AbortError") ||
        !mountedRef.current
      ) {
        return;
      }
      setErrorOrigin("saving");
      setErrorMessage(
        err instanceof Error && err.message
          ? formatRef.current.backendMessage(err.message)
          : messagesRef.current.booth.errors.saveFailed,
      );
      setPhase("error");
    }
  }, [
    defaultOriginalGain,
    defaultTranslationGain,
    emitVuLevels,
    flushActivePeekWindow,
    isEdgeAudio,
    isExternalAudio,
    language,
    onSessionSaved,
    resetMuteTracking,
    sourceText,
    sourceTitle,
    speed,
    toneLabel,
    ttsResult.audioPath,
    ttsResult.chunks,
    ttsResult.engineUsed,
    voice,
  ]);
  handleStopAndSaveRef.current = handleStopAndSave;

  const handleRetrySave = useCallback(async () => {
    const payload = pendingSavePayloadRef.current;
    if (!payload || isStoppingRef.current || isTransitioningRef.current) {
      return;
    }

    isStoppingRef.current = true;
    setErrorMessage(null);
    setPhase("saving");
    onRecordingStateChangeRef.current(true);

    try {
      const saved = await saveSession(payload);
      pendingSavePayloadRef.current = null;
      setHasPendingSaveRetry(false);

      await playbackRef.current?.dispose().catch(() => undefined);
      playbackRef.current = null;
      recorderRef.current = null;
      onRecordingStateChangeRef.current(false);

      if (mountedRef.current) {
        onSessionSaved(saved);
      }
    } catch (err) {
      isStoppingRef.current = false;
      onRecordingStateChangeRef.current(false);
      if (mountedRef.current) {
        setErrorOrigin("saving");
        setErrorMessage(
          err instanceof Error && err.message
            ? formatRef.current.backendMessage(err.message)
            : messagesRef.current.booth.errors.saveFailed,
        );
        setPhase("error");
      }
    }
  }, [onSessionSaved]);

  useEffect(() => {
    if (confirmAction !== null) {
      confirmOriginRef.current = confirmAction;
      cancelConfirmBtnRef.current?.focus();
    }
  }, [confirmAction]);

  useEffect(() => {
    if (isSimple && confirmAction === "restart") {
      setConfirmAction(null);
    }
  }, [isSimple, confirmAction]);

  const dismissConfirmAction = useCallback(() => {
    const origin = confirmOriginRef.current;
    confirmOriginRef.current = null;
    setConfirmAction(null);
    if (origin === "exit") {
      exitConfirmBtnRef.current?.focus();
    } else if (origin === "restart") {
      restartConfirmBtnRef.current?.focus();
    }
  }, []);

  const handleCancelBooth = useCallback(async () => {
    if (isTransitioningRef.current || isStoppingRef.current) {
      return;
    }
    isTransitioningRef.current = true;
    confirmOriginRef.current = null;
    setConfirmAction(null);
    try {
      flushActivePeekWindow();
      await cleanupAudio();
      onRecordingStateChangeRef.current(false);
      onBackToSetup();
    } finally {
      isTransitioningRef.current = false;
    }
  }, [cleanupAudio, flushActivePeekWindow, onBackToSetup]);

  useEffect(() => {
    const isEditableElement = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      const tagName = el?.tagName ?? "";
      if (tagName === "INPUT") {
        const inputType = (el as HTMLInputElement).type?.toLowerCase() ?? "";
        if (
          inputType === "range" ||
          inputType === "button" ||
          inputType === "checkbox" ||
          inputType === "radio"
        ) {
          return false;
        }
        return true;
      }
      return (
        tagName === "TEXTAREA" ||
        tagName === "SELECT" ||
        Boolean(el?.isContentEditable)
      );
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }

      if (isModalOpen) {
        return;
      }

      if (isEditableElement(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      const tagName = (event.target as HTMLElement | null)?.tagName ?? "";

      if ((event.key === "t" || event.key === "T") && phase === "recording") {
        if (!examLocked && paragraphs.length > 0) {
          event.preventDefault();
          handleToggleTextVisibility();
        }
      } else if ((event.key === "m" || event.key === "M") && phase === "recording") {
        event.preventDefault();
        if (event.repeat) {
          return;
        }
        if (!isMicMutedRef.current) {
          muteKeyPressedAtMsRef.current = performance.now();
          setRecorderMuteState(true);
        } else {
          muteKeyPressedAtMsRef.current = null;
          setRecorderMuteState(false);
        }
      } else if (event.code === "Space" && phase === "recording" && speechEnded && tagName !== "BUTTON") {
        event.preventDefault();
        void handleStopAndSave();
      } else if (event.key === "Escape" && phase === "recording" && confirmAction !== null) {
        event.preventDefault();
        dismissConfirmAction();
      } else if (
        event.key === "Escape" &&
        (phase === "countdown" ||
          (phase === "error" && !(errorOrigin === "saving" && hasPendingSaveRetry)))
      ) {
        event.preventDefault();
        void handleCancelBooth();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "m" && event.key !== "M") {
        return;
      }
      if (phase !== "recording" || muteKeyPressedAtMsRef.current === null) {
        return;
      }
      const heldDurationMs = performance.now() - muteKeyPressedAtMsRef.current;
      muteKeyPressedAtMsRef.current = null;
      if (heldDurationMs >= PUSH_TO_MUTE_HOLD_MS && isMicMutedRef.current) {
        setRecorderMuteState(false);
      }
    };

    const handleWindowBlur = () => {
      if (muteKeyPressedAtMsRef.current !== null && isMicMutedRef.current) {
        muteKeyPressedAtMsRef.current = null;
        setRecorderMuteState(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [
    confirmAction,
    dismissConfirmAction,
    errorOrigin,
    examLocked,
    handleCancelBooth,
    handleStopAndSave,
    handleToggleTextVisibility,
    hasPendingSaveRetry,
    isModalOpen,
    paragraphs.length,
    phase,
    setRecorderMuteState,
    speechEnded,
  ]);

  const handleSpeakerVolumeChange = (nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, nextVolume));
    setSpeakerVolume(clamped);
    speakerVolumeRef.current = clamped;
    playbackRef.current?.setVolume(clamped);
  };

  const handleRestartBooth = async () => {
    if (isTransitioningRef.current || isStoppingRef.current) {
      return;
    }
    isTransitioningRef.current = true;
    confirmOriginRef.current = null;
    try {
      const playback = playbackRef.current;
      const recorder = recorderRef.current;
      recorderRef.current = null;
      unsubscribeRecorderLevelsRef.current?.();
      unsubscribeRecorderLevelsRef.current = null;

      startRunIdRef.current += 1;
      startingRef.current = false;
      isStoppingRef.current = false;
      lastCommittedSecRef.current = -1;
      pendingSavePayloadRef.current = null;
      setHasPendingSaveRetry(false);
      setConfirmAction(null);
      resetMuteTracking();
      resetPeekTracking();

      const nextVisible = !initialHideText && !examLockedRef.current && !blindMode && paragraphs.length > 0;
      isTextVisibleRef.current = nextVisible;
      setIsTextVisible(nextVisible);

      playback?.stop();
      if (recorder) {
        await recorder.dispose().catch(() => undefined);
      }

      if (!mountedRef.current) {
        isStoppingRef.current = false;
        return;
      }

      setErrorMessage(null);
      setIsDeviceLost(false);
      elapsedSecRef.current = 0;
      setElapsedSec(0);
      setSpeechCurrentSec(0);
      setSpeechEnded(false);
      emitVuLevels({ rms: 0, peak: 0, clipped: false });

      if (playback && playback.getBuffer()) {
        playback.setVolume(speakerVolumeRef.current);
        onRecordingStateChangeRef.current(true);
        setCountdown(3);
        setPhase("countdown");
        return;
      }

      await cleanupAudio();
      if (!mountedRef.current) {
        isStoppingRef.current = false;
        return;
      }
      onRecordingStateChangeRef.current(true);
      setCountdown(3);
      setPhase("decoding");
      setRetryNonce((prev) => prev + 1);
    } finally {
      isTransitioningRef.current = false;
    }
  };

  const handleRetryBooth = async () => {
    if (isTransitioningRef.current || isStoppingRef.current) {
      return;
    }
    isTransitioningRef.current = true;
    confirmOriginRef.current = null;
    try {
      startingRef.current = false;
      isStoppingRef.current = false;
      lastCommittedSecRef.current = -1;
      resetMuteTracking();
      resetPeekTracking();
      const nextVisible = !initialHideText && !examLockedRef.current && !blindMode && paragraphs.length > 0;
      isTextVisibleRef.current = nextVisible;
      setIsTextVisible(nextVisible);
      await cleanupAudio();
      if (!mountedRef.current) {
        isStoppingRef.current = false;
        return;
      }
      setErrorMessage(null);
      setIsDeviceLost(false);
      elapsedSecRef.current = 0;
      setElapsedSec(0);
      setSpeechCurrentSec(0);
      setSpeechEnded(false);
      setConfirmAction(null);
      emitVuLevels({ rms: 0, peak: 0, clipped: false });
      onRecordingStateChangeRef.current(true);
      setCountdown(3);
      setPhase("decoding");
      setRetryNonce((prev) => prev + 1);
    } finally {
      isTransitioningRef.current = false;
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-3">
          {phase !== "recording" && phase !== "saving" && (
            <button
              type="button"
              onClick={handleCancelBooth}
              className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-subtle bg-surface-card px-3 py-1.5 text-xs font-medium text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.booth.backToSetup}
            </button>
          )}
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-ink-primary">
              {sourceTitle.trim() || messages.booth.defaultSessionTitle}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-xs text-ink-muted">
              <span>
                {language === "tr-en"
                  ? messages.common.directions.trEn
                  : messages.common.directions.enTr}
              </span>
              {!isSimple && !isExternalAudio && (
                <>
                  <span>·</span>
                  <span className="tabular-nums">
                    {isDetailed
                      ? `${messages.speeds[speedPreset.id].label} (${format.wpm(speedPreset.targetWpm)})`
                      : messages.speeds[speedPreset.id].label}
                  </span>
                </>
              )}
              {isDetailed && (
                <>
                  <span>·</span>
                  <span>{formatEngineLabel(ttsResult.engineUsed, messages.common.engines)}</span>
                </>
              )}
              {isDetailed && !isExternalAudio && !isEdgeAudio && toneLabel.trim().length > 0 && (
                <>
                  <span>·</span>
                  <span>{resolveToneLabel(toneLabel, lang)}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isSimple && (phase === "recording" || phase === "countdown") && paragraphs.length > 0 && (
            <button
              type="button"
              onClick={handleToggleExamLock}
              aria-pressed={examLocked}
              className={`studio-btn inline-flex items-center gap-1.5 rounded-[10px] border px-3 py-1.5 text-xs font-medium ${
                examLocked
                  ? "border-studio-crimson-border bg-studio-crimson-soft text-studio-crimson"
                  : "border-line-default bg-surface-card text-ink-secondary hover:border-line-strong hover:text-ink-primary"
              }`}
            >
              {examLocked ? (
                <>
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  {messages.booth.examLockOn}
                </>
              ) : (
                <>
                  <LockOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  {messages.booth.examLock}
                </>
              )}
            </button>
          )}

          {(phase === "recording" || phase === "countdown") && (
            <div className="inline-flex items-center gap-2 rounded-[10px] border border-line-subtle bg-surface-card px-3 py-1.5">
              {speakerVolume === 0 ? (
                <VolumeX className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
              )}
              <label
                htmlFor="booth-speaker-volume"
                className="whitespace-nowrap text-[11px] font-medium text-ink-secondary"
              >
                {messages.booth.speakerVolume}
              </label>
              <input
                id="booth-speaker-volume"
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round(speakerVolume * 100)}
                onChange={(event) => handleSpeakerVolumeChange(Number(event.target.value) / 100)}
                aria-valuetext={format.percentAria(Math.round(speakerVolume * 100))}
                style={
                  {
                    "--range-progress": `${Math.round(speakerVolume * 100)}%`,
                  } as CSSProperties
                }
                className="studio-range studio-range-amber w-24 sm:w-28"
              />
              <span className="w-9 text-right font-mono text-[11px] font-semibold tabular-nums text-accent-amber">
                {format.percent(Math.round(speakerVolume * 100))}
              </span>
            </div>
          )}

          {phase === "recording" && (
            <span
              className={`inline-flex items-center gap-2 rounded-[10px] border px-3 py-1.5 font-mono text-xs font-semibold ${
                isMicMuted
                  ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                  : "border-studio-crimson-border bg-studio-crimson-soft text-ink-primary"
              }`}
            >
              {isMicMuted ? (
                <MicOff className="h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
              ) : (
                <span className="rec-dot-pulse h-2 w-2 rounded-full bg-studio-crimson" />
              )}
              {isMicMuted ? messages.booth.statusMuted : messages.booth.statusRecording}
            </span>
          )}

          {phase === "countdown" && (
            <span className="inline-flex items-center gap-2 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-1.5 font-mono text-xs font-semibold text-accent-amber">
              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.booth.statusStarting}
            </span>
          )}
        </div>
      </div>

      {fallbackNotice.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-2.5 rounded-xl border border-accent-amber-border bg-accent-amber-soft px-4 py-2.5 text-xs text-ink-primary"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-accent-amber"
            aria-hidden="true"
          />
          <span>{fallbackNotice}</span>
        </div>
      )}

      {recordingLimitNotice && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-2.5 rounded-xl border border-accent-amber-border bg-accent-amber-soft px-4 py-2.5 text-xs text-ink-primary"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-accent-amber"
            aria-hidden="true"
          />
          <span>{recordingLimitNotice}</span>
        </div>
      )}

      {isDeviceLost && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-studio-crimson-border bg-studio-crimson-soft px-4 py-2.5 text-xs text-ink-primary"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-studio-crimson"
            aria-hidden="true"
          />
          <span>{messages.booth.deviceLostWarning}</span>
        </div>
      )}

      {phase === "decoding" && (
        <section
          role="status"
          aria-live="polite"
          className="studio-card studio-view-enter flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"
        >
          <Loader2 className="h-8 w-8 animate-spin text-accent-amber" aria-hidden="true" />
          <p className="text-sm font-medium text-ink-primary">{messages.booth.loadingAudio}</p>
        </section>
      )}

      {phase === "countdown" && (
        <section className="studio-card studio-view-enter flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
          <span className="font-mono text-xs uppercase tracking-[0.2em] text-ink-muted">
            {messages.booth.readyWearHeadphones}
          </span>
          <div
            aria-live="polite"
            aria-atomic="true"
            className="flex h-28 w-28 items-center justify-center rounded-full border-2 border-accent-amber-border bg-accent-amber-soft font-mono text-6xl font-bold tabular-nums text-accent-amber"
          >
            {countdown > 0 ? countdown : "…"}
          </div>
          <p className="text-sm text-ink-secondary">
            {countdown > 0 ? messages.booth.countdownDesc : messages.booth.startingRecording}
          </p>
          <button
            type="button"
            onClick={handleCancelBooth}
            className="studio-btn mt-2 inline-flex items-center gap-2 rounded-lg border border-line-default bg-surface-raised px-4 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary"
          >
            {messages.booth.cancel}
            <kbd className="studio-kbd">Esc</kbd>
          </button>
        </section>
      )}

      {phase === "error" && (
        <section
          role="alert"
          className="studio-card studio-view-enter space-y-4 border-studio-crimson-border p-6"
        >
          <p className="text-sm font-semibold text-studio-crimson">
            {errorOrigin === "saving"
              ? messages.booth.saveFailedTitle
              : messages.booth.startFailedTitle}
          </p>
          <p className="text-sm text-ink-secondary">{errorMessage}</p>
          <div className="flex flex-wrap items-center gap-2.5">
            {errorOrigin === "saving" && hasPendingSaveRetry && (
              <button
                type="button"
                onClick={() => void handleRetrySave()}
                className="studio-btn inline-flex items-center gap-2 rounded-[10px] bg-accent-amber px-4 py-2 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {messages.booth.retrySave}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleRetryBooth()}
              className={`studio-btn inline-flex items-center gap-2 rounded-[10px] px-4 py-2 text-xs font-semibold ${
                errorOrigin === "saving" && hasPendingSaveRetry
                  ? "border border-line-default bg-surface-raised text-ink-primary hover:border-line-strong"
                  : "bg-accent-amber text-ink-on-accent hover:bg-accent-amber-hover"
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {errorOrigin === "saving" && hasPendingSaveRetry
                ? messages.booth.retryFromStart
                : messages.common.retry}
            </button>
            <button
              type="button"
              onClick={handleCancelBooth}
              className="studio-btn inline-flex items-center gap-2 rounded-[10px] border border-line-default bg-surface-raised px-4 py-2 text-xs font-medium text-ink-primary hover:border-line-strong"
            >
              {messages.booth.backToSetup}
              {!(errorOrigin === "saving" && hasPendingSaveRetry) && (
                <kbd className="studio-kbd">Esc</kbd>
              )}
            </button>
          </div>
        </section>
      )}

      {phase === "saving" && (
        <section
          role="status"
          aria-live="polite"
          className="studio-card studio-view-enter flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"
        >
          <Loader2 className="h-8 w-8 animate-spin text-studio-emerald" aria-hidden="true" />
          <p className="text-base font-semibold text-ink-primary">{messages.booth.savingTitle}</p>
          <p className="text-xs text-ink-muted">{messages.booth.savingDesc}</p>
        </section>
      )}

      {phase === "recording" && (
        <div className="studio-view-enter flex flex-col gap-3.5">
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
                  {messages.booth.speechEndedTitle}
                </p>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  {messages.booth.speechEndedDesc}
                </p>
              </div>
            </div>
          )}

          <section className="studio-card space-y-3.5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div
                  className={`flex h-11 w-11 items-center justify-center rounded-xl border ${
                    isMicMuted
                      ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                      : "border-studio-crimson-border bg-studio-crimson-soft text-studio-crimson"
                  }`}
                >
                  {isMicMuted ? (
                    <MicOff className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Mic className="h-5 w-5" aria-hidden="true" />
                  )}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                      {messages.booth.recordingDuration}
                    </span>
                    {!isSimple && paragraphs.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-surface-input px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-muted">
                        <Eye className="h-2.5 w-2.5" aria-hidden="true" />
                        {t(messages.booth.peeksLabel, { count: peekCount })}
                        {peekCount > 0 && peekDurationSec > 0
                          ? ` (${format.secondsShort(peekDurationSec)})`
                          : ""}
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-3xl font-semibold tabular-nums text-ink-primary">
                    {formatClock(elapsedSec)}
                  </span>
                </div>
              </div>

              <div className="flex flex-col items-end gap-2">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setRecorderMuteState(!isMicMuted)}
                    aria-pressed={isMicMuted}
                    title={messages.booth.coughMuteTitle}
                    className={`studio-btn inline-flex items-center gap-2 rounded-[10px] border px-3.5 py-2.5 text-xs font-semibold ${
                      isMicMuted
                        ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                        : "border-line-subtle bg-surface-raised text-ink-primary hover:border-line-default"
                    }`}
                  >
                    {isMicMuted ? (
                      <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Mic className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
                    )}
                    <span>
                      {isMicMuted ? messages.booth.coughMuteActive : messages.booth.coughMute}
                    </span>
                    <kbd className="studio-kbd">M</kbd>
                  </button>

                  <button
                    ref={exitConfirmBtnRef}
                    type="button"
                    onClick={() => setConfirmAction(confirmAction === "exit" ? null : "exit")}
                    aria-expanded={confirmAction === "exit"}
                    aria-controls={confirmBannerId}
                    className={`studio-btn inline-flex items-center gap-1.5 rounded-[10px] border px-3 py-2.5 text-xs font-medium ${
                      confirmAction === "exit"
                        ? "border-studio-crimson-border bg-studio-crimson-soft text-studio-crimson"
                        : "border-line-subtle bg-surface-raised text-ink-secondary hover:border-line-default hover:text-ink-primary"
                    }`}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    {messages.booth.backToSetup}
                  </button>

                  {!isSimple && (
                    <button
                      ref={restartConfirmBtnRef}
                      type="button"
                      onClick={() => setConfirmAction(confirmAction === "restart" ? null : "restart")}
                      aria-expanded={confirmAction === "restart"}
                      aria-controls={confirmBannerId}
                      className={`studio-btn inline-flex items-center gap-1.5 rounded-[10px] border px-3 py-2.5 text-xs font-medium ${
                        confirmAction === "restart"
                          ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                          : "border-line-subtle bg-surface-raised text-ink-secondary hover:border-line-default hover:text-ink-primary"
                      }`}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      {messages.booth.restart}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleStopAndSave()}
                    title={!speechEnded ? messages.booth.stopSpaceHint : undefined}
                    className={`studio-btn inline-flex shrink-0 items-center gap-2.5 rounded-[10px] px-5 py-3 text-sm font-semibold ${
                      speechEnded
                        ? "bg-accent-amber text-ink-on-accent hover:bg-accent-amber-hover"
                        : "bg-studio-crimson-fill text-ink-on-crimson hover:bg-studio-crimson-fill-hover"
                    }`}
                  >
                    <Square className="h-4 w-4 fill-current" aria-hidden="true" />
                    {messages.booth.stopAndSave}
                    {speechEnded && <kbd className="studio-kbd-on-accent">Space</kbd>}
                  </button>
                </div>

                {!isSimple && !speechEnded && (
                  <span className="text-[11px] text-ink-muted">{messages.booth.controlsHint}</span>
                )}
              </div>
            </div>

            {confirmAction !== null && (
              <div
                id={confirmBannerId}
                role="group"
                aria-label={
                  confirmAction === "restart"
                    ? messages.booth.confirmRestartAria
                    : messages.booth.confirmExitAria
                }
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
                  confirmAction === "restart"
                    ? "border-accent-amber-border bg-accent-amber-soft"
                    : "border-studio-crimson-border bg-studio-crimson-soft"
                }`}
              >
                <span className="font-medium text-ink-primary">
                  {confirmAction === "restart"
                    ? messages.booth.confirmRestartPrompt
                    : messages.booth.confirmExitPrompt}
                </span>
                <div className="flex items-center gap-2">
                  {confirmAction === "restart" ? (
                    <button
                      type="button"
                      onClick={() => void handleRestartBooth()}
                      className="studio-btn rounded-lg bg-accent-amber px-3 py-1.5 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
                    >
                      {messages.booth.confirmRestartBtn}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleCancelBooth()}
                      className="studio-btn rounded-lg border border-studio-crimson-border bg-studio-crimson-fill px-3 py-1.5 text-xs font-semibold text-ink-on-crimson hover:bg-studio-crimson-fill-hover"
                    >
                      {messages.booth.confirmExitBtn}
                    </button>
                  )}
                  <button
                    ref={cancelConfirmBtnRef}
                    type="button"
                    onClick={dismissConfirmAction}
                    className="studio-btn rounded-lg border border-line-default bg-surface-card px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                  >
                    {messages.common.dismiss}
                    <kbd className="studio-kbd ml-1.5">Esc</kbd>
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5 border-t border-line-subtle pt-3">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-ink-secondary">
                  <Volume2 className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                  {messages.booth.originalProgressLabel}
                </span>
                <span className="font-mono tabular-nums text-ink-secondary">
                  {speechEnded
                    ? t(messages.booth.completedWithTime, {
                        time: formatClock(speechDurationSec),
                      })
                    : `${formatClock(speechCurrentSec)} / ${formatClock(speechDurationSec)}`}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={messages.booth.originalProgressAria}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round((speechEnded ? 1 : progressRatio) * 100)}
                className="h-2 w-full overflow-hidden rounded-full bg-surface-input"
              >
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

            <div className="border-t border-line-subtle pt-3">
              <VuMeter
                subscribeLevels={subscribeVuLevels}
                label={
                  isMicMuted
                    ? messages.booth.micInputMutedLabel
                    : messages.booth.micInputLabel
                }
                isActive={!isMicMuted}
                compact
              />
            </div>
          </section>

          <HiddenTextPanel
            paragraphs={paragraphs}
            isVisible={isTextVisible}
            isPlaying={!speechEnded}
            onToggle={handleToggleTextVisibility}
            currentSec={speechCurrentSec}
            durationSec={speechDurationSec}
            chunks={ttsResult.chunks}
            sourceTitle={sourceTitle}
            sourceText={sourceText}
            examLocked={examLocked}
            blindMode={blindMode}
            peekCount={peekCount}
            peekDurationSec={peekDurationSec}
            boothNotes={boothNotes}
            onBoothNotesChange={onBoothNotesChange}
            glossaryItems={glossaryItems}
            onGlossaryChange={onGlossaryChange}
            uiMode={uiMode}
          />
        </div>
      )}
    </div>
  );
}
