import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import {
  AlertTriangle,
  Check,
  ClipboardCheck,
  Download,
  Eye,
  FileAudio,
  Flag,
  FolderOpen,
  Gauge,
  Loader2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Sliders,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { mixAndEncodeWavAsync } from "../audio/mixer";
import { encodeMixToMp3Async, encodeMonoMp3Base64Async } from "../audio/mp3Encoder";
import { DualTrackPreview, MIN_LOOP_SPAN_SEC } from "../audio/syncPlayer";
import type { PreviewMonitorMode } from "../audio/syncPlayer";
import {
  buildTextTimeline,
  resolveTextSyncPosition,
  splitParagraphs,
} from "../audio/textProgress";
import {
  openPathInExplorer,
  readBinaryFile,
  saveSessionMixSettings,
  saveSessionMp3,
  updateSessionMix,
} from "../lib/tauriApi";
import { SPEED_PRESETS } from "../types/app";
import type { MixSettings, SessionMetadata, UiMode } from "../types/app";
import { SlidingThumb } from "./SlidingIndicator";

export type ErrorMarkerCategory =
  | "omission"
  | "number"
  | "terminology"
  | "filler"
  | "decalage";

export interface SessionErrorMarker {
  id: string;
  timeSec: number;
  category: ErrorMarkerCategory;
  note: string;
}

export type RubricCriterionKey =
  | "meaning"
  | "fluency"
  | "terminology"
  | "diction"
  | "numbers";

export type SessionRubricScores = Record<RubricCriterionKey, number>;

export interface MixStudioProps {
  session: SessionMetadata;
  defaultOriginalGain?: number;
  defaultTranslationGain?: number;
  isModalOpen?: boolean;
  onReloadSessions?: () => Promise<SessionMetadata[]>;
  onSessionUpdated: (updated: SessionMetadata) => void;
  onRetryWithSameText: (session: SessionMetadata) => void;
  onUnsavedChange?: (hasUnsaved: boolean) => void;
  onExportBusyChange?: (busy: boolean) => void;
  onMarkersChange?: (markers: SessionErrorMarker[]) => void;
  onRubricChange?: (scores: SessionRubricScores) => void;
  uiMode?: UiMode;
}

type PlaybackSpeedOption = 0.75 | 1 | 1.25 | 1.5;

const PLAYBACK_SPEED_OPTIONS: readonly PlaybackSpeedOption[] = [0.75, 1, 1.25, 1.5];

const ERROR_MARKER_META: ReadonlyArray<{
  id: ErrorMarkerCategory;
  label: string;
  shortLabel: string;
  pillClass: string;
  pinColor: string;
}> = [
  {
    id: "omission",
    label: "Atlama / Omission",
    shortLabel: "Atlama",
    pillClass: "border-studio-crimson-border bg-studio-crimson-soft text-studio-crimson",
    pinColor: "var(--color-studio-crimson)",
  },
  {
    id: "number",
    label: "Sayı",
    shortLabel: "Sayı",
    pillClass: "border-accent-amber-border bg-accent-amber-soft text-accent-amber",
    pinColor: "var(--color-accent-amber)",
  },
  {
    id: "terminology",
    label: "Terminoloji",
    shortLabel: "Terim",
    pillClass: "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald",
    pinColor: "var(--color-studio-emerald)",
  },
  {
    id: "filler",
    label: "Dolgu Ses",
    shortLabel: "Dolgu",
    pillClass: "border-line-strong bg-surface-raised text-ink-secondary",
    pinColor: "var(--color-ink-secondary)",
  },
  {
    id: "decalage",
    label: "Décalage",
    shortLabel: "Décalage",
    pillClass: "border-accent-amber-border bg-surface-card text-accent-amber",
    pinColor: "var(--color-ink-primary)",
  },
];

const RUBRIC_CRITERIA: ReadonlyArray<{
  key: RubricCriterionKey;
  label: string;
  hint: string;
}> = [
  { key: "meaning", label: "Anlam", hint: "Kaynak mesajın bütünlüğü ve doğruluğu" },
  { key: "fluency", label: "Akıcılık", hint: "Kesintisiz ritim ve doğal sözdizimi" },
  { key: "terminology", label: "Terminoloji", hint: "Alan terimleri ve tutarlı karşılıklar" },
  { key: "diction", label: "Diksiyon", hint: "Net telaffuz, vurgu ve ses kontrolü" },
  { key: "numbers", label: "Sayılar", hint: "Rakam, yüzde, tarih ve özel isim aktarımı" },
];

const EMPTY_RUBRIC: SessionRubricScores = {
  meaning: 0,
  fluency: 0,
  terminology: 0,
  diction: 0,
  numbers: 0,
};

function clampRubricScore(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(5, Math.round(value)));
}

function readStoredMarkers(sessionId: string): SessionErrorMarker[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(`kabin.markers.v1.${sessionId}`);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    const validCategories = new Set<string>(ERROR_MARKER_META.map((m) => m.id));
    const sanitized: SessionErrorMarker[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const candidate = item as Partial<SessionErrorMarker>;
      if (
        typeof candidate.id !== "string" ||
        typeof candidate.timeSec !== "number" ||
        !Number.isFinite(candidate.timeSec) ||
        typeof candidate.category !== "string" ||
        !validCategories.has(candidate.category)
      ) {
        continue;
      }
      sanitized.push({
        id: candidate.id,
        timeSec: Math.max(0, candidate.timeSec),
        category: candidate.category as ErrorMarkerCategory,
        note: typeof candidate.note === "string" ? candidate.note : "",
      });
    }
    return sanitized.sort((a, b) => a.timeSec - b.timeSec);
  } catch {
    return [];
  }
}

function writeStoredMarkers(sessionId: string, markers: SessionErrorMarker[]): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(`kabin.markers.v1.${sessionId}`, JSON.stringify(markers));
  } catch {
  }
}

function readStoredRubric(sessionId: string): SessionRubricScores {
  if (typeof window === "undefined") {
    return { ...EMPTY_RUBRIC };
  }
  try {
    const raw = window.localStorage.getItem(`kabin.rubric.v1.${sessionId}`);
    if (!raw) {
      return { ...EMPTY_RUBRIC };
    }
    const parsed = JSON.parse(raw) as Partial<SessionRubricScores>;
    return {
      meaning: clampRubricScore(parsed.meaning),
      fluency: clampRubricScore(parsed.fluency),
      terminology: clampRubricScore(parsed.terminology),
      diction: clampRubricScore(parsed.diction),
      numbers: clampRubricScore(parsed.numbers),
    };
  } catch {
    return { ...EMPTY_RUBRIC };
  }
}

function writeStoredRubric(sessionId: string, scores: SessionRubricScores): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(`kabin.rubric.v1.${sessionId}`, JSON.stringify(scores));
  } catch {
  }
}

function extractMixSettings(source: MixSettings): MixSettings {
  return {
    originalGain: source.originalGain,
    translationGain: source.translationGain,
    syncOffsetMs: source.syncOffsetMs,
    normalize: source.normalize,
    stereoSplit: source.stereoSplit,
  };
}

function mixSettingsEqual(a: MixSettings, b: MixSettings): boolean {
  return (
    Math.round(a.originalGain * 100) === Math.round(b.originalGain * 100) &&
    Math.round(a.translationGain * 100) === Math.round(b.translationGain * 100) &&
    a.syncOffsetMs === b.syncOffsetMs &&
    a.normalize === b.normalize &&
    a.stereoSplit === b.stereoSplit
  );
}

function readStoredWavBaseline(session: SessionMetadata): MixSettings {
  const fallback = extractMixSettings(session);
  if (typeof window === "undefined") {
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(`kabin.wavSaved.v1.${session.id}`);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<MixSettings>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.originalGain !== "number" ||
      !Number.isFinite(parsed.originalGain) ||
      typeof parsed.translationGain !== "number" ||
      !Number.isFinite(parsed.translationGain) ||
      typeof parsed.syncOffsetMs !== "number" ||
      !Number.isFinite(parsed.syncOffsetMs) ||
      typeof parsed.normalize !== "boolean" ||
      typeof parsed.stereoSplit !== "boolean"
    ) {
      return fallback;
    }
    return {
      originalGain: parsed.originalGain,
      translationGain: parsed.translationGain,
      syncOffsetMs: parsed.syncOffsetMs,
      normalize: parsed.normalize,
      stereoSplit: parsed.stereoSplit,
    };
  } catch {
    return fallback;
  }
}

function writeStoredWavBaseline(sessionId: string, baseline: MixSettings | null): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const key = `kabin.wavSaved.v1.${sessionId}`;
    if (baseline === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(baseline));
    }
  } catch {
  }
}

function formatEngineLabel(engineId: string): string {
  const normalized = engineId.trim().toLowerCase();
  if (normalized === "external") {
    return "Harici Ses";
  }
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

function formatWpmTr(wpmLabel: string): string {
  return wpmLabel.replace(/WPM/i, "kelime/dk");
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
  onReloadSessions,
  onSessionUpdated,
  onRetryWithSameText,
  onUnsavedChange,
  onExportBusyChange,
  onMarkersChange,
  onRubricChange,
  uiMode = "detailed",
}: MixStudioProps) {
  const isSimple = uiMode === "simple";
  const isDetailed = uiMode === "detailed";
  const [mixSettings, setMixSettings] = useState<MixSettings>(() => extractMixSettings(session));
  const [draftSyncOffsetMs, setDraftSyncOffsetMs] = useState<number>(session.syncOffsetMs);
  const [wavSavedSettings, setWavSavedSettings] = useState<MixSettings>(() =>
    readStoredWavBaseline(session),
  );

  const [reloadState, setReloadState] = useState<{ sessionId: string; nonce: number }>({
    sessionId: session.id,
    nonce: 0,
  });
  const reloadNonce = reloadState.sessionId === session.id ? reloadState.nonce : 0;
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
  const [playbackRate, setPlaybackRate] = useState<PlaybackSpeedOption>(1);

  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);

  const [markers, setMarkers] = useState<SessionErrorMarker[]>(() => readStoredMarkers(session.id));
  const [markerNoteDraft, setMarkerNoteDraft] = useState("");
  const [rubricScores, setRubricScores] = useState<SessionRubricScores>(() =>
    readStoredRubric(session.id),
  );

  const [isExportingWav, setIsExportingWav] = useState(false);
  const [exportingMp3Target, setExportingMp3Target] = useState<"mix.mp3" | "clean.mp3" | null>(null);
  const [exportNotice, setExportNotice] = useState<{ fileName: string; detail: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const previewRef = useRef<DualTrackPreview | null>(null);
  const activeSessionIdRef = useRef<string>(session.id);
  const sessionRef = useRef<SessionMetadata>(session);
  const onReloadSessionsRef = useRef(onReloadSessions);
  const lastHandledReloadRef = useRef<{ sessionId: string; nonce: number }>({
    sessionId: session.id,
    nonce: 0,
  });
  const exportAbortRef = useRef<AbortController | null>(null);
  const mixSettingsRef = useRef<MixSettings>(mixSettings);
  const draftSyncOffsetMsRef = useRef<number>(draftSyncOffsetMs);
  const wavSavedSettingsRef = useRef<MixSettings>(wavSavedSettings);
  const monitorModeRef = useRef<PreviewMonitorMode>(monitorMode);
  const playbackRateRef = useRef<PlaybackSpeedOption>(playbackRate);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const currentSecRef = useRef<number>(currentSec);
  const lastCommittedSecRef = useRef<number>(0);
  const durationSecRef = useRef<number>(durationSec);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const loopARef = useRef<number | null>(loopA);
  const loopBRef = useRef<number | null>(loopB);
  const loopEnabledRef = useRef<boolean>(loopEnabled);
  const isScrubbingRef = useRef<boolean>(false);
  const wasPlayingBeforeScrubRef = useRef<boolean>(false);
  const syncDebounceTimerRef = useRef<number | null>(null);
  const syncSliderTouchedRef = useRef<boolean>(false);
  const toastTimerRef = useRef<number | null>(null);
  const transcriptContainerRef = useRef<HTMLDivElement | null>(null);
  const activeTranscriptSentenceRef = useRef<HTMLButtonElement | null>(null);
  const rateGroupRef = useRef<HTMLDivElement | null>(null);
  const monitorModeGroupRef = useRef<HTMLDivElement | null>(null);

  activeSessionIdRef.current = session.id;
  sessionRef.current = session;
  onReloadSessionsRef.current = onReloadSessions;
  draftSyncOffsetMsRef.current = draftSyncOffsetMs;
  wavSavedSettingsRef.current = wavSavedSettings;
  monitorModeRef.current = monitorMode;
  playbackRateRef.current = playbackRate;
  isPlayingRef.current = isPlaying;
  durationSecRef.current = durationSec;
  loopARef.current = loopA;
  loopBRef.current = loopB;
  loopEnabledRef.current = loopEnabled;

  useEffect(() => {
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    const initial = extractMixSettings(session);
    const initialWavBaseline = readStoredWavBaseline(session);
    mixSettingsRef.current = initial;
    draftSyncOffsetMsRef.current = initial.syncOffsetMs;
    wavSavedSettingsRef.current = initialWavBaseline;
    monitorModeRef.current = "mix";
    playbackRateRef.current = 1;
    loopARef.current = null;
    loopBRef.current = null;
    loopEnabledRef.current = false;
    durationSecRef.current = session.durationSec;
    currentSecRef.current = 0;
    lastCommittedSecRef.current = 0;
    isPlayingRef.current = false;
    syncSliderTouchedRef.current = false;
    setMixSettings(initial);
    setDraftSyncOffsetMs(initial.syncOffsetMs);
    setWavSavedSettings(initialWavBaseline);
    setMonitorMode("mix");
    setPlaybackRate(1);
    setLoopA(null);
    setLoopB(null);
    setLoopEnabled(false);
    setOriginalPeaks([]);
    setTranslationPeaks([]);
    setOriginalDurationSec(session.durationSec);
    setTranslationDurationSec(session.durationSec);
    setDurationSec(session.durationSec);
    setCurrentSec(0);
    setIsPlaying(false);
    setIsExportingWav(false);
    setExportingMp3Target(null);
    setExportNotice(null);
    setActionError(null);
    setMarkers(readStoredMarkers(session.id));
    setMarkerNoteDraft("");
    setRubricScores(readStoredRubric(session.id));
  }, [session.id]);

  useEffect(() => {
    return () => {
      activeSessionIdRef.current = "";
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const reconcileLoopForDuration = useCallback((nextDuration: number) => {
    if (nextDuration <= 0) {
      return;
    }
    const curA = loopARef.current;
    const curB = loopBRef.current;
    if (curA === null && curB === null) {
      return;
    }
    if (curA !== null && curB !== null) {
      const start = Math.min(curA, curB);
      const end = Math.max(curA, curB);
      if (nextDuration < start + MIN_LOOP_SPAN_SEC) {
        loopARef.current = null;
        loopBRef.current = null;
        loopEnabledRef.current = false;
        setLoopA(null);
        setLoopB(null);
        setLoopEnabled(false);
        previewRef.current?.setLoopRange(null, null);
        return;
      }
      if (end > nextDuration) {
        const nextA = curA <= curB ? start : nextDuration;
        const nextB = curA <= curB ? nextDuration : start;
        loopARef.current = nextA;
        loopBRef.current = nextB;
        setLoopA(nextA);
        setLoopB(nextB);
        if (loopEnabledRef.current) {
          previewRef.current?.setLoopRange(nextA, nextB);
        }
      }
      return;
    }
    if (curA !== null && nextDuration < curA + MIN_LOOP_SPAN_SEC) {
      loopARef.current = null;
      loopEnabledRef.current = false;
      setLoopA(null);
      setLoopEnabled(false);
      previewRef.current?.setLoopRange(null, null);
    }
  }, []);

  useEffect(() => {
    reconcileLoopForDuration(durationSec);
  }, [durationSec, reconcileLoopForDuration]);

  useEffect(() => {
    const preview = previewRef.current;
    if (!preview) {
      return;
    }
    if (
      loopEnabled &&
      loopA !== null &&
      loopB !== null &&
      Math.abs(loopB - loopA) >= MIN_LOOP_SPAN_SEC
    ) {
      preview.setLoopRange(loopA, loopB);
    } else {
      preview.setLoopRange(null, null);
    }
  }, [loopA, loopB, loopEnabled]);

  useEffect(() => {
    let cancelled = false;
    const preview = new DualTrackPreview();
    previewRef.current = preview;

    const loadSessionTracks = async () => {
      setIsLoadingAudio(true);
      setLoadError(null);
      try {
        let targetSession = sessionRef.current;
        const shouldRefreshSessions =
          reloadNonce > 0 &&
          (lastHandledReloadRef.current.sessionId !== session.id ||
            lastHandledReloadRef.current.nonce !== reloadNonce);
        if (shouldRefreshSessions) {
          lastHandledReloadRef.current = { sessionId: session.id, nonce: reloadNonce };
          if (onReloadSessionsRef.current) {
            const refreshed = await onReloadSessionsRef.current();
            if (cancelled) {
              await preview.dispose();
              return;
            }
            const matched = refreshed.find((item) => item.id === session.id);
            if (matched) {
              targetSession = matched;
            }
          }
        }
        const origPath = targetSession.originalAudioPath.trim();
        const cleanPath = targetSession.cleanAudioPath.trim();
        if (!origPath || !cleanPath) {
          throw new Error(
            "Oturum ses dosyaları klasörde bulunamadı. Dosyaları geri yüklediysen Tekrar Dene düğmesine tıkla.",
          );
        }
        const [origBytes, cleanBytes] = await Promise.all([
          readBinaryFile(origPath),
          readBinaryFile(cleanPath),
        ]);
        if (cancelled) {
          await preview.dispose();
          return;
        }
        const loaded = await preview.load(origBytes, cleanBytes, 110, {
          ...mixSettingsRef.current,
        });
        if (cancelled) {
          await preview.dispose();
          return;
        }
        preview.updateSettings(mixSettingsRef.current);
        const latestDurationSec = preview.getDurationSec();
        durationSecRef.current = latestDurationSec;
        setOriginalPeaks(preview.getOriginalPeaks());
        setTranslationPeaks(preview.getTranslationPeaks());
        setOriginalDurationSec(loaded.originalDurationSec);
        setTranslationDurationSec(loaded.translationDurationSec);
        setDurationSec(latestDurationSec);
        preview.setMonitorMode(monitorModeRef.current);
        preview.setPlaybackRate(playbackRateRef.current);
        reconcileLoopForDuration(latestDurationSec);
        const curA = loopARef.current;
        const curB = loopBRef.current;
        if (
          loopEnabledRef.current &&
          curA !== null &&
          curB !== null &&
          Math.abs(curB - curA) >= MIN_LOOP_SPAN_SEC
        ) {
          preview.setLoopRange(curA, curB);
        } else {
          preview.setLoopRange(null, null);
        }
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
      if (syncDebounceTimerRef.current !== null) {
        window.clearTimeout(syncDebounceTimerRef.current);
      }
      void preview.dispose();
      previewRef.current = null;
    };
  }, [
    session.id,
    session.originalAudioPath,
    session.cleanAudioPath,
    reloadNonce,
    reconcileLoopForDuration,
  ]);

  const showToast = useCallback((fileName: string, detail: string) => {
    setExportNotice({ fileName, detail });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setExportNotice(null);
    }, 9000);
  }, []);

  const updatePlayheadDom = useCallback((sec: number, total: number) => {
    const node = playheadRef.current;
    if (!node) {
      return;
    }
    const pct = total > 0 ? Math.max(0, Math.min(100, (sec / total) * 100)) : 0;
    node.style.left = `clamp(0px, calc(${pct}% - 1px), calc(100% - 2px))`;
  }, []);

  const commitCurrentSec = useCallback(
    (sec: number) => {
      currentSecRef.current = sec;
      lastCommittedSecRef.current = sec;
      updatePlayheadDom(sec, durationSecRef.current);
      setCurrentSec(sec);
    },
    [updatePlayheadDom],
  );

  const pauseAllPlayers = useCallback(() => {
    previewRef.current?.pause();
    setIsPlaying(false);
    if (currentSecRef.current !== lastCommittedSecRef.current) {
      commitCurrentSec(currentSecRef.current);
    }
  }, [commitCurrentSec]);

  const startPlaybackFrom = useCallback(
    async (fromSec: number, overrideRate?: PlaybackSpeedOption) => {
      const preview = previewRef.current;
      if (!preview) {
        return;
      }
      const activeRate = overrideRate ?? playbackRateRef.current;
      const a = loopARef.current;
      const b = loopBRef.current;
      const hasValidLoop =
        loopEnabledRef.current &&
        a !== null &&
        b !== null &&
        Math.abs(b - a) >= MIN_LOOP_SPAN_SEC;

      preview.pause();
      preview.setMonitorMode(monitorModeRef.current);
      preview.setPlaybackRate(activeRate);
      if (hasValidLoop && a !== null && b !== null) {
        preview.setLoopRange(a, b);
      } else {
        preview.setLoopRange(null, null);
      }

      const handleTick = (sec: number, total: number) => {
        if (previewRef.current !== preview) {
          return;
        }
        currentSecRef.current = sec;
        updatePlayheadDom(sec, total);
        if (total !== durationSecRef.current) {
          durationSecRef.current = total;
          setDurationSec(total);
        }
        const prevSec = lastCommittedSecRef.current;
        const atEnd = total > 0 && sec >= total - 0.02;
        if (
          atEnd ||
          sec < prevSec ||
          Math.abs(sec - prevSec) >= 0.06 ||
          Math.floor(sec) !== Math.floor(prevSec)
        ) {
          lastCommittedSecRef.current = sec;
          setCurrentSec(sec);
        }
      };

      const handleFinish = () => {
        if (previewRef.current !== preview) {
          return;
        }
        const curA = loopARef.current;
        const curB = loopBRef.current;
        if (
          loopEnabledRef.current &&
          curA !== null &&
          curB !== null &&
          Math.abs(curB - curA) >= MIN_LOOP_SPAN_SEC
        ) {
          const loopStart = Math.min(curA, curB);
          if (loopStart < durationSecRef.current - 0.05) {
            commitCurrentSec(loopStart);
            void startPlaybackFrom(loopStart, playbackRateRef.current);
            return;
          }
        }
        setIsPlaying(false);
        commitCurrentSec(0);
      };

      try {
        setIsPlaying(true);
        await preview.play(fromSec, mixSettingsRef.current, {
          onProgress: handleTick,
          onEnded: handleFinish,
          onError: (err) => {
            if (previewRef.current !== preview) {
              return;
            }
            setIsPlaying(false);
            setActionError(err instanceof Error ? err.message : "Önizleme oynatılamadı.");
          },
        });
      } catch (err) {
        if (previewRef.current !== preview) {
          return;
        }
        setIsPlaying(false);
        setActionError(err instanceof Error ? err.message : "Önizleme oynatılamadı.");
      }
    },
    [commitCurrentSec, updatePlayheadDom],
  );

  const updateMixField = useCallback(
    (patch: Partial<MixSettings>) => {
      const next: MixSettings = { ...mixSettingsRef.current, ...patch };
      mixSettingsRef.current = next;
      setMixSettings(next);
      const preview = previewRef.current;
      if (preview) {
        preview.updateSettings(next);
        if (patch.syncOffsetMs !== undefined) {
          const nextDuration = preview.getDurationSec();
          setOriginalPeaks(preview.getOriginalPeaks());
          setTranslationPeaks(preview.getTranslationPeaks());
          setDurationSec(nextDuration);
          durationSecRef.current = nextDuration;
          reconcileLoopForDuration(nextDuration);
        }
      }
    },
    [reconcileLoopForDuration],
  );

  const commitSyncOffsetImmediate = useCallback(
    (valueMs: number) => {
      if (syncDebounceTimerRef.current !== null) {
        window.clearTimeout(syncDebounceTimerRef.current);
        syncDebounceTimerRef.current = null;
      }
      draftSyncOffsetMsRef.current = valueMs;
      setDraftSyncOffsetMs(valueMs);
      if (mixSettingsRef.current.syncOffsetMs !== valueMs) {
        updateMixField({ syncOffsetMs: valueMs });
      }
    },
    [updateMixField],
  );

  const scheduleSyncOffsetChange = useCallback(
    (valueMs: number) => {
      draftSyncOffsetMsRef.current = valueMs;
      setDraftSyncOffsetMs(valueMs);
      if (syncDebounceTimerRef.current !== null) {
        window.clearTimeout(syncDebounceTimerRef.current);
      }
      syncDebounceTimerRef.current = window.setTimeout(() => {
        syncDebounceTimerRef.current = null;
        if (mixSettingsRef.current.syncOffsetMs !== valueMs) {
          updateMixField({ syncOffsetMs: valueMs });
        }
      }, 150);
    },
    [updateMixField],
  );

  const flushPendingSyncOffset = useCallback((): MixSettings => {
    if (syncDebounceTimerRef.current !== null) {
      window.clearTimeout(syncDebounceTimerRef.current);
      syncDebounceTimerRef.current = null;
    }
    const pendingMs = draftSyncOffsetMsRef.current;
    if (mixSettingsRef.current.syncOffsetMs !== pendingMs) {
      updateMixField({ syncOffsetMs: pendingMs });
    }
    return { ...mixSettingsRef.current };
  }, [updateMixField]);

  const handleMonitorModeChange = useCallback((mode: PreviewMonitorMode) => {
    setMonitorMode(mode);
    monitorModeRef.current = mode;
    previewRef.current?.setMonitorMode(mode);
  }, []);

  const handlePlaybackRateChange = useCallback((nextRate: PlaybackSpeedOption) => {
    setPlaybackRate(nextRate);
    playbackRateRef.current = nextRate;
    previewRef.current?.setPlaybackRate(nextRate);
  }, []);

  const handleTogglePlay = useCallback(() => {
    const preview = previewRef.current;
    if (!preview || isLoadingAudio || Boolean(loadError)) {
      return;
    }
    if (isPlayingRef.current) {
      pauseAllPlayers();
    } else {
      const a = loopARef.current;
      const b = loopBRef.current;
      const hasValidLoop =
        loopEnabledRef.current &&
        a !== null &&
        b !== null &&
        Math.abs(b - a) >= MIN_LOOP_SPAN_SEC;
      let target =
        currentSecRef.current >= Math.max(0, durationSecRef.current - 0.05)
          ? 0
          : currentSecRef.current;
      if (hasValidLoop && a !== null && b !== null) {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        if (target < lo || target >= hi) {
          target = lo;
          commitCurrentSec(lo);
        }
      }
      void startPlaybackFrom(target);
    }
  }, [commitCurrentSec, isLoadingAudio, loadError, pauseAllPlayers, startPlaybackFrom]);

  const seekToSecond = useCallback(
    (targetSec: number, autoPlayIfPaused = false) => {
      if (isLoadingAudio || Boolean(loadError)) {
        return;
      }
      const maxDur = durationSecRef.current;
      if (maxDur <= 0) {
        return;
      }
      const clamped = Math.max(0, Math.min(maxDur, targetSec));
      commitCurrentSec(clamped);
      if (isPlayingRef.current || autoPlayIfPaused) {
        void startPlaybackFrom(clamped);
      }
    },
    [commitCurrentSec, isLoadingAudio, loadError, startPlaybackFrom],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (isModalOpen || isLoadingAudio || Boolean(loadError)) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName ?? "";
      const inputType =
        tagName === "INPUT" ? ((target as HTMLInputElement).type?.toLowerCase() ?? "") : "";
      const isRangeInput = tagName === "INPUT" && inputType === "range";
      const isTextEditable =
        (tagName === "INPUT" &&
          !isRangeInput &&
          inputType !== "button" &&
          inputType !== "checkbox" &&
          inputType !== "radio") ||
        tagName === "TEXTAREA" ||
        tagName === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (isTextEditable || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (event.code === "Space" && tagName !== "BUTTON") {
        event.preventDefault();
        handleTogglePlay();
      } else if (!isRangeInput && event.key === "ArrowLeft") {
        event.preventDefault();
        seekToSecond(currentSecRef.current - 5);
      } else if (!isRangeInput && event.key === "ArrowRight") {
        event.preventDefault();
        seekToSecond(currentSecRef.current + 5);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleTogglePlay, isLoadingAudio, isModalOpen, loadError, seekToSecond]);

  const handleStop = () => {
    previewRef.current?.stop();
    setIsPlaying(false);
    commitCurrentSec(0);
  };

  const resolveTimeFromPointer = (clientX: number, rect: DOMRect): number => {
    if (rect.width <= 0 || durationSec <= 0) {
      return 0;
    }
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * durationSec;
  };

  const handleTimelinePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    if (isLoadingAudio || Boolean(loadError) || durationSec <= 0) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    isScrubbingRef.current = true;
    wasPlayingBeforeScrubRef.current = isPlayingRef.current;
    if (isPlayingRef.current) {
      pauseAllPlayers();
    }
    const targetSec = resolveTimeFromPointer(
      event.clientX,
      event.currentTarget.getBoundingClientRect(),
    );
    commitCurrentSec(targetSec);
  };

  const handleTimelinePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current || durationSec <= 0) {
      return;
    }
    const targetSec = resolveTimeFromPointer(
      event.clientX,
      event.currentTarget.getBoundingClientRect(),
    );
    commitCurrentSec(targetSec);
  };

  const handleTimelinePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) {
      return;
    }
    isScrubbingRef.current = false;
    const shouldResume = wasPlayingBeforeScrubRef.current;
    wasPlayingBeforeScrubRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        undefined;
      }
    }
    const targetSec = resolveTimeFromPointer(
      event.clientX,
      event.currentTarget.getBoundingClientRect(),
    );
    commitCurrentSec(targetSec);
    if (shouldResume) {
      void startPlaybackFrom(targetSec);
    }
  };

  const handleTimelinePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) {
      return;
    }
    isScrubbingRef.current = false;
    const shouldResume = wasPlayingBeforeScrubRef.current;
    wasPlayingBeforeScrubRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        undefined;
      }
    }
    const fallbackSec = Math.max(0, Math.min(durationSecRef.current, currentSecRef.current));
    commitCurrentSec(fallbackSec);
    if (shouldResume) {
      void startPlaybackFrom(fallbackSec);
    }
  };

  const handleSetLoopPoint = (point: "A" | "B") => {
    const now = Math.max(0, Math.min(durationSecRef.current, currentSecRef.current));
    if (point === "A") {
      if (loopB !== null && now >= loopB) {
        const nextEnabled = Math.abs(now - loopB) >= MIN_LOOP_SPAN_SEC;
        loopARef.current = loopB;
        loopBRef.current = now;
        loopEnabledRef.current = nextEnabled;
        setLoopA(loopB);
        setLoopB(now);
        setLoopEnabled(nextEnabled);
      } else {
        const nextEnabled = loopB !== null && Math.abs(loopB - now) >= MIN_LOOP_SPAN_SEC;
        loopARef.current = now;
        loopEnabledRef.current = nextEnabled;
        setLoopA(now);
        setLoopEnabled(nextEnabled);
      }
      return;
    }

    if (loopA !== null && now <= loopA) {
      const nextEnabled = Math.abs(loopA - now) >= MIN_LOOP_SPAN_SEC;
      loopBRef.current = loopA;
      loopARef.current = now;
      loopEnabledRef.current = nextEnabled;
      setLoopB(loopA);
      setLoopA(now);
      setLoopEnabled(nextEnabled);
    } else {
      const nextEnabled = loopA !== null && Math.abs(now - loopA) >= MIN_LOOP_SPAN_SEC;
      loopBRef.current = now;
      loopEnabledRef.current = nextEnabled;
      setLoopB(now);
      setLoopEnabled(nextEnabled);
    }
  };

  const handleClearLoop = useCallback(() => {
    loopARef.current = null;
    loopBRef.current = null;
    loopEnabledRef.current = false;
    setLoopA(null);
    setLoopB(null);
    setLoopEnabled(false);
  }, []);

  useEffect(() => {
    if (!isDetailed && (loopEnabled || loopA !== null || loopB !== null)) {
      handleClearLoop();
    }
    if (isSimple && playbackRate !== 1) {
      handlePlaybackRateChange(1);
    }
  }, [
    isDetailed,
    isSimple,
    loopEnabled,
    loopA,
    loopB,
    playbackRate,
    handleClearLoop,
    handlePlaybackRateChange,
  ]);

  const handleAddMarker = (category: ErrorMarkerCategory) => {
    const nextMarker: SessionErrorMarker = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      timeSec: Number(Math.max(0, Math.min(durationSecRef.current, currentSecRef.current)).toFixed(2)),
      category,
      note: markerNoteDraft.trim(),
    };
    const next = [...markers, nextMarker].sort((a, b) => a.timeSec - b.timeSec);
    setMarkers(next);
    setMarkerNoteDraft("");
    writeStoredMarkers(session.id, next);
    onMarkersChange?.(next);
  };

  const handleUpdateMarkerNote = (id: string, note: string) => {
    const next = markers.map((item) => (item.id === id ? { ...item, note } : item));
    setMarkers(next);
    writeStoredMarkers(session.id, next);
    onMarkersChange?.(next);
  };

  const handleRemoveMarker = (id: string) => {
    const next = markers.filter((item) => item.id !== id);
    setMarkers(next);
    writeStoredMarkers(session.id, next);
    onMarkersChange?.(next);
  };

  const handleSetRubricScore = (key: RubricCriterionKey, score: number) => {
    const next: SessionRubricScores = {
      ...rubricScores,
      [key]: rubricScores[key] === score ? 0 : score,
    };
    setRubricScores(next);
    writeStoredRubric(session.id, next);
    onRubricChange?.(next);
  };

  const handleResetRubric = () => {
    const next = { ...EMPTY_RUBRIC };
    setRubricScores(next);
    writeStoredRubric(session.id, next);
    onRubricChange?.(next);
  };

  const handleReExportMix = async () => {
    const preview = previewRef.current;
    if (!preview) {
      return;
    }

    const settingsSnapshot = flushPendingSyncOffset();
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;

    const activeSessionId = session.id;
    setIsExportingWav(true);
    setActionError(null);

    try {
      const rendered = await mixAndEncodeWavAsync(
        preview.getOriginalMono(),
        preview.getOriginalSampleRate(),
        preview.getTranslationMono(),
        preview.getTranslationSampleRate(),
        settingsSnapshot,
        { signal: controller.signal },
      );

      if (controller.signal.aborted || activeSessionIdRef.current !== activeSessionId) {
        return;
      }

      const updated = await updateSessionMix({
        sessionId: activeSessionId,
        mixWavBase64: rendered.wavBase64,
        originalGain: settingsSnapshot.originalGain,
        translationGain: settingsSnapshot.translationGain,
        syncOffsetMs: settingsSnapshot.syncOffsetMs,
        normalize: settingsSnapshot.normalize,
        stereoSplit: settingsSnapshot.stereoSplit,
      });

      writeStoredWavBaseline(activeSessionId, null);
      onSessionUpdated(updated);
      if (controller.signal.aborted || activeSessionIdRef.current !== activeSessionId) {
        return;
      }
      wavSavedSettingsRef.current = settingsSnapshot;
      setWavSavedSettings(settingsSnapshot);
      showToast("mix.wav", "güncellendi ve oturum klasörüne kaydedildi.");
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError") ||
        activeSessionIdRef.current !== activeSessionId
      ) {
        return;
      }
      setActionError(err instanceof Error ? err.message : "Miks yeniden dışa aktarılamadı.");
    } finally {
      const isCurrentExport = exportAbortRef.current === controller;
      if (isCurrentExport) {
        exportAbortRef.current = null;
        if (activeSessionIdRef.current === activeSessionId) {
          setIsExportingWav(false);
        }
      }
    }
  };

  const handleExportMp3 = async (target: "mix.mp3" | "clean.mp3") => {
    const preview = previewRef.current;
    if (!preview) {
      return;
    }

    const settingsSnapshot = flushPendingSyncOffset();
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;

    const activeSessionId = session.id;
    const currentWavBaseline: MixSettings = { ...wavSavedSettingsRef.current };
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
          settingsSnapshot,
          128,
          { signal: controller.signal },
        );
        mp3Base64 = rendered.mp3Base64;
      } else {
        const rendered = await encodeMonoMp3Base64Async(
          preview.getTranslationMono(),
          preview.getTranslationSampleRate(),
          128,
          { signal: controller.signal },
        );
        mp3Base64 = rendered.mp3Base64;
      }

      if (controller.signal.aborted || activeSessionIdRef.current !== activeSessionId) {
        return;
      }

      await saveSessionMp3(activeSessionId, target, mp3Base64);
      if (target === "mix.mp3") {
        const updated = await saveSessionMixSettings({
          sessionId: activeSessionId,
          originalGain: settingsSnapshot.originalGain,
          translationGain: settingsSnapshot.translationGain,
          syncOffsetMs: settingsSnapshot.syncOffsetMs,
          normalize: settingsSnapshot.normalize,
          stereoSplit: settingsSnapshot.stereoSplit,
        });
        const baselineToCheck =
          activeSessionIdRef.current === activeSessionId
            ? wavSavedSettingsRef.current
            : currentWavBaseline;
        if (!mixSettingsEqual(settingsSnapshot, baselineToCheck)) {
          writeStoredWavBaseline(activeSessionId, baselineToCheck);
        } else {
          writeStoredWavBaseline(activeSessionId, null);
        }
        onSessionUpdated(updated);
      }
      if (controller.signal.aborted || activeSessionIdRef.current !== activeSessionId) {
        return;
      }
      showToast(target, "oturum klasörüne kaydedildi.");
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError") ||
        activeSessionIdRef.current !== activeSessionId
      ) {
        return;
      }
      setActionError(err instanceof Error ? err.message : `${target} dışa aktarılamadı.`);
    } finally {
      const isCurrentExport = exportAbortRef.current === controller;
      if (isCurrentExport) {
        exportAbortRef.current = null;
        if (activeSessionIdRef.current === activeSessionId) {
          setExportingMp3Target(null);
        }
      }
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

  const paragraphs = useMemo(() => splitParagraphs(session.sourceText), [session.sourceText]);
  const isExternalSession = session.engineUsed.trim().toLowerCase() === "external";
  const isEdgeSession = session.engineUsed.trim().toLowerCase() === "edge";
  const transcriptDuration = originalDurationSec > 0 ? originalDurationSec : durationSec;
  const textTimeline = useMemo(
    () => buildTextTimeline(paragraphs, session.chunks, transcriptDuration),
    [paragraphs, session.chunks, transcriptDuration],
  );
  const transcriptSync = useMemo(() => {
    if (textTimeline.sentences.length === 0 || transcriptDuration <= 0) {
      return null;
    }
    return resolveTextSyncPosition(textTimeline, currentSec, transcriptDuration);
  }, [currentSec, textTimeline, transcriptDuration]);

  const sentencesByParagraph = useMemo(() => {
    const map = new Map<number, typeof textTimeline.sentences>();
    for (const sentence of textTimeline.sentences) {
      const list = map.get(sentence.paragraphIndex) ?? [];
      list.push(sentence);
      map.set(sentence.paragraphIndex, list);
    }
    return map;
  }, [textTimeline.sentences]);

  useEffect(() => {
    if (!isPlaying) {
      return;
    }
    const container = transcriptContainerRef.current;
    const activeNode = activeTranscriptSentenceRef.current;
    if (!container || !activeNode) {
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const targetRect = activeNode.getBoundingClientRect();
    const offsetWithin = targetRect.top - containerRect.top;
    if (offsetWithin < 24 || offsetWithin > container.clientHeight - 40) {
      const desiredTop = Math.max(
        0,
        offsetWithin + container.scrollTop - container.clientHeight / 2 + targetRect.height / 2,
      );
      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      container.scrollTo({
        top: desiredTop,
        behavior: reducedMotion ? "auto" : "smooth",
      });
    }
  }, [isPlaying, transcriptSync?.paragraphIndex, transcriptSync?.sentenceIndex]);

  const rubricValues = Object.values(rubricScores);
  const rubricTotal = rubricValues.reduce((sum, v) => sum + v, 0);
  const rubricRatedCount = rubricValues.filter((v) => v > 0).length;
  const rubricAverage = rubricRatedCount > 0 ? rubricTotal / rubricRatedCount : 0;

  const speedPreset = SPEED_PRESETS.find((item) => item.id === session.speed);
  const playheadPercent = durationSec > 0 ? Math.max(0, Math.min(100, (currentSec / durationSec) * 100)) : 0;
  const syncOffsetSec = mixSettings.syncOffsetMs / 1000;
  const translationStartSec = Math.max(0, syncOffsetSec);
  const translationEndSec = Math.max(0, translationDurationSec + syncOffsetSec);
  const hasUnsavedMix =
    Math.round(mixSettings.originalGain * 100) !== Math.round(session.originalGain * 100) ||
    Math.round(mixSettings.translationGain * 100) !== Math.round(session.translationGain * 100) ||
    mixSettings.syncOffsetMs !== session.syncOffsetMs ||
    draftSyncOffsetMs !== session.syncOffsetMs ||
    mixSettings.normalize !== session.normalize ||
    mixSettings.stereoSplit !== session.stereoSplit;
  const hasUnsavedWav =
    Math.round(mixSettings.originalGain * 100) !== Math.round(wavSavedSettings.originalGain * 100) ||
    Math.round(mixSettings.translationGain * 100) !== Math.round(wavSavedSettings.translationGain * 100) ||
    mixSettings.syncOffsetMs !== wavSavedSettings.syncOffsetMs ||
    draftSyncOffsetMs !== wavSavedSettings.syncOffsetMs ||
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
    draftSyncOffsetMs === 0 &&
    mixSettings.normalize === true &&
    mixSettings.stereoSplit === false;
  const isBusyExport = isExportingWav || exportingMp3Target !== null;

  useEffect(() => {
    onExportBusyChange?.(isBusyExport);
    return () => {
      onExportBusyChange?.(false);
    };
  }, [isBusyExport, onExportBusyChange]);

  const handleResetToDefaults = () => {
    if (syncDebounceTimerRef.current !== null) {
      window.clearTimeout(syncDebounceTimerRef.current);
      syncDebounceTimerRef.current = null;
    }
    draftSyncOffsetMsRef.current = 0;
    setDraftSyncOffsetMs(0);
    updateMixField({
      originalGain: defaultOriginalGain,
      translationGain: defaultTranslationGain,
      syncOffsetMs: 0,
      normalize: true,
      stereoSplit: false,
    });
  };

  const loopRangeStyle = useMemo<CSSProperties | null>(() => {
    if (loopA === null || loopB === null || durationSec <= 0 || loopB <= loopA) {
      return null;
    }
    const leftPct = Math.max(0, Math.min(100, (loopA / durationSec) * 100));
    const rightPct = Math.max(leftPct, Math.min(100, (loopB / durationSec) * 100));
    return {
      left: `${leftPct}%`,
      width: `${Math.max(0.5, rightPct - leftPct)}%`,
    };
  }, [durationSec, loopA, loopB]);

  const monitorThumbClass =
    monitorMode === "original"
      ? "border border-accent-amber-border bg-accent-amber-soft"
      : monitorMode === "translation"
        ? "border border-studio-emerald-border bg-studio-emerald-soft"
        : "border border-line-subtle bg-surface-raised shadow-[var(--shadow-thumb)]";

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            {!isSimple && (
              <>
                <span className="rounded-md border border-accent-amber-border bg-accent-amber-soft px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-accent-amber">
                  Deneme #{session.attemptNumber}
                </span>
                <span className="font-mono text-xs text-ink-muted">
                  {session.language === "tr-en" ? "TR → EN" : "EN → TR"}
                </span>
                {!isExternalSession && (
                  <>
                    <span className="text-xs text-ink-muted">·</span>
                    <span className="text-xs tabular-nums text-ink-muted">
                      {speedPreset
                        ? `${speedPreset.label} (${formatWpmTr(speedPreset.wpmLabel)})`
                        : session.speed}
                    </span>
                  </>
                )}
                <span className="text-xs text-ink-muted">·</span>
              </>
            )}
            <span className="text-xs tabular-nums text-ink-muted">{formatDateTr(session.createdAt)}</span>
            {isDetailed && session.peekStats && session.peekStats.peekCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-md border border-line-subtle bg-surface-input px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-secondary">
                <Eye className="h-3 w-3 text-accent-amber" aria-hidden="true" />
                Göz atma: {session.peekStats.peekCount}
                {session.peekStats.totalPeekDurationSec > 0
                  ? ` (${Math.round(session.peekStats.totalPeekDurationSec)} sn)`
                  : ""}
              </span>
            )}
          </div>
          <h2 className="mt-1.5 text-xl font-semibold tracking-tight text-ink-primary">
            {session.sourceTitle}
          </h2>
          {isDetailed && (
            <p className="mt-0.5 font-mono text-xs text-ink-muted">
              Motor: {formatEngineLabel(session.engineUsed)}
              {!isExternalSession && !isEdgeSession && ` · Profil: ${session.tone || "Standart"}`}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isSimple && (
            <button
              type="button"
              onClick={() => void handleOpenFolder()}
              className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-subtle bg-surface-card px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-default hover:bg-surface-raised"
            >
              <FolderOpen className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
              Klasörü Aç
            </button>
          )}

          <button
            type="button"
            disabled={isBusyExport}
            onClick={() => onRetryWithSameText(session)}
            className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-accent-amber-border bg-accent-amber-soft px-3.5 py-2 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-45"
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

      <section className="studio-card space-y-4 p-5" aria-labelledby="mix-waveform-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={isLoadingAudio || Boolean(loadError)}
              aria-label={isPlaying ? "Duraklat (Space)" : "Oynat (Space)"}
              className="studio-btn inline-flex h-10 items-center gap-2 rounded-[10px] border border-line-default bg-surface-raised px-3.5 text-xs font-semibold text-ink-primary hover:border-line-strong disabled:opacity-45"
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

          <div className="flex flex-wrap items-center gap-2">
            {!isSimple && (
              <div
                role="group"
                aria-label="Oynatma hızı"
                className="inline-flex items-center gap-0.5 rounded-lg bg-surface-input p-1 text-xs"
              >
                <Gauge className="mx-1 h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                <div ref={rateGroupRef} className="relative inline-flex items-center gap-0.5">
                  <SlidingThumb containerRef={rateGroupRef} activeKey={String(playbackRate)} />
                  {PLAYBACK_SPEED_OPTIONS.map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      data-segment-key={String(rate)}
                      disabled={isLoadingAudio || Boolean(loadError)}
                      onClick={() => handlePlaybackRateChange(rate)}
                      aria-pressed={playbackRate === rate}
                      className={`studio-btn relative z-10 rounded-md px-2 py-1 font-mono text-[11px] font-medium tabular-nums ${
                        playbackRate === rate
                          ? "text-accent-amber"
                          : "text-ink-muted hover:text-ink-secondary"
                      }`}
                    >
                      {rate === 1 ? "1.0x" : `${rate}x`}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isDetailed && (
              <div
                role="group"
                aria-label="A-B döngü kontrolü"
                className="inline-flex items-center gap-1 rounded-lg bg-surface-input p-1 text-xs"
              >
                <button
                  type="button"
                  disabled={isLoadingAudio || Boolean(loadError)}
                  onClick={() => handleSetLoopPoint("A")}
                  className={`studio-btn rounded-md px-2 py-1 font-mono text-[11px] font-semibold tabular-nums ${
                    loopA !== null
                      ? "bg-accent-amber-soft text-accent-amber"
                      : "text-ink-muted hover:text-ink-primary"
                  }`}
                  title="Döngü başlangıç noktası (A)"
                >
                  A{loopA !== null ? ` ${formatTime(loopA)}` : ""}
                </button>
                <button
                  type="button"
                  disabled={isLoadingAudio || Boolean(loadError)}
                  onClick={() => handleSetLoopPoint("B")}
                  className={`studio-btn rounded-md px-2 py-1 font-mono text-[11px] font-semibold tabular-nums ${
                    loopB !== null
                      ? "bg-accent-amber-soft text-accent-amber"
                      : "text-ink-muted hover:text-ink-primary"
                  }`}
                  title="Döngü bitiş noktası (B)"
                >
                  B{loopB !== null ? ` ${formatTime(loopB)}` : ""}
                </button>
                {loopA !== null && loopB !== null && (
                  <button
                    type="button"
                    disabled={Math.abs(loopB - loopA) < MIN_LOOP_SPAN_SEC}
                    onClick={() => {
                      if (Math.abs(loopB - loopA) >= MIN_LOOP_SPAN_SEC) {
                        const next = !loopEnabledRef.current;
                        loopEnabledRef.current = next;
                        setLoopEnabled(next);
                      }
                    }}
                    aria-pressed={loopEnabled}
                    aria-label="A-B döngüsünü aç veya kapat"
                    title={
                      Math.abs(loopB - loopA) < MIN_LOOP_SPAN_SEC
                        ? "Döngü aralığı en az 0,25 saniye olmalıdır"
                        : loopEnabled
                          ? "A-B döngüsü açık"
                          : "A-B döngüsü kapalı"
                    }
                    className={`studio-btn inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                      loopEnabled
                        ? "bg-studio-emerald-soft text-studio-emerald"
                        : "text-ink-muted hover:text-ink-primary"
                    }`}
                  >
                    <Repeat className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
                {(loopA !== null || loopB !== null) && (
                  <button
                    type="button"
                    onClick={handleClearLoop}
                    aria-label="A-B döngüsünü temizle"
                    title="A-B döngüsünü temizle"
                    className="studio-btn flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink-primary"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}

            <div
              ref={monitorModeGroupRef}
              role="group"
              aria-label="Dinleme kanalı seçimi"
              className="relative inline-flex items-center gap-1 rounded-lg bg-surface-input p-1 text-xs"
            >
              <SlidingThumb
                containerRef={monitorModeGroupRef}
                activeKey={monitorMode}
                className={monitorThumbClass}
              />
              <button
                type="button"
                data-segment-key="mix"
                onClick={() => handleMonitorModeChange("mix")}
                aria-pressed={monitorMode === "mix"}
                className={`studio-btn relative z-10 rounded-md px-2.5 py-1 text-[11px] font-medium ${
                  monitorMode === "mix"
                    ? "text-ink-primary"
                    : "text-ink-muted hover:text-ink-secondary"
                }`}
              >
                Miks
              </button>
              <button
                type="button"
                data-segment-key="original"
                onClick={() => handleMonitorModeChange("original")}
                aria-pressed={monitorMode === "original"}
                className={`studio-btn relative z-10 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium ${
                  monitorMode === "original"
                    ? "text-accent-amber"
                    : "text-ink-muted hover:text-ink-secondary"
                }`}
              >
                <span className="h-2 w-2 rounded-sm bg-accent-amber" />
                Sadece Orijinal
              </button>
              <button
                type="button"
                data-segment-key="translation"
                onClick={() => handleMonitorModeChange("translation")}
                aria-pressed={monitorMode === "translation"}
                className={`studio-btn relative z-10 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium ${
                  monitorMode === "translation"
                    ? "text-studio-emerald"
                    : "text-ink-muted hover:text-ink-secondary"
                }`}
              >
                <span className="h-2 w-2 rounded-sm bg-studio-emerald" />
                Sadece Çeviri
              </button>
            </div>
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
              onClick={() =>
                setReloadState((prev) => ({
                  sessionId: session.id,
                  nonce: (prev.sessionId === session.id ? prev.nonce : 0) + 1,
                }))
              }
              className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-default bg-surface-card px-3.5 py-2 text-xs font-medium text-ink-primary hover:bg-surface-raised"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Tekrar Dene
            </button>
          </div>
        ) : (
          <div className="rounded-xl border border-line-subtle bg-surface-input p-3.5">
            <div
              onPointerDown={handleTimelinePointerDown}
              onPointerMove={handleTimelinePointerMove}
              onPointerUp={handleTimelinePointerUp}
              onPointerCancel={handleTimelinePointerCancel}
              role="slider"
              tabIndex={0}
              aria-label="Miks zaman çizelgesi"
              aria-valuemin={0}
              aria-valuemax={Math.round(durationSec)}
              aria-valuenow={Math.round(currentSec)}
              aria-valuetext={`${formatTime(currentSec)} / ${formatTime(durationSec)}`}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                  event.preventDefault();
                  event.stopPropagation();
                  seekToSecond(currentSecRef.current + 5);
                } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                  event.preventDefault();
                  event.stopPropagation();
                  seekToSecond(currentSecRef.current - 5);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  seekToSecond(0);
                } else if (event.key === "End") {
                  event.preventDefault();
                  seekToSecond(durationSecRef.current);
                }
              }}
              className="relative cursor-pointer touch-none select-none rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
            >
              <div className="relative space-y-2.5 overflow-hidden rounded-lg">
                {isDetailed && loopRangeStyle && (
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute inset-y-0 z-10 border-x ${
                      loopEnabled
                        ? "border-accent-amber bg-accent-amber-soft/60"
                        : "border-line-strong bg-surface-raised/35"
                    }`}
                    style={loopRangeStyle}
                  />
                )}

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-muted">
                    <span className="inline-flex items-center gap-2">
                      <span>Orijinal Kanal</span>
                      <span className="font-mono text-[10px] tabular-nums text-ink-secondary">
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
                      <span className="font-mono text-[10px] tabular-nums text-ink-secondary">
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

                {isDetailed &&
                  durationSec > 0 &&
                  markers.map((marker) => {
                    const meta =
                      ERROR_MARKER_META.find((item) => item.id === marker.category) ??
                      ERROR_MARKER_META[0];
                    const pct = Math.max(0, Math.min(100, (marker.timeSec / durationSec) * 100));
                    return (
                      <span
                        key={marker.id}
                        aria-hidden="true"
                        title={`${formatTime(marker.timeSec)} · ${meta.label}${marker.note ? `: ${marker.note}` : ""}`}
                        className="pointer-events-none absolute bottom-0 top-0 z-10 w-[2px] opacity-80"
                        style={{
                          left: `clamp(0px, calc(${pct}% - 1px), calc(100% - 2px))`,
                          backgroundColor: meta.pinColor,
                        }}
                      />
                    );
                  })}

                <div
                  ref={playheadRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 z-20 w-[2px] bg-ink-primary"
                  style={{
                    left: `clamp(0px, calc(${playheadPercent}% - 1px), calc(100% - 2px))`,
                  }}
                />
              </div>
            </div>

            {!isSimple && (
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
                <span>Dalga formu üzerinde tıklayıp sürükleyerek istediğin ana sarabilirsin.</span>
                <span className="font-mono">
                  <kbd className="studio-kbd mr-1">←</kbd>
                  <kbd className="studio-kbd mr-1">→</kbd> ±5 sn
                </span>
              </div>
            )}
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
                Değişiklikler anlık olarak önizlemeye yansır
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasUnsavedMix ? (
              <span className="rounded-md border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-[11px] font-medium text-accent-amber">
                Kaydedilmemiş miks değişikliği
              </span>
            ) : isDetailed && hasUnsavedWav ? (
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

        <div className={`grid grid-cols-1 gap-4 ${isSimple ? "md:grid-cols-2" : "md:grid-cols-3"}`}>
          <div className="space-y-2.5 rounded-xl bg-surface-input p-4">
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
              disabled={isLoadingAudio || Boolean(loadError)}
              value={Math.round(mixSettings.originalGain * 100)}
              aria-valuetext={`Yüzde ${Math.round(mixSettings.originalGain * 100)}`}
              onChange={(event) =>
                updateMixField({ originalGain: Number(event.target.value) / 100 })
              }
              style={
                {
                  "--range-progress": `${Math.min(100, Math.max(0, Math.round(mixSettings.originalGain * 100)))}%`,
                } as CSSProperties
              }
              className="studio-range studio-range-amber disabled:cursor-not-allowed disabled:opacity-45"
            />
            <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
              <span>%0</span>
              <span>Varsayılan %{Math.round(defaultOriginalGain * 100)}</span>
              <span>%100</span>
            </div>
          </div>

          <div className="space-y-2.5 rounded-xl bg-surface-input p-4">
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
              disabled={isLoadingAudio || Boolean(loadError)}
              value={Math.round(mixSettings.translationGain * 100)}
              aria-valuetext={`Yüzde ${Math.round(mixSettings.translationGain * 100)}`}
              onChange={(event) =>
                updateMixField({ translationGain: Number(event.target.value) / 100 })
              }
              style={
                {
                  "--range-progress": `${Math.min(100, Math.max(0, Math.round((mixSettings.translationGain / 1.5) * 100)))}%`,
                } as CSSProperties
              }
              className="studio-range studio-range-emerald disabled:cursor-not-allowed disabled:opacity-45"
            />
            <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
              <span>%0</span>
              <span>Varsayılan %{Math.round(defaultTranslationGain * 100)}</span>
              <span>%150</span>
            </div>
          </div>

          {!isSimple && (
            <div className="space-y-2.5 rounded-xl bg-surface-input p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="mix-sync-slider" className="min-w-0 text-xs font-medium text-ink-secondary">
                  Senkron İnce Ayarı
                </label>
                <div className="flex items-center gap-1.5">
                  {draftSyncOffsetMs !== 0 && (
                    <button
                      type="button"
                      disabled={isLoadingAudio || Boolean(loadError)}
                      onClick={() => commitSyncOffsetImmediate(0)}
                      className="studio-btn inline-flex min-h-[24px] items-center rounded border border-line-subtle bg-surface-card px-2 py-0.5 font-mono text-[11px] text-ink-secondary hover:border-line-default hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      Sıfırla
                    </button>
                  )}
                  <span className="font-mono text-sm font-semibold tabular-nums text-ink-primary">
                    {draftSyncOffsetMs > 0 ? `+${draftSyncOffsetMs} ms` : `${draftSyncOffsetMs} ms`}
                  </span>
                </div>
              </div>
              <input
                id="mix-sync-slider"
                type="range"
                min={-500}
                max={500}
                step={10}
                disabled={isLoadingAudio || Boolean(loadError)}
                value={draftSyncOffsetMs}
                aria-valuetext={`${draftSyncOffsetMs > 0 ? `+${draftSyncOffsetMs}` : draftSyncOffsetMs} milisaniye`}
                onChange={(event) => {
                  syncSliderTouchedRef.current = true;
                  scheduleSyncOffsetChange(Number(event.target.value));
                }}
                onPointerUp={(event) => {
                  if (!syncSliderTouchedRef.current) {
                    return;
                  }
                  syncSliderTouchedRef.current = false;
                  commitSyncOffsetImmediate(Number(event.currentTarget.value));
                }}
                onBlur={(event) => {
                  if (!syncSliderTouchedRef.current) {
                    return;
                  }
                  syncSliderTouchedRef.current = false;
                  commitSyncOffsetImmediate(Number(event.currentTarget.value));
                }}
                className="studio-range studio-range-neutral disabled:cursor-not-allowed disabled:opacity-45"
              />
              <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
                <span>-500 ms</span>
                <span>0 ms</span>
                <span>+500 ms</span>
              </div>
            </div>
          )}
        </div>

        {!isSimple && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              role="switch"
              aria-checked={mixSettings.normalize}
              disabled={isLoadingAudio || Boolean(loadError)}
              onClick={() => updateMixField({ normalize: !mixSettings.normalize })}
              className="studio-card-interactive flex w-full cursor-pointer touch-manipulation items-center justify-between gap-4 rounded-xl bg-surface-input px-4 py-3 text-left hover:bg-surface-raised/60 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <div>
                <span className="block text-xs font-semibold text-ink-primary">
                  Ses Yüksekliği Dengeleme
                </span>
                <span className="mt-0.5 block text-[11px] text-ink-muted">
                  İki kanalın ses düzeyini dengeler
                </span>
              </div>
              <span
                aria-hidden="true"
                className={`studio-switch-track relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border ${
                  mixSettings.normalize
                    ? "border-accent-amber bg-accent-amber"
                    : "border-line-strong bg-surface-raised"
                }`}
              >
                <span
                  className={`studio-switch-thumb inline-block h-3.5 w-3.5 rounded-full ${
                    mixSettings.normalize
                      ? "translate-x-4 bg-ink-on-accent"
                      : "translate-x-0.5 bg-ink-secondary"
                  }`}
                />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={mixSettings.stereoSplit}
              disabled={isLoadingAudio || Boolean(loadError)}
              onClick={() => updateMixField({ stereoSplit: !mixSettings.stereoSplit })}
              className="studio-card-interactive flex w-full cursor-pointer touch-manipulation items-center justify-between gap-4 rounded-xl bg-surface-input px-4 py-3 text-left hover:bg-surface-raised/60 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <div>
                <span className="block text-xs font-semibold text-ink-primary">
                  Hafif Stereo Ayrım
                </span>
                <span className="mt-0.5 block text-[11px] text-ink-muted">
                  Orijinal konuşmayı hafif sola, çeviri sesini hafif sağa yerleştirir
                </span>
              </div>
              <span
                aria-hidden="true"
                className={`studio-switch-track relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border ${
                  mixSettings.stereoSplit
                    ? "border-accent-amber bg-accent-amber"
                    : "border-line-strong bg-surface-raised"
                }`}
              >
                <span
                  className={`studio-switch-thumb inline-block h-3.5 w-3.5 rounded-full ${
                    mixSettings.stereoSplit
                      ? "translate-x-4 bg-ink-on-accent"
                      : "translate-x-0.5 bg-ink-secondary"
                  }`}
                />
              </span>
            </button>
          </div>
        )}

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
                  {exportingMp3Target === "mix.mp3" ? "MP3 Hazırlanıyor…" : "Miks MP3 Kaydet"}
                </span>
              </button>

              {isSimple && (
                <button
                  type="button"
                  onClick={() => void handleOpenFolder()}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-subtle bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-default"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                  Klasörü Aç
                </button>
              )}

              {!isSimple && (
                <button
                  type="button"
                  onClick={() => void handleExportMp3("clean.mp3")}
                  disabled={isBusyExport || isLoadingAudio || Boolean(loadError)}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-subtle bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-default disabled:cursor-not-allowed disabled:opacity-45"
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
              )}
            </div>

            {isDetailed && (
              <button
                type="button"
                onClick={() => void handleReExportMix()}
                disabled={isBusyExport || isLoadingAudio || Boolean(loadError)}
                className={`studio-btn inline-flex items-center gap-2 rounded-[10px] border px-3.5 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
                  hasUnsavedWav
                    ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                    : "border-line-subtle bg-surface-raised text-ink-secondary hover:border-line-default hover:text-ink-primary"
                }`}
              >
                {isExportingWav ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{isExportingWav ? "Dışa Aktarılıyor…" : "WAV Miksini Güncelle"}</span>
              </button>
            )}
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
                  <code
                    translate="no"
                    className="rounded bg-surface-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-studio-emerald"
                  >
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
            {isDetailed ? (
              <>
                MP3 paylaşım için <span translate="no">128 kbps</span> kaydedilir; güncel ayarları kayıpsız saklamak için WAV miksini ayrıca güncelleyebilirsin.
              </>
            ) : (
              <>
                MP3 paylaşım için <span translate="no">128 kbps</span> olarak oturum klasörüne kaydedilir.
              </>
            )}
          </p>
        </div>
      </section>

      {isDetailed && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="studio-card space-y-4 p-5" aria-labelledby="error-markers-heading">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-studio-crimson-soft text-studio-crimson">
                <Flag className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div>
                <h3 id="error-markers-heading" className="text-sm font-semibold text-ink-primary">
                  Zaman Damgalı Hata İşaretleri
                </h3>
                <p className="text-[11px] text-ink-muted">
                  Aktif saniyeyi ({formatTime(currentSec)}) tek tıkla işaretle
                </p>
              </div>
            </div>
            {markers.length > 0 && (
              <span className="rounded-md bg-surface-raised px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-secondary">
                {markers.length} işaret
              </span>
            )}
          </div>

          <div className="space-y-2">
            <label htmlFor="marker-note-input" className="sr-only">
              Hata işareti kısa notu
            </label>
            <input
              id="marker-note-input"
              type="text"
              value={markerNoteDraft}
              onChange={(event) => setMarkerNoteDraft(event.target.value)}
              placeholder="İsteğe bağlı kısa not (örn. 65 milyar € atlandı)…"
              className="studio-input w-full px-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted"
            />
            <div className="flex flex-wrap gap-1.5">
              {ERROR_MARKER_META.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={isLoadingAudio || Boolean(loadError)}
                  onClick={() => handleAddMarker(item.id)}
                  className={`studio-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium hover:brightness-110 disabled:opacity-45 ${item.pillClass}`}
                >
                  <span>+ {item.label}</span>
                </button>
              ))}
            </div>
          </div>

          {markers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line-subtle px-4 py-5 text-center text-xs text-ink-muted">
              Dinlerken takıldığın anları yukarıdan işaretle; tıklayınca doğrudan o saniyeye atlarsın.
            </div>
          ) : (
            <ul className="studio-scrollbar max-h-56 divide-y divide-line-subtle overflow-y-auto rounded-lg border border-line-subtle bg-surface-input">
              {markers.map((marker) => {
                const meta =
                  ERROR_MARKER_META.find((item) => item.id === marker.category) ??
                  ERROR_MARKER_META[0];
                return (
                  <li key={marker.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                    <button
                      type="button"
                      disabled={isLoadingAudio || Boolean(loadError)}
                      onClick={() => seekToSecond(marker.timeSec, true)}
                      className="studio-btn shrink-0 rounded-md border border-line-default bg-surface-card px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-accent-amber hover:border-accent-amber-border disabled:cursor-not-allowed disabled:opacity-45"
                      title="Bu saniyeye atla ve oynat"
                    >
                      {formatTime(marker.timeSec)}
                    </button>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.pillClass}`}
                    >
                      {meta.shortLabel}
                    </span>
                    <input
                      type="text"
                      value={marker.note}
                      onChange={(event) => handleUpdateMarkerNote(marker.id, event.target.value)}
                      aria-label={`${formatTime(marker.timeSec)} ${meta.label} notu`}
                      placeholder="Not ekle…"
                      className="min-w-0 flex-1 rounded bg-transparent px-1 text-xs text-ink-primary placeholder:text-ink-muted focus:border-b focus:border-accent-amber focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveMarker(marker.id)}
                      aria-label={`${formatTime(marker.timeSec)} işaretini sil`}
                      className="studio-btn flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-studio-crimson-soft hover:text-studio-crimson"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="studio-card space-y-4 p-5" aria-labelledby="rubric-heading">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-studio-emerald-soft text-studio-emerald">
                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div>
                <h3 id="rubric-heading" className="text-sm font-semibold text-ink-primary">
                  Öz Değerlendirme Rubriği
                </h3>
                <p className="text-[11px] text-ink-muted">
                  5 ölçütte 1–5 puan ver (oturum bazında saklanır)
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="rounded-md border border-studio-emerald-border bg-studio-emerald-soft px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-studio-emerald">
                {rubricTotal} / 25
                {rubricRatedCount > 0 ? ` (${rubricAverage.toFixed(1)})` : ""}
              </span>
              {rubricTotal > 0 && (
                <button
                  type="button"
                  onClick={handleResetRubric}
                  className="studio-btn rounded-md border border-line-subtle bg-surface-raised px-2 py-0.5 text-[11px] text-ink-muted hover:text-ink-primary"
                >
                  Sıfırla
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2.5">
            {RUBRIC_CRITERIA.map((criterion) => {
              const value = rubricScores[criterion.key];
              return (
                <div
                  key={criterion.key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-input px-3 py-2"
                >
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-ink-primary">
                      {criterion.label}
                    </span>
                    <span className="block text-[11px] text-ink-muted">{criterion.hint}</span>
                  </div>
                  <div
                    role="group"
                    aria-label={`${criterion.label} puanı`}
                    className="inline-flex items-center gap-1"
                  >
                    {[1, 2, 3, 4, 5].map((score) => {
                      const active = value === score;
                      return (
                        <button
                          key={score}
                          type="button"
                          aria-pressed={active}
                          onClick={() => handleSetRubricScore(criterion.key, score)}
                          className={`studio-btn flex h-7 w-7 items-center justify-center rounded-md border font-mono text-xs font-semibold tabular-nums ${
                            active
                              ? "border-accent-amber bg-accent-amber text-ink-on-accent"
                              : score < value
                                ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                                : "border-line-subtle bg-surface-card text-ink-secondary hover:border-line-default hover:text-ink-primary"
                          }`}
                        >
                          {score}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
      )}

      {!isSimple && session.sourceText.trim().length > 0 && (
        <section className="studio-card space-y-3 p-5" aria-labelledby="archive-source-text-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3
              id="archive-source-text-heading"
              className="text-xs font-semibold uppercase tracking-wider text-ink-muted"
            >
              Senkronize Kaynak Metin
            </h3>
            <span className="text-[11px] text-ink-muted">
              İstediğin cümleye tıklayarak kaydı doğrudan o saniyeye sarabilirsin
            </span>
          </div>
          <div
            ref={transcriptContainerRef}
            className="studio-scrollbar max-h-64 overflow-y-auto rounded-lg border border-line-subtle bg-surface-input p-4"
          >
            <div className="mx-auto max-w-[65ch] space-y-3 font-serif text-[16px] leading-[1.75]">
              {paragraphs.map((paragraph, pIdx) => {
                const pSentences = sentencesByParagraph.get(pIdx) ?? [];
                const isActivePara = transcriptSync?.paragraphIndex === pIdx;

                return (
                  <p
                    key={`${pIdx}-${paragraph.slice(0, 16)}`}
                    className={`rounded-lg border-l-2 px-3 py-1.5 ${
                      isActivePara
                        ? "border-accent-amber bg-surface-raised/50"
                        : "border-transparent"
                    }`}
                  >
                    {pSentences.length > 0
                      ? pSentences.map((sentence) => {
                          const isCurrent =
                            isActivePara &&
                            transcriptSync?.sentenceIndex === sentence.sentenceIndex;
                          return (
                            <button
                              key={`${pIdx}-${sentence.sentenceIndex}`}
                              ref={isCurrent ? activeTranscriptSentenceRef : undefined}
                              type="button"
                              disabled={isLoadingAudio || Boolean(loadError)}
                              onClick={() => seekToSecond(sentence.startSec, true)}
                              title={`Bu cümleye git (${formatTime(sentence.startSec)})`}
                              className={`inline cursor-pointer rounded px-0.5 text-left transition-colors hover:bg-accent-amber-soft/70 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-55 ${
                                isCurrent
                                  ? "bg-accent-amber-soft font-medium text-ink-primary"
                                  : "text-ink-secondary"
                              }`}
                            >
                              {sentence.text}
                            </button>
                          );
                        })
                      : paragraph}
                  </p>
                );
              })}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
