import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Archive, Check, Palette } from "lucide-react";
import { listAudioInputDevices, MicMonitor } from "./audio/recorder";
import { decodeAudioBytes } from "./audio/syncPlayer";
import {
  computeInlineTextChanges,
  reconcileChangesAfterEdit,
  revertInlineTextChange,
} from "./audio/textDiff";
import type { TextDiffChange } from "./audio/textDiff";
import type { AppliedMicConstraints, MicOptions } from "./audio/types";
import { MixStudio } from "./components/MixStudio";
import { PracticeBooth } from "./components/PracticeBooth";
import { SessionArchive } from "./components/SessionArchive";
import type { AppViewMode } from "./components/SessionArchive";
import {
  EDGE_EN_VOICE_OPTIONS,
  EDGE_TR_VOICE_OPTIONS,
  GEMINI_VOICE_OPTIONS,
  SettingsModal,
} from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { SlidingThumb } from "./components/SlidingIndicator";
import { SourceInputPanel } from "./components/SourceInputPanel";
import type { PolishFeedback } from "./components/SourceInputPanel";
import { SpeechControls } from "./components/SpeechControls";
import type { VuMeterLevels } from "./components/VuMeter";
import { WelcomeOnboardingModal } from "./components/WelcomeOnboardingModal";
import {
  applyUiLanguage,
  getCatalog,
  getStoredUiLanguage,
  interpolate,
  localizeBackendMessage,
  resolveToneLabel,
  resolveTonePresetId,
  UI_LANGUAGES,
  useI18n,
} from "./i18n";
import {
  clearGeminiApiKey,
  clearTtsCache,
  generateSpeechTitle,
  getCacheStats,
  getDailyUsage,
  getSettings,
  isTauriRuntime,
  listSessions,
  listenTtsProgress,
  pickExternalAudioFile,
  pickSourceFile,
  polishSpeechText,
  prepareTts,
  readBinaryFile,
  readExternalAudioFile,
  readSourceFile,
  saveSettings,
  setGeminiApiKey,
  trashAllSessions,
  trashSession,
} from "./lib/tauriApi";
import {
  applyAnimationsEnabled,
  applyTheme,
  getStoredAnimationsEnabled,
  getStoredTheme,
  getStoredUiMode,
  saveStoredUiMode,
  THEME_PRESETS,
  UI_MODE_OPTIONS,
} from "./lib/theme";
import {
  DEFAULT_APP_SETTINGS,
  normalizeEdgeVoiceEn,
  SAMPLE_SPEECH,
  SAMPLE_SPEECH_TR,
  TONE_PRESETS,
} from "./types/app";
import type {
  AppSettings,
  AudioInputDevice,
  CacheStats,
  DailyUsageStats,
  LanguageDirection,
  SessionMetadata,
  SpeedLevel,
  ThemeId,
  TtsEngine,
  TtsProgressEvent,
  TtsResult,
  UiLanguage,
  UiMode,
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

function hasStoredGeminiKey(appSettings: AppSettings): boolean {
  return Boolean(appSettings.hasApiKey || appSettings.geminiApiKey.trim().length > 0);
}

function canRestoreFocusTo(el: HTMLElement | null): el is HTMLElement {
  if (
    !el ||
    el === document.body ||
    el === document.documentElement ||
    !el.isConnected ||
    el.hasAttribute("disabled") ||
    el.closest("[inert]")
  ) {
    return false;
  }
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.inert) {
      return false;
    }
    cur = cur.parentElement;
  }
  return true;
}

function getLocalDateKey(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function createEmptyDailyUsage(): DailyUsageStats {
  return {
    date: getLocalDateKey(),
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

function resolveExternalAudioMime(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith(".wav")) {
    return "audio/wav";
  }
  if (lower.endsWith(".m4a")) {
    return "audio/mp4";
  }
  if (lower.endsWith(".ogg")) {
    return "audio/ogg";
  }
  if (lower.endsWith(".flac")) {
    return "audio/flac";
  }
  return "audio/mpeg";
}

function resolveToneRequestKey(presetId: string, customTone: string): string {
  const trimmed = customTone.trim();
  if (trimmed.length > 0) {
    return trimmed;
  }
  return presetId;
}

export function App() {
  const { lang, setLang, messages, t, format } = useI18n();
  const langRef = useRef<UiLanguage>(lang);
  langRef.current = lang;
  const [activeView, setActiveView] = useState<AppViewMode>("studio");
  const [studioStage, setStudioStage] = useState<StudioStage>("setup");

  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_APP_SETTINGS,
    theme: getStoredTheme(),
    uiMode: getStoredUiMode(),
    uiLanguage: getStoredUiLanguage(),
    animationsEnabled: getStoredAnimationsEnabled(),
  }));
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [cacheStatsLoaded, setCacheStatsLoaded] = useState(false);
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [dailyUsage, setDailyUsage] = useState<DailyUsageStats | null>(null);
  const [sessions, setSessions] = useState<SessionMetadata[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  const [isWelcomeOpen, setIsWelcomeOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [expandSettingsApiGuide, setExpandSettingsApiGuide] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(
    () => getStoredUiMode() === "simple",
  );
  const [isThemePopoverOpen, setIsThemePopoverOpen] = useState(false);
  const [blindMode, setBlindMode] = useState(false);
  const [externalAudio, setExternalAudio] = useState<{
    name: string;
    path: string;
    bytes: Uint8Array;
    durationSec: number;
  } | null>(null);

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
  const [isMicMonitoring, setIsMicMonitoring] = useState(false);
  const [isLoopbackEnabled, setIsLoopbackEnabled] = useState(false);
  const [appliedConstraints, setAppliedConstraints] = useState<AppliedMicConstraints | null>(null);

  const [echoCancellation, setEchoCancellation] = useState(false);
  const [autoGainControl, setAutoGainControl] = useState(false);
  const [noiseSuppression, setNoiseSuppression] = useState(false);

  const [isPreparingTts, setIsPreparingTts] = useState(false);
  const [ttsProgress, setTtsProgress] = useState<TtsProgressEvent | null>(null);
  const [isStartingPractice, setIsStartingPractice] = useState(false);

  useEffect(() => {
    if (!isPreparingTts) {
      setTtsProgress(null);
      return;
    }
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void listenTtsProgress((event) => {
      if (!cancelled) {
        setTtsProgress(event);
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isPreparingTts]);
  const [isLoadingSourceFile, setIsLoadingSourceFile] = useState(false);
  const [isLoadingExternalAudio, setIsLoadingExternalAudio] = useState(false);
  const [isExportingMix, setIsExportingMix] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [preparedAudio, setPreparedAudio] = useState<PreparedAudioState | null>(null);
  const [hasUnsavedMix, setHasUnsavedMix] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<PendingNavigation | null>(null);

  const micMonitorRef = useRef<MicMonitor | null>(null);
  const vuSubscribersRef = useRef<Set<(levels: VuMeterLevels) => void>>(new Set());
  const prepareReqIdRef = useRef(0);
  const polishReqIdRef = useRef(0);
  const sourceFileReqIdRef = useRef(0);
  const retryExternalReqIdRef = useRef(0);
  const autoTitleReqIdRef = useRef(0);
  const settingsLoadedOkRef = useRef(false);
  const dailyUsageDateRef = useRef<string | null>(null);
  dailyUsageDateRef.current = dailyUsage?.date ?? null;
  const pendingRetryPrepareErrorRef = useRef<string | null>(null);
  const awaitingRetryEffectFlushRef = useRef<boolean>(false);
  const unsavedDialogRef = useRef<HTMLDivElement | null>(null);
  const prevFocusedBeforeUnsavedRef = useRef<HTMLElement | null>(null);
  const loopbackRef = useRef<boolean>(false);
  const prevUiModeRef = useRef<UiMode>(settings.uiMode);
  const themePopoverRef = useRef<HTMLDivElement | null>(null);
  const themeButtonRef = useRef<HTMLButtonElement | null>(null);
  const uiModeGroupRef = useRef<HTMLDivElement | null>(null);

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
  const filePickerTriggerRef = useRef<(() => void) | null>(null);
  const isSettingsBusyRef = useRef<boolean>(false);
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;
  const engineRef = useRef<TtsEngine>(engine);
  engineRef.current = engine;
  const sessionsRef = useRef<SessionMetadata[]>(sessions);
  sessionsRef.current = sessions;
  const selectedSessionIdRef = useRef<string | null>(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;
  const sourceTextRef = useRef<string>(sourceText);
  sourceTextRef.current = sourceText;
  const sourceTitleRef = useRef<string>(sourceTitle);
  sourceTitleRef.current = sourceTitle;
  const inlineChangesRef = useRef<TextDiffChange[]>(inlineChanges);
  inlineChangesRef.current = inlineChanges;
  const activeViewRef = useRef<AppViewMode>(activeView);
  activeViewRef.current = activeView;
  const studioStageRef = useRef<StudioStage>(studioStage);
  studioStageRef.current = studioStage;

  const handleSettingsBusyChange = useCallback((busy: boolean) => {
    isSettingsBusyRef.current = busy;
  }, []);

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

  const reloadSessionsAndCache = useCallback(async (): Promise<SessionMetadata[]> => {
    const [sessionsRes, cacheRes] = await Promise.allSettled([
      listSessions(),
      getCacheStats(),
    ]);
    if (sessionsRes.status === "fulfilled") {
      sessionsRef.current = sessionsRes.value;
      setSessions(sessionsRes.value);
      setSelectedSessionId((current) => {
        if (current && sessionsRes.value.some((item) => item.id === current)) {
          selectedSessionIdRef.current = current;
          return current;
        }
        const fallbackId = sessionsRes.value[0]?.id ?? null;
        selectedSessionIdRef.current = fallbackId;
        return fallbackId;
      });
    } else {
      sessionsRef.current = [];
      setSessions([]);
      selectedSessionIdRef.current = null;
      setSelectedSessionId(null);
    }
    if (cacheRes.status === "fulfilled") {
      setCacheStats(cacheRes.value);
    }
    setCacheStatsLoaded(true);
    return sessionsRes.status === "fulfilled" ? sessionsRes.value : [];
  }, []);

  const refreshDiagnostics = useCallback(async () => {
    const [cacheRes] = await Promise.allSettled([
      isTauriRuntime() ? getCacheStats() : Promise.resolve(null),
      refreshDailyUsage(),
    ]);
    if (cacheRes.status === "fulfilled" && cacheRes.value !== null) {
      setCacheStats(cacheRes.value);
      setCacheStatsLoaded(true);
    }
  }, [refreshDailyUsage]);

  useEffect(() => {
    let cancelled = false;

    const boot = async () => {
      const [settingsRes, sessionsRes, cacheRes, usageRes] = await Promise.allSettled([
        getSettings(),
        listSessions(),
        getCacheStats(),
        getDailyUsage(),
      ]);
      if (cancelled) {
        return;
      }

      let resolvedLang: UiLanguage = getStoredUiLanguage();
      if (settingsRes.status === "fulfilled") {
        settingsLoadedOkRef.current = true;
        const rawEdgeVoiceEn = settingsRes.value.defaultEdgeVoiceEn;
        const normalizedEdgeVoiceEn = normalizeEdgeVoiceEn(rawEdgeVoiceEn);
        const didMigrateEdgeVoice =
          rawEdgeVoiceEn.trim() !== normalizedEdgeVoiceEn;
        const normalizedSettings: AppSettings = {
          ...DEFAULT_APP_SETTINGS,
          ...settingsRes.value,
          defaultEdgeVoiceEn: normalizedEdgeVoiceEn,
        };
        if (didMigrateEdgeVoice) {
          void saveSettings({ ...normalizedSettings, geminiApiKey: "" }).catch(() => undefined);
        }
        resolvedLang = normalizedSettings.uiLanguage;
        applyTheme(normalizedSettings.theme);
        saveStoredUiMode(normalizedSettings.uiMode);
        applyUiLanguage(normalizedSettings.uiLanguage);
        setLang(normalizedSettings.uiLanguage);
        applyAnimationsEnabled(normalizedSettings.animationsEnabled);
        const hasKey = hasStoredGeminiKey(normalizedSettings);
        settingsRef.current = normalizedSettings;
        setSettings(normalizedSettings);
        setSelectedMicId(normalizedSettings.preferredMicId);
        setEchoCancellation(normalizedSettings.echoCancellation);
        setAutoGainControl(normalizedSettings.autoGainControl);
        setNoiseSuppression(normalizedSettings.noiseSuppression);
        setHideTextDuringPractice(normalizedSettings.hideTextDuringPractice);
        if (normalizedSettings.defaultGeminiModel === "gemini-3.8-flash-tts" && hasKey) {
          engineRef.current = "gemini-flash";
          setEngine("gemini-flash");
        } else if (normalizedSettings.onboardingCompleted && !hasKey) {
          engineRef.current = "edge";
          setEngine("edge");
        }
        if (!normalizedSettings.onboardingCompleted && !hasKey) {
          setIsWelcomeOpen(true);
        }
      } else {
        settingsLoadedOkRef.current = false;
        const fallbackSettings: AppSettings = {
          ...DEFAULT_APP_SETTINGS,
          theme: getStoredTheme(),
          uiMode: getStoredUiMode(),
          uiLanguage: getStoredUiLanguage(),
          animationsEnabled: getStoredAnimationsEnabled(),
        };
        resolvedLang = fallbackSettings.uiLanguage;
        applyUiLanguage(fallbackSettings.uiLanguage);
        setLang(fallbackSettings.uiLanguage);
        applyAnimationsEnabled(fallbackSettings.animationsEnabled);
        settingsRef.current = fallbackSettings;
        setSettings(fallbackSettings);
        setIsWelcomeOpen(true);
      }

      if (sessionsRes.status === "fulfilled") {
        sessionsRef.current = sessionsRes.value;
        setSessions(sessionsRes.value);
        if (sessionsRes.value.length > 0) {
          selectedSessionIdRef.current = sessionsRes.value[0].id;
          setSelectedSessionId(sessionsRes.value[0].id);
        }
      } else if (isTauriRuntime()) {
        const bootCatalog = getCatalog(resolvedLang);
        const msg =
          sessionsRes.reason instanceof Error
            ? interpolate(bootCatalog.app.errors.archiveLoadFailedWithReason, {
                reason: localizeBackendMessage(sessionsRes.reason.message, resolvedLang),
              })
            : bootCatalog.app.errors.archiveLoadFailed;
        pendingRetryPrepareErrorRef.current = msg;
        setPrepareError(msg);
      }

      if (cacheRes.status === "fulfilled") {
        setCacheStats(cacheRes.value);
      }

      if (usageRes.status === "fulfilled") {
        setDailyUsage(usageRes.value);
      } else {
        setDailyUsage(createEmptyDailyUsage());
      }

      setCacheStatsLoaded(true);
      await refreshDevices();
    };

    void boot();
    return () => {
      cancelled = true;
    };
  }, [refreshDevices, setLang]);

  useEffect(() => {
    const handleWindowFocus = () => {
      if (dailyUsageDateRef.current && dailyUsageDateRef.current !== getLocalDateKey()) {
        void refreshDailyUsage();
      }
    };
    window.addEventListener("focus", handleWindowFocus);
    return () => window.removeEventListener("focus", handleWindowFocus);
  }, [refreshDailyUsage]);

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
      emitVuLevels({ rms: 0, peak: 0, clipped: false });
      return;
    }

    let cancelled = false;
    const monitor = new MicMonitor();
    micMonitorRef.current = monitor;

    const startMonitor = async () => {
      setMicError(null);
      try {
        const applied = await monitor.start(
          {
            ...micOptions,
            onDeviceLost: () => {
              if (!cancelled && micMonitorRef.current === monitor) {
                monitor.setMonitorOutput(false);
                void monitor.stop();
                setIsMicMonitoring(false);
                setAppliedConstraints(null);
                loopbackRef.current = false;
                setIsLoopbackEnabled(false);
                emitVuLevels({ rms: 0, peak: 0, clipped: false });
                setMicError(getCatalog(langRef.current).app.errors.micDisconnected);
              }
            },
          },
          (levels) => {
            if (!cancelled) {
              emitVuLevels({ rms: levels.rms, peak: levels.peak, clipped: levels.clipping });
            }
          },
          loopbackRef.current,
        );
        if (cancelled) {
          monitor.setMonitorOutput(false);
          void monitor.stop();
          return;
        }
        setIsMicMonitoring(true);
        setAppliedConstraints(applied);
        const updatedDevices = await listAudioInputDevices();
        if (!cancelled && updatedDevices.length > 0) {
          setDevices(updatedDevices);
        }
      } catch (err) {
        if (!cancelled) {
          setIsMicMonitoring(false);
          setAppliedConstraints(null);
          loopbackRef.current = false;
          setIsLoopbackEnabled(false);
          setMicError(
            err instanceof Error
              ? localizeBackendMessage(err.message, langRef.current)
              : getCatalog(langRef.current).app.errors.micAccessFailed,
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
  }, [activeView, studioStage, micOptions, micRetryNonce, emitVuLevels]);

  const handleToggleLoopback = useCallback((enabled: boolean) => {
    loopbackRef.current = enabled;
    setIsLoopbackEnabled(enabled);
    micMonitorRef.current?.setMonitorOutput(enabled);
  }, []);

  useEffect(() => {
    const prev = prevUiModeRef.current;
    const next = settings.uiMode;
    if (prev === next) {
      return;
    }
    prevUiModeRef.current = next;

    if (next === "simple") {
      if (loopbackRef.current) {
        handleToggleLoopback(false);
      }
      setBlindMode(false);
      setIsSidebarCollapsed(true);
    } else if (prev === "simple") {
      setIsSidebarCollapsed(false);
    }
  }, [handleToggleLoopback, settings.uiMode]);

  useEffect(() => {
    awaitingRetryEffectFlushRef.current = false;
    prepareReqIdRef.current += 1;
    setIsPreparingTts(false);
    setPreparedAudio(null);
    if (pendingRetryPrepareErrorRef.current !== null) {
      setPrepareError(pendingRetryPrepareErrorRef.current);
      pendingRetryPrepareErrorRef.current = null;
    } else {
      setPrepareError(null);
    }
  }, [
    sourceText,
    language,
    speed,
    tonePresetId,
    customTone,
    engine,
    settings.defaultEdgeVoiceEn,
    settings.defaultEdgeVoiceTr,
    settings.defaultGeminiVoice,
    settings.defaultGeminiModel,
    settings.hasApiKey,
    settings.apiKeyHint,
  ]);

  useEffect(() => {
    awaitingRetryEffectFlushRef.current = false;
    pendingRetryPrepareErrorRef.current = null;
  });

  useEffect(() => {
    pendingRetryPrepareErrorRef.current = null;
  }, [activeView, studioStage, prepareError]);

  useEffect(() => {
    polishReqIdRef.current += 1;
    setIsPolishing(false);
  }, [language, tonePresetId, customTone]);

  useEffect(() => {
    if (activeView !== "studio" || studioStage !== "setup") {
      sourceFileReqIdRef.current += 1;
      setIsLoadingSourceFile(false);
      retryExternalReqIdRef.current += 1;
      setIsLoadingExternalAudio(false);
      prepareReqIdRef.current += 1;
      setIsPreparingTts(false);
    }
    if (activeView !== "archive") {
      setIsExportingMix(false);
    }
  }, [activeView, studioStage]);

  useEffect(() => {
    if (externalAudio !== null) {
      prepareReqIdRef.current += 1;
      setIsPreparingTts(false);
      setPreparedAudio(null);
      setPrepareError(null);
    }
  }, [externalAudio]);

  const triggerAutoTitleIfBlank = useCallback(
    (textForTitle: string, dir: LanguageDirection) => {
      if (
        sourceTitleRef.current.trim().length > 0 ||
        !hasStoredGeminiKey(settingsRef.current) ||
        !isTauriRuntime()
      ) {
        return;
      }

      const reqId = ++autoTitleReqIdRef.current;

      void generateSpeechTitle(textForTitle, dir)
        .then((generated) => {
          if (
            autoTitleReqIdRef.current === reqId &&
            sourceTextRef.current.trim() === textForTitle &&
            generated &&
            generated.trim().length > 0 &&
            sourceTitleRef.current.trim().length === 0
          ) {
            setSourceTitle(generated.trim());
          }
        })
        .catch(() => null)
        .finally(() => {
          void refreshDailyUsage();
        });
    },
    [refreshDailyUsage],
  );

  const handleSourceTextChange = useCallback((nextText: string) => {
    sourceFileReqIdRef.current += 1;
    setIsLoadingSourceFile(false);
    polishReqIdRef.current += 1;
    setIsPolishing(false);
    const prevText = sourceTextRef.current;
    setSourceText(nextText);
    if (nextText.trim().length === 0) {
      autoTitleReqIdRef.current += 1;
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
    if (activeViewRef.current !== "studio" || studioStageRef.current !== "setup") {
      return;
    }
    sourceFileReqIdRef.current += 1;
    setIsLoadingSourceFile(false);
    polishReqIdRef.current += 1;
    autoTitleReqIdRef.current += 1;
    setIsPolishing(false);
    setSourceText(loadedText);
    if (loadedTitle.length > 0) {
      setSourceTitle(loadedTitle);
    }
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
  }, []);

  const handleLoadSourceFile = useCallback(async (): Promise<boolean> => {
    if (
      isLoadingSourceFile ||
      isLoadingExternalAudio ||
      isPreparingTts ||
      isPolishing ||
      isStartingPractice
    ) {
      return false;
    }
    retryExternalReqIdRef.current += 1;
    setIsLoadingExternalAudio(false);
    const reqId = ++sourceFileReqIdRef.current;
    setIsLoadingSourceFile(true);
    try {
      const path = await pickSourceFile();
      if (
        !path ||
        sourceFileReqIdRef.current !== reqId ||
        activeViewRef.current !== "studio" ||
        studioStageRef.current !== "setup"
      ) {
        return false;
      }
      const doc = await readSourceFile(path);
      if (
        sourceFileReqIdRef.current !== reqId ||
        activeViewRef.current !== "studio" ||
        studioStageRef.current !== "setup"
      ) {
        return false;
      }
      handleFileTextLoaded(doc.text, doc.title.trim());
      return true;
    } catch (err) {
      if (
        sourceFileReqIdRef.current === reqId &&
        activeViewRef.current === "studio" &&
        studioStageRef.current === "setup"
      ) {
        throw err;
      }
      return false;
    } finally {
      if (sourceFileReqIdRef.current === reqId) {
        setIsLoadingSourceFile(false);
      }
    }
  }, [
    handleFileTextLoaded,
    isLoadingExternalAudio,
    isLoadingSourceFile,
    isPolishing,
    isPreparingTts,
    isStartingPractice,
  ]);

  const handlePickExternalAudio = useCallback(async () => {
    if (isLoadingExternalAudio || isPreparingTts || isPolishing || isStartingPractice) {
      return;
    }
    sourceFileReqIdRef.current += 1;
    setIsLoadingSourceFile(false);
    const reqId = ++retryExternalReqIdRef.current;
    setIsLoadingExternalAudio(false);
    setPrepareError(null);
    try {
      const pickedPath = await pickExternalAudioFile();
      if (
        !pickedPath ||
        retryExternalReqIdRef.current !== reqId ||
        studioStageRef.current !== "setup" ||
        activeViewRef.current !== "studio"
      ) {
        return;
      }
      setIsLoadingExternalAudio(true);
      try {
        const bytes = await readExternalAudioFile(pickedPath);
        const decoded = await decodeAudioBytes(bytes);
        if (
          retryExternalReqIdRef.current !== reqId ||
          studioStageRef.current !== "setup" ||
          activeViewRef.current !== "studio"
        ) {
          return;
        }
        const name = pickedPath.split(/[\\/]/).pop() ?? pickedPath;
        setPreparedAudio(null);
        setExternalAudio({ name, path: pickedPath, bytes, durationSec: decoded.duration });
        if (sourceTitleRef.current.trim().length === 0) {
          setSourceTitle(name.replace(/\.[^.]+$/, ""));
        }
      } finally {
        if (retryExternalReqIdRef.current === reqId) {
          setIsLoadingExternalAudio(false);
        }
      }
    } catch (err) {
      if (
        retryExternalReqIdRef.current === reqId &&
        studioStageRef.current === "setup" &&
        activeViewRef.current === "studio"
      ) {
        setPrepareError(
          err instanceof Error
            ? format.backendMessage(err.message)
            : messages.app.errors.externalAudioLoadFailed,
        );
      }
    }
  }, [
    format,
    isLoadingExternalAudio,
    isPolishing,
    isPreparingTts,
    isStartingPractice,
    messages.app.errors.externalAudioLoadFailed,
  ]);

  const handleExternalAudioFileSelected = useCallback(
    async (file: File) => {
      if (isLoadingExternalAudio || isPreparingTts || isPolishing || isStartingPractice) {
        return;
      }
      sourceFileReqIdRef.current += 1;
      setIsLoadingSourceFile(false);
      const reqId = ++retryExternalReqIdRef.current;
      setIsLoadingExternalAudio(false);
      if (isTauriRuntime()) {
        setPrepareError(messages.app.errors.externalAudioDropDesktop);
        return;
      }
      setPrepareError(null);
      setIsLoadingExternalAudio(true);
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const decoded = await decodeAudioBytes(bytes);
        if (
          retryExternalReqIdRef.current !== reqId ||
          studioStageRef.current !== "setup" ||
          activeViewRef.current !== "studio"
        ) {
          return;
        }
        setPreparedAudio(null);
        setExternalAudio({
          name: file.name,
          path: file.name,
          bytes,
          durationSec: decoded.duration,
        });
        if (sourceTitleRef.current.trim().length === 0) {
          setSourceTitle(file.name.replace(/\.[^.]+$/, ""));
        }
      } catch (err) {
        if (
          retryExternalReqIdRef.current === reqId &&
          studioStageRef.current === "setup" &&
          activeViewRef.current === "studio"
        ) {
          setPrepareError(
            err instanceof Error
              ? format.backendMessage(err.message)
              : messages.app.errors.externalAudioReadFailed,
          );
        }
      } finally {
        if (retryExternalReqIdRef.current === reqId) {
          setIsLoadingExternalAudio(false);
        }
      }
    },
    [
      format,
      isLoadingExternalAudio,
      isPolishing,
      isPreparingTts,
      isStartingPractice,
      messages.app.errors.externalAudioDropDesktop,
      messages.app.errors.externalAudioReadFailed,
    ],
  );

  const handleClearExternalAudio = useCallback(() => {
    if (isPreparingTts || isStartingPractice || isLoadingExternalAudio) {
      return;
    }
    retryExternalReqIdRef.current += 1;
    setIsLoadingExternalAudio(false);
    setExternalAudio(null);
    setPreparedAudio(null);
  }, [isLoadingExternalAudio, isPreparingTts, isStartingPractice]);

  const handleSelectSampleSpeech = useCallback(
    (sample: { title: string; text: string; language: LanguageDirection }) => {
      sourceFileReqIdRef.current += 1;
      setIsLoadingSourceFile(false);
      retryExternalReqIdRef.current += 1;
      setIsLoadingExternalAudio(false);
      polishReqIdRef.current += 1;
      autoTitleReqIdRef.current += 1;
      setIsPolishing(false);
      setExternalAudio(null);
      setSourceTitle(sample.title);
      setSourceText(sample.text);
      setLanguage(sample.language);
      setPrePolishText(null);
      setInlineChanges([]);
      setPolishFeedback(null);
      setPolishError(null);
    },
    [],
  );

  const handleLoadSampleSpeech = useCallback(() => {
    sourceFileReqIdRef.current += 1;
    setIsLoadingSourceFile(false);
    retryExternalReqIdRef.current += 1;
    setIsLoadingExternalAudio(false);
    polishReqIdRef.current += 1;
    autoTitleReqIdRef.current += 1;
    setIsPolishing(false);
    const sample = language === "tr-en" ? SAMPLE_SPEECH_TR : SAMPLE_SPEECH;
    setExternalAudio(null);
    setSourceTitle(
      language === "tr-en" ? messages.samples.warmupTrTitle : messages.samples.warmupEnTitle,
    );
    setSourceText(sample.text);
    setLanguage(sample.language);
    setSpeed(sample.speed);
    setTonePresetId(sample.tonePresetId);
    setCustomTone("");
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
  }, [language, messages.samples.warmupEnTitle, messages.samples.warmupTrTitle]);

  const handlePolishSpeech = useCallback(async () => {
    if (
      sourceText.trim().length === 0 ||
      isPolishing ||
      isPreparingTts ||
      isLoadingSourceFile ||
      isLoadingExternalAudio
    ) {
      return;
    }

    const originalSnapshot = sourceText;
    const reqId = ++polishReqIdRef.current;
    setIsPolishing(true);
    setPolishError(null);

    try {
      if (!isTauriRuntime()) {
        const cleaned = polishSpeechBrowserFallback(originalSnapshot);
        if (polishReqIdRef.current !== reqId) {
          return;
        }
        const didChange = cleaned !== originalSnapshot;
        const changes = computeInlineTextChanges(originalSnapshot, cleaned);
        setPrePolishText(didChange ? originalSnapshot : null);
        setSourceText(cleaned);
        sourceTextRef.current = cleaned;
        setInlineChanges(changes);
        setPolishFeedback({
          mode: "local",
          notice: messages.app.keylessPolishNotice,
          unchanged: !didChange,
        });
        if (cleaned.trim().length > 0) {
          triggerAutoTitleIfBlank(cleaned.trim(), language);
        }
        return;
      }

      const result = await polishSpeechText({
        text: originalSnapshot,
        language,
        tone: resolveToneRequestKey(tonePresetId, customTone),
      });
      if (polishReqIdRef.current !== reqId) {
        return;
      }

      const didChange = result.text !== originalSnapshot;
      const changes = computeInlineTextChanges(originalSnapshot, result.text);
      setPrePolishText(didChange ? originalSnapshot : null);
      setSourceText(result.text);
      sourceTextRef.current = result.text;
      setInlineChanges(changes);
      setPolishFeedback({
        mode: result.mode,
        notice: result.notice ? format.backendMessage(result.notice) : null,
        unchanged: !didChange,
      });
      if (result.text.trim().length > 0) {
        triggerAutoTitleIfBlank(result.text.trim(), language);
      }
      await refreshDailyUsage();
    } catch (err) {
      if (polishReqIdRef.current === reqId) {
        setPolishError(
          err instanceof Error
            ? format.backendMessage(err.message)
            : messages.app.errors.polishFailed,
        );
      }
    } finally {
      if (polishReqIdRef.current === reqId) {
        setIsPolishing(false);
      }
    }
  }, [
    customTone,
    format,
    isLoadingExternalAudio,
    isLoadingSourceFile,
    isPolishing,
    isPreparingTts,
    language,
    messages.app.errors.polishFailed,
    messages.app.keylessPolishNotice,
    refreshDailyUsage,
    sourceText,
    tonePresetId,
    triggerAutoTitleIfBlank,
  ]);

  const handleUndoPolish = useCallback(() => {
    if (prePolishText === null || isPreparingTts || isStartingPractice || isLoadingExternalAudio) {
      return;
    }
    polishReqIdRef.current += 1;
    setIsPolishing(false);
    setSourceText(prePolishText);
    setPrePolishText(null);
    setInlineChanges([]);
    setPolishFeedback(null);
    setPolishError(null);
  }, [isLoadingExternalAudio, isPreparingTts, isStartingPractice, prePolishText]);

  const handleRevertSingleChange = useCallback(
    (changeId: string) => {
      if (isPreparingTts || isStartingPractice || isLoadingExternalAudio) {
        return;
      }
      polishReqIdRef.current += 1;
      setIsPolishing(false);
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
    },
    [isLoadingExternalAudio, isPreparingTts, isStartingPractice],
  );

  const handlePrepareSpeech = useCallback(async (): Promise<PreparedAudioState | null> => {
    if (sourceText.trim().length === 0) {
      setPrepareError(messages.app.errors.prepareEmptyText);
      return null;
    }
    if (isPreparingTts || isPolishing || isLoadingSourceFile || isLoadingExternalAudio) {
      return null;
    }

    const reqId = ++prepareReqIdRef.current;
    retryExternalReqIdRef.current += 1;
    setIsLoadingExternalAudio(false);
    setExternalAudio(null);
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

      if (prepareReqIdRef.current !== reqId) {
        return null;
      }

      const nextPrepared: PreparedAudioState = {
        result,
        bytes,
        durationSec: decoded.duration,
      };
      setPreparedAudio(nextPrepared);

      const [updatedCache] = await Promise.all([
        getCacheStats().catch(() => null),
        refreshDailyUsage(),
      ]);
      if (updatedCache) {
        setCacheStats(updatedCache);
      }
      return nextPrepared;
    } catch (err) {
      if (prepareReqIdRef.current === reqId) {
        setPrepareError(
          err instanceof Error
            ? format.backendMessage(err.message)
            : messages.app.errors.prepareFailed,
        );
      }
      await refreshDailyUsage();
      return null;
    } finally {
      if (prepareReqIdRef.current === reqId) {
        setIsPreparingTts(false);
      }
    }
  }, [
    customTone,
    engine,
    format,
    isLoadingExternalAudio,
    isLoadingSourceFile,
    isPolishing,
    isPreparingTts,
    language,
    messages.app.errors.prepareEmptyText,
    messages.app.errors.prepareFailed,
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
    if (
      (sourceText.trim().length === 0 && !externalAudio) ||
      isPreparingTts ||
      isPolishing ||
      isStartingPractice ||
      isLoadingSourceFile ||
      isLoadingExternalAudio
    ) {
      return;
    }

    if (externalAudio !== null && isTauriRuntime() && !/[\\/]/.test(externalAudio.path)) {
      setPrepareError(messages.app.errors.externalAudioPathInvalid);
      return;
    }

    setIsStartingPractice(true);
    try {
      let readyAudio = preparedAudio;
      if (externalAudio !== null) {
        const mimeType = resolveExternalAudioMime(externalAudio.name);
        readyAudio = {
          result: {
            cacheKey: `external-${externalAudio.name}`,
            audioPath: externalAudio.path,
            mimeType,
            fromCache: true,
            engineUsed: "external",
            fallbackNotice: null,
            chunks: [],
          },
          bytes: externalAudio.bytes,
          durationSec: externalAudio.durationSec,
        };
        setPreparedAudio(readyAudio);
      } else if (!readyAudio) {
        readyAudio = await handlePrepareSpeech();
        if (!readyAudio) {
          return;
        }
      }

      if (activeViewRef.current !== "studio") {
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

      if (activeViewRef.current !== "studio") {
        return;
      }

      setIsSettingsOpen(false);
      setIsShortcutsOpen(false);
      setStudioStage("booth");
    } finally {
      setIsStartingPractice(false);
    }
  }, [
    externalAudio,
    handlePrepareSpeech,
    isLoadingExternalAudio,
    isLoadingSourceFile,
    isPolishing,
    isPreparingTts,
    isStartingPractice,
    messages.app.errors.externalAudioPathInvalid,
    preparedAudio,
    sourceText,
  ]);

  const completeOnboarding = useCallback((openGeminiGuide: boolean) => {
    setIsWelcomeOpen(false);
    if (!openGeminiGuide) {
      engineRef.current = "edge";
      setEngine("edge");
    }
    const next: AppSettings = { ...settingsRef.current, onboardingCompleted: true };
    settingsRef.current = next;
    setSettings(next);
    if (settingsLoadedOkRef.current) {
      void saveSettings({ ...next, geminiApiKey: "" }).catch(() => undefined);
    }
    if (openGeminiGuide) {
      setExpandSettingsApiGuide(true);
      setIsSettingsOpen(true);
    }
  }, []);

  const anyModalOpen = isWelcomeOpen || isSettingsOpen || isShortcutsOpen || pendingNavigation !== null;
  const isBoothView = activeView === "studio" && studioStage === "booth" && preparedAudio !== null;
  const isUiModeLocked =
    isRecording || isStartingPractice || isExportingMix || isPreparingTts;
  const isUiModeLockedRef = useRef(isUiModeLocked);
  isUiModeLockedRef.current = isUiModeLocked;

  useEffect(() => {
    if (anyModalOpen || isBoothView) {
      setIsThemePopoverOpen(false);
    }
  }, [anyModalOpen, isBoothView]);

  useEffect(() => {
    if (!isThemePopoverOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (
        themePopoverRef.current &&
        event.target instanceof Node &&
        !themePopoverRef.current.contains(event.target)
      ) {
        setIsThemePopoverOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIsThemePopoverOpen(false);
        themeButtonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isThemePopoverOpen]);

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

  useEffect(() => {
    if (studioStage === "booth" && !preparedAudio) {
      setStudioStage("setup");
    }
  }, [studioStage, preparedAudio]);

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }
    prevFocusedBeforeUnsavedRef.current = document.activeElement as HTMLElement | null;
    const focusableSelector =
      'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';
    const getLiveFocusables = (container: HTMLElement) =>
      Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter(
        (el) => el.getClientRects().length > 0,
      );

    const initialDialog = unsavedDialogRef.current;
    if (initialDialog) {
      const initialFocusables = getLiveFocusables(initialDialog);
      if (initialFocusables.length > 0) {
        initialFocusables[0].focus();
      } else {
        initialDialog.focus();
      }
    }

    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setPendingNavigation(null);
        return;
      }
      if (event.key === "Tab") {
        const dialog = unsavedDialogRef.current;
        if (!dialog) {
          return;
        }
        const focusables = getLiveFocusables(dialog);
        if (focusables.length === 0) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey) {
          if (document.activeElement === first || !dialog.contains(document.activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("keydown", handleKey);
      const prev = prevFocusedBeforeUnsavedRef.current;
      if (canRestoreFocusTo(prev)) {
        prev.focus();
      } else {
        const mainEl = document.querySelector("main");
        if (!mainEl?.inert && !mainEl?.hasAttribute("inert")) {
          document
            .querySelector<HTMLElement>(
              'main button:not([disabled]):not([tabindex="-1"]), aside button:not([disabled]):not([tabindex="-1"])',
            )
            ?.focus();
        }
      }
    };
  }, [pendingNavigation]);

  useEffect(() => {
    const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      const hasCommandMod = isApple ? event.metaKey : event.ctrlKey;

      if (hasCommandMod && event.key === ",") {
        event.preventDefault();
        if (
          !isRecording &&
          !isBoothView &&
          !isStartingPractice &&
          !isExportingMix &&
          !isWelcomeOpen &&
          pendingNavigation === null &&
          !(isSettingsOpen && isSettingsBusyRef.current)
        ) {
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
          if (
            (sourceText.trim().length > 0 || externalAudio !== null) &&
            !isPreparingTts &&
            !isPolishing &&
            !isStartingPractice &&
            !isLoadingSourceFile &&
            !isLoadingExternalAudio
          ) {
            void handleStartPractice();
          }
        } else if (
          sourceText.trim().length > 0 &&
          !isPreparingTts &&
          !isPolishing &&
          !isStartingPractice &&
          !isLoadingSourceFile &&
          !isLoadingExternalAudio
        ) {
          void handlePrepareSpeech();
        }
        return;
      }

      if (isSetupVisible && hasCommandMod && !event.shiftKey && (event.key === "o" || event.key === "O")) {
        event.preventDefault();
        if (
          !isPreparingTts &&
          !isPolishing &&
          !isStartingPractice &&
          !isLoadingSourceFile &&
          !isLoadingExternalAudio
        ) {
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

      if (
        event.key === "?" &&
        !isRecording &&
        !isBoothView &&
        !isStartingPractice &&
        !isExportingMix &&
        !isWelcomeOpen &&
        !isSettingsOpen &&
        pendingNavigation === null
      ) {
        event.preventDefault();
        setIsShortcutsOpen((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [
    activeView,
    anyModalOpen,
    externalAudio,
    handlePrepareSpeech,
    handleStartPractice,
    isBoothView,
    isExportingMix,
    isLoadingExternalAudio,
    isLoadingSourceFile,
    isPolishing,
    isPreparingTts,
    isRecording,
    isSettingsOpen,
    isStartingPractice,
    isWelcomeOpen,
    pendingNavigation,
    sourceText,
    studioStage,
  ]);

  const handleSaveApiKey = async (apiKey: string) => {
    const saved = await setGeminiApiKey(apiKey);
    const normalized: AppSettings = { ...DEFAULT_APP_SETTINGS, ...saved };
    settingsLoadedOkRef.current = true;
    settingsRef.current = normalized;
    setSettings(normalized);
    if (hasStoredGeminiKey(normalized)) {
      if (normalized.defaultGeminiModel === "gemini-3.8-flash-tts") {
        engineRef.current = "gemini-flash";
        setEngine("gemini-flash");
      } else if (engineRef.current === "edge") {
        engineRef.current = "gemini-lite";
        setEngine("gemini-lite");
      }
    }
  };

  const handleClearApiKey = async () => {
    const saved = await clearGeminiApiKey();
    const normalized: AppSettings = { ...DEFAULT_APP_SETTINGS, ...saved };
    settingsLoadedOkRef.current = true;
    settingsRef.current = normalized;
    setSettings(normalized);
    if (!hasStoredGeminiKey(normalized)) {
      engineRef.current = "edge";
      setEngine("edge");
    }
  };

  const handleSaveSettings = async (next: AppSettings, pendingApiKey?: string) => {
    const hadKeyBefore = hasStoredGeminiKey(settingsRef.current);
    const prevDefaultGeminiModel = settingsRef.current.defaultGeminiModel;
    const prevOutputDir = settingsRef.current.outputDir ?? null;
    const trimmedKey = pendingApiKey?.trim() ?? "";
    const addedNewKey = trimmedKey.length > 0;

    const payload: AppSettings = {
      ...next,
      theme: settingsRef.current.theme,
      uiMode: settingsRef.current.uiMode,
      uiLanguage: settingsRef.current.uiLanguage,
      animationsEnabled: settingsRef.current.animationsEnabled,
      geminiApiKey: "",
      onboardingCompleted: true,
    };
    const saved = await saveSettings(payload);
    let normalized: AppSettings = { ...DEFAULT_APP_SETTINGS, ...saved };
    applyTheme(normalized.theme);
    saveStoredUiMode(normalized.uiMode);
    applyUiLanguage(normalized.uiLanguage);
    setLang(normalized.uiLanguage);
    applyAnimationsEnabled(normalized.animationsEnabled);
    settingsLoadedOkRef.current = true;
    settingsRef.current = normalized;
    setSettings(normalized);
    if (normalized.preferredMicId) {
      setSelectedMicId(normalized.preferredMicId);
    }
    if (
      (normalized.outputDir ?? null) !== prevOutputDir &&
      (externalAudio !== null || isLoadingExternalAudio)
    ) {
      retryExternalReqIdRef.current += 1;
      setIsLoadingExternalAudio(false);
      setExternalAudio(null);
      setPreparedAudio(null);
      const notice = messages.app.errors.externalAudioClearedDirChange;
      pendingRetryPrepareErrorRef.current = notice;
      setPrepareError(notice);
    }
    if (addedNewKey) {
      try {
        const withKey = await setGeminiApiKey(trimmedKey);
        normalized = { ...DEFAULT_APP_SETTINGS, ...withKey };
        settingsRef.current = normalized;
        setSettings(normalized);
      } catch (err) {
        if ((normalized.outputDir ?? null) !== prevOutputDir) {
          void reloadSessionsAndCache();
        }
        throw err;
      }
    }
    if (hasStoredGeminiKey(normalized)) {
      const currentEngine = engineRef.current;
      const targetGeminiEngine: TtsEngine =
        normalized.defaultGeminiModel === "gemini-3.8-flash-tts"
          ? "gemini-flash"
          : "gemini-lite";
      if (currentEngine === "edge") {
        if (addedNewKey || !hadKeyBefore) {
          engineRef.current = targetGeminiEngine;
          setEngine(targetGeminiEngine);
        }
      } else if (
        addedNewKey ||
        !hadKeyBefore ||
        normalized.defaultGeminiModel !== prevDefaultGeminiModel
      ) {
        engineRef.current = targetGeminiEngine;
        setEngine(targetGeminiEngine);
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
          | "defaultGeminiVoice"
          | "defaultEdgeVoiceEn"
          | "defaultEdgeVoiceTr"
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

  const handleSelectLanguage = useCallback(
    (uiLanguage: UiLanguage) => {
      applyUiLanguage(uiLanguage);
      setLang(uiLanguage);
      const next: AppSettings = { ...settingsRef.current, uiLanguage };
      settingsRef.current = next;
      setSettings(next);
      void saveSettings({ ...next, geminiApiKey: "" }).catch(() => undefined);
    },
    [setLang],
  );

  const handleSelectTheme = useCallback((theme: ThemeId) => {
    applyTheme(theme);
    const next: AppSettings = { ...settingsRef.current, theme };
    settingsRef.current = next;
    setSettings(next);
    void saveSettings({ ...next, geminiApiKey: "" }).catch(() => undefined);
  }, []);

  const handleSelectUiMode = useCallback((uiMode: UiMode) => {
    if (isUiModeLockedRef.current) {
      return;
    }
    saveStoredUiMode(uiMode);
    const next: AppSettings = { ...settingsRef.current, uiMode };
    settingsRef.current = next;
    setSettings(next);
    void saveSettings({ ...next, geminiApiKey: "" }).catch(() => undefined);
  }, []);

  const handleToggleAnimations = useCallback((animationsEnabled: boolean) => {
    applyAnimationsEnabled(animationsEnabled);
    const next: AppSettings = { ...settingsRef.current, animationsEnabled };
    settingsRef.current = next;
    setSettings(next);
    void saveSettings({ ...next, geminiApiKey: "" }).catch(() => undefined);
  }, []);

  const handleClearCache = useCallback(async () => {
    const inBooth =
      activeViewRef.current === "studio" && studioStageRef.current === "booth";
    if (
      isRecording ||
      inBooth ||
      isPreparingTts ||
      isStartingPractice ||
      isLoadingExternalAudio ||
      isExportingMix
    ) {
      throw new Error(messages.app.errors.clearCacheBusy);
    }
    prepareReqIdRef.current += 1;
    setIsClearingCache(true);
    try {
      const nextStats = await clearTtsCache();
      setCacheStats(nextStats);
      setPreparedAudio(null);
      if (studioStage === "booth" || studioStageRef.current === "booth") {
        setStudioStage("setup");
      }
    } finally {
      setIsClearingCache(false);
    }
  }, [
    isExportingMix,
    isLoadingExternalAudio,
    isPreparingTts,
    isRecording,
    isStartingPractice,
    messages.app.errors.clearCacheBusy,
    studioStage,
  ]);

  const selectedSession = useMemo(
    () => sessions.find((item) => item.id === selectedSessionId) ?? sessions[0] ?? null,
    [sessions, selectedSessionId],
  );

  const applyNavigation = useCallback(
    (nav: PendingNavigation) => {
      sourceFileReqIdRef.current += 1;
      setIsLoadingSourceFile(false);
      const retryReqId = ++retryExternalReqIdRef.current;
      setIsLoadingExternalAudio(false);
      awaitingRetryEffectFlushRef.current = false;
      pendingRetryPrepareErrorRef.current = null;
      setHasUnsavedMix(false);
      setPendingNavigation(null);
      if (nav.type === "view") {
        if (nav.view !== "studio") {
          prepareReqIdRef.current += 1;
          setIsPreparingTts(false);
        }
        setActiveView(nav.view);
        if (nav.view === "studio") {
          setStudioStage("setup");
        }
        return;
      }
      if (nav.type === "session") {
        prepareReqIdRef.current += 1;
        setIsPreparingTts(false);
        selectedSessionIdRef.current = nav.session.id;
        setSelectedSessionId(nav.session.id);
        setActiveView("archive");
        return;
      }
      const session = nav.session;
      prepareReqIdRef.current += 1;
      setIsPreparingTts(false);
      polishReqIdRef.current += 1;
      autoTitleReqIdRef.current += 1;
      awaitingRetryEffectFlushRef.current = true;
      setIsPolishing(false);
      setBlindMode(false);
      setExternalAudio(null);
      setSourceTitle(session.sourceTitle);
      setSourceText(session.sourceText);
      const nextLanguage: LanguageDirection = session.language === "tr-en" ? "tr-en" : "en-tr";
      setLanguage(nextLanguage);
      if (isValidSpeedLevel(session.speed)) {
        setSpeed(session.speed);
      }
      const trimmedTone = session.tone.trim();
      const matchedPresetId = resolveTonePresetId(trimmedTone);
      if (matchedPresetId) {
        setTonePresetId(matchedPresetId);
        setCustomTone("");
      } else if (trimmedTone.length > 0) {
        setCustomTone(trimmedTone);
      } else {
        setCustomTone("");
      }
      if (
        session.engineUsed === "gemini-lite" ||
        session.engineUsed === "gemini-flash" ||
        session.engineUsed === "edge"
      ) {
        engineRef.current = session.engineUsed;
        setEngine(session.engineUsed);
      }
      const sessionVoice = session.voice?.trim();
      if (sessionVoice) {
        if (session.engineUsed === "edge") {
          const validEdgeVoices =
            nextLanguage === "tr-en" ? EDGE_TR_VOICE_OPTIONS : EDGE_EN_VOICE_OPTIONS;
          if (validEdgeVoices.some((option) => option.id === sessionVoice)) {
            persistAudioPref(
              nextLanguage === "tr-en"
                ? { defaultEdgeVoiceTr: sessionVoice }
                : { defaultEdgeVoiceEn: sessionVoice },
            );
          }
        } else if (
          (session.engineUsed === "gemini-lite" || session.engineUsed === "gemini-flash") &&
          GEMINI_VOICE_OPTIONS.some((option) => option.id === sessionVoice)
        ) {
          persistAudioPref({ defaultGeminiVoice: sessionVoice });
        }
      }
      setPreparedAudio(null);
      setPrepareError(null);
      setPrePolishText(null);
      setInlineChanges([]);
      setPolishFeedback(null);
      setPolishError(null);
      setStudioStage("setup");
      setActiveView("studio");

      if (session.engineUsed.trim().toLowerCase() === "external") {
        const audioPath = session.originalAudioPath?.trim();
        if (!audioPath) {
          const missingMsg = messages.app.errors.externalAudioMissingOnRetry;
          pendingRetryPrepareErrorRef.current = missingMsg;
          setPrepareError(missingMsg);
          return;
        }
        setIsLoadingExternalAudio(true);
        void (async () => {
          try {
            const bytes = await readBinaryFile(audioPath);
            const decoded = await decodeAudioBytes(bytes);
            if (
              retryExternalReqIdRef.current !== retryReqId ||
              studioStageRef.current !== "setup" ||
              activeViewRef.current !== "studio"
            ) {
              return;
            }
            const fileName = audioPath.split(/[\\/]/).pop() ?? session.sourceTitle;
            setPreparedAudio(null);
            setExternalAudio({
              name: fileName,
              path: audioPath,
              bytes,
              durationSec: decoded.duration,
            });
          } catch (err) {
            if (
              retryExternalReqIdRef.current !== retryReqId ||
              studioStageRef.current !== "setup" ||
              activeViewRef.current !== "studio"
            ) {
              return;
            }
            const msg =
              err instanceof Error
                ? t(messages.app.errors.externalAudioReloadFailedWithReason, {
                    reason: format.backendMessage(err.message),
                  })
                : messages.app.errors.externalAudioReloadFailed;
            if (awaitingRetryEffectFlushRef.current) {
              pendingRetryPrepareErrorRef.current = msg;
            }
            setPrepareError(msg);
          } finally {
            if (retryExternalReqIdRef.current === retryReqId) {
              setIsLoadingExternalAudio(false);
            }
          }
        })();
      }
    },
    [
      format,
      messages.app.errors.externalAudioMissingOnRetry,
      messages.app.errors.externalAudioReloadFailed,
      messages.app.errors.externalAudioReloadFailedWithReason,
      persistAudioPref,
      t,
    ],
  );

  const handleSelectSession = (session: SessionMetadata) => {
    if (isRecording || isBoothView || isStartingPractice || isExportingMix) {
      return;
    }
    if (activeView === "archive" && hasUnsavedMix && selectedSession?.id !== session.id) {
      setPendingNavigation({ type: "session", session });
      return;
    }
    applyNavigation({ type: "session", session });
  };

  const handleSessionSaved = async (saved: SessionMetadata) => {
    setBlindMode(false);
    setStudioStage("setup");
    setSessions((prev) => {
      const next = [saved, ...prev.filter((item) => item.id !== saved.id)];
      sessionsRef.current = next;
      return next;
    });
    selectedSessionIdRef.current = saved.id;
    setSelectedSessionId(saved.id);
    setActiveView("archive");
    await reloadSessionsAndCache();
  };

  const handleSessionUpdated = (updated: SessionMetadata) => {
    setSessions((prev) => {
      const next = prev.map((item) => (item.id === updated.id ? updated : item));
      sessionsRef.current = next;
      return next;
    });
  };

  const handleTrashSession = useCallback(
    async (sessionId: string) => {
      if (isRecording || isBoothView || isStartingPractice || isExportingMix) {
        return;
      }
      const prevIndex = sessionsRef.current.findIndex((item) => item.id === sessionId);
      const remaining = await trashSession(sessionId);
      try {
        window.localStorage.removeItem(`kabin.markers.v1.${sessionId}`);
        window.localStorage.removeItem(`kabin.rubric.v1.${sessionId}`);
        window.localStorage.removeItem(`kabin.wavSaved.v1.${sessionId}`);
      } catch {
      }
      const currentSelectedId = selectedSessionIdRef.current;
      const effectiveSelectedId =
        currentSelectedId !== null &&
        sessionsRef.current.some((item) => item.id === currentSelectedId)
          ? currentSelectedId
          : (sessionsRef.current[0]?.id ?? null);
      sessionsRef.current = remaining;
      setSessions(remaining);
      if (
        effectiveSelectedId === sessionId ||
        (currentSelectedId !== null && !remaining.some((item) => item.id === currentSelectedId))
      ) {
        setHasUnsavedMix(false);
        setPendingNavigation(null);
        if (remaining.length === 0) {
          selectedSessionIdRef.current = null;
          setSelectedSessionId(null);
        } else {
          const nextIndex = Math.min(Math.max(0, prevIndex), remaining.length - 1);
          const nextId = remaining[nextIndex].id;
          selectedSessionIdRef.current = nextId;
          setSelectedSessionId(nextId);
        }
      }
    },
    [isBoothView, isExportingMix, isRecording, isStartingPractice],
  );

  const handleTrashAllSessions = useCallback(async () => {
    if (isRecording || isBoothView || isStartingPractice || isExportingMix) {
      return;
    }
    const previousIds = sessionsRef.current.map((item) => item.id);
    const remaining = await trashAllSessions();
    try {
      for (const id of previousIds) {
        window.localStorage.removeItem(`kabin.markers.v1.${id}`);
        window.localStorage.removeItem(`kabin.rubric.v1.${id}`);
        window.localStorage.removeItem(`kabin.wavSaved.v1.${id}`);
      }
    } catch {
      // Ignore storage access errors in restricted webviews.
    }
    sessionsRef.current = remaining;
    setSessions(remaining);
    setHasUnsavedMix(false);
    setPendingNavigation(null);
    const nextId = remaining[0]?.id ?? null;
    selectedSessionIdRef.current = nextId;
    setSelectedSessionId(nextId);
  }, [isBoothView, isExportingMix, isRecording, isStartingPractice]);

  const handleRetryWithSameText = (session: SessionMetadata) => {
    if (isRecording || isBoothView || isStartingPractice || isExportingMix) {
      return;
    }
    if (activeView === "archive" && hasUnsavedMix) {
      setPendingNavigation({ type: "retry", session });
      return;
    }
    applyNavigation({ type: "retry", session });
  };

  const handleSelectView = (view: AppViewMode) => {
    if (isRecording || isBoothView || isStartingPractice || isExportingMix) {
      return;
    }
    if (activeView === "archive" && view !== "archive" && hasUnsavedMix) {
      setPendingNavigation({ type: "view", view });
      return;
    }
    applyNavigation({ type: "view", view });
  };

  const toneDisplayLabel = customTone.trim() || resolveToneLabel(tonePresetId, lang);
  const preparedSummary = preparedAudio
    ? {
        fromCache: preparedAudio.result.fromCache,
        engineUsed: preparedAudio.result.engineUsed,
        durationSec: preparedAudio.durationSec,
        fallbackNotice: preparedAudio.result.fallbackNotice
          ? format.backendMessage(preparedAudio.result.fallbackNotice)
          : null,
      }
    : null;

  const activeStep: 1 | 2 | 3 =
    activeView === "archive" ? 3 : isBoothView ? 2 : 1;

  const activeVoice = useMemo(() => {
    const resolvedEngine = preparedAudio?.result.engineUsed.trim().toLowerCase();
    if (externalAudio !== null || resolvedEngine === "external") {
      return undefined;
    }
    const resultVoice = preparedAudio?.result.voiceUsed?.trim();
    if (resultVoice) {
      return resultVoice;
    }
    if (resolvedEngine === "edge") {
      return language === "tr-en" ? settings.defaultEdgeVoiceTr : settings.defaultEdgeVoiceEn;
    }
    if (resolvedEngine === "gemini-lite" || resolvedEngine === "gemini-flash") {
      return settings.defaultGeminiVoice;
    }
    return engine === "edge"
      ? language === "tr-en"
        ? settings.defaultEdgeVoiceTr
        : settings.defaultEdgeVoiceEn
      : settings.defaultGeminiVoice;
  }, [
    engine,
    externalAudio,
    language,
    preparedAudio,
    settings.defaultEdgeVoiceEn,
    settings.defaultEdgeVoiceTr,
    settings.defaultGeminiVoice,
  ]);

  const activeThemePreset = useMemo(
    () =>
      THEME_PRESETS.find((preset) => preset.id === settings.theme) ?? THEME_PRESETS[0],
    [settings.theme],
  );

  return (
    <div className="flex h-[100dvh] overflow-hidden bg-surface-canvas text-ink-primary">
      <div inert={anyModalOpen} className="flex h-full shrink-0">
        <SessionArchive
          activeView={activeView}
          onSelectView={handleSelectView}
          sessions={sessions}
          selectedSessionId={selectedSession?.id ?? null}
          onSelectSession={handleSelectSession}
          onTrashSession={handleTrashSession}
          onTrashAllSessions={handleTrashAllSessions}
          onClearCache={handleClearCache}
          isClearingCache={isClearingCache}
          cacheStats={cacheStats}
          isRecording={isRecording}
          boothLocked={isBoothView || isStartingPractice || isExportingMix}
          collapsed={isSidebarCollapsed || isBoothView}
          uiMode={settings.uiMode}
          onToggleCollapse={
            isBoothView ? undefined : () => setIsSidebarCollapsed((prev) => !prev)
          }
          onOpenSettings={() => {
            if (
              !isRecording &&
              !isBoothView &&
              !isStartingPractice &&
              !isExportingMix &&
              pendingNavigation === null
            ) {
              setExpandSettingsApiGuide(false);
              setIsSettingsOpen(true);
            }
          }}
          onOpenShortcuts={() => {
            if (
              !isRecording &&
              !isBoothView &&
              !isStartingPractice &&
              !isExportingMix &&
              pendingNavigation === null
            ) {
              setIsShortcutsOpen(true);
            }
          }}
        />
      </div>

      <main
        inert={anyModalOpen}
        className="studio-scrollbar min-w-0 flex-1 overflow-y-auto px-4 py-4 lg:px-5 lg:py-4 xl:px-6 xl:py-5"
      >
        <div className="flex min-h-full w-full flex-col gap-4">
          {!isBoothView && (
            <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-line-subtle pb-3">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                <h1 className="text-base font-semibold tracking-tight text-ink-primary">
                  {activeView === "archive" ? messages.app.archiveTitle : messages.app.studioTitle}
                </h1>

                {settings.uiMode !== "simple" && (
                  <nav
                    aria-label={messages.app.workflowAria}
                    className={`flex items-center font-mono text-ink-muted ${
                      settings.uiMode === "balanced"
                        ? "gap-1.5 text-[10px]"
                        : "gap-2 text-[11px]"
                    }`}
                  >
                    <button
                      type="button"
                      disabled={isRecording || isStartingPractice || isExportingMix}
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
                      <span>
                        {settings.uiMode === "balanced"
                          ? messages.app.workflowSteps.balanced.step1
                          : messages.app.workflowSteps.detailed.step1}
                      </span>
                    </button>
                    <span aria-hidden="true" className="text-ink-muted/60">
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
                      <span>
                        {settings.uiMode === "balanced"
                          ? messages.app.workflowSteps.balanced.step2
                          : messages.app.workflowSteps.detailed.step2}
                      </span>
                    </span>
                    <span aria-hidden="true" className="text-ink-muted/60">
                      →
                    </span>
                    <button
                      type="button"
                      disabled={isRecording || isStartingPractice || isExportingMix}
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
                      <span>
                        {settings.uiMode === "balanced"
                          ? messages.app.workflowSteps.balanced.step3
                          : messages.app.workflowSteps.detailed.step3}
                      </span>
                    </button>
                  </nav>
                )}
              </div>

              <div className="flex items-center gap-2">
                <div
                  ref={uiModeGroupRef}
                  role="radiogroup"
                  aria-label={messages.app.uiModeAria}
                  className="relative inline-grid grid-cols-3 items-center rounded-[var(--radius-control)] bg-surface-card p-0.5"
                >
                  <SlidingThumb
                    containerRef={uiModeGroupRef}
                    activeKey={settings.uiMode}
                  />
                  {UI_MODE_OPTIONS.map((option) => {
                    const isActive = settings.uiMode === option.id;
                    const modeCopy = messages.uiModes[option.id];
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={isActive}
                        data-segment-key={option.id}
                        disabled={isUiModeLocked}
                        title={modeCopy.description}
                        onClick={() => handleSelectUiMode(option.id)}
                        className={`studio-btn relative z-10 rounded-[6px] px-2.5 py-1 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
                          isActive
                            ? "font-semibold text-accent-amber"
                            : "text-ink-muted hover:text-ink-primary"
                        }`}
                      >
                        {modeCopy.label}
                      </button>
                    );
                  })}
                </div>

                <div ref={themePopoverRef} className="relative">
                  <button
                    ref={themeButtonRef}
                    type="button"
                    aria-label={messages.app.themeButtonAria}
                    aria-haspopup="menu"
                    aria-expanded={isThemePopoverOpen}
                    aria-controls="header-theme-popover"
                    title={t(messages.app.themeButtonTitle, {
                      theme: messages.themes[activeThemePreset.id].label,
                    })}
                    onClick={() => setIsThemePopoverOpen((prev) => !prev)}
                    className={`studio-btn inline-flex h-[30px] items-center gap-1.5 rounded-[var(--radius-control)] border px-2 text-xs font-medium ${
                      isThemePopoverOpen
                        ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                        : "border-line-subtle bg-surface-card text-ink-secondary hover:border-line-default hover:text-ink-primary"
                    }`}
                  >
                    <Palette className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 rounded-full border border-line-subtle"
                      style={{ backgroundColor: activeThemePreset.swatches.accent }}
                    />
                  </button>

                  {isThemePopoverOpen && (
                    <div
                      id="header-theme-popover"
                      role="menu"
                      aria-label={messages.app.themeMenuAria}
                      className="studio-tooltip-panel studio-popover-enter origin-top-right absolute right-0 top-full z-40 mt-1.5 w-60 rounded-[var(--radius-panel)] border border-line-default bg-surface-card p-1.5"
                    >
                      <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-ink-muted">
                        {messages.app.themeMenuHeading}
                      </div>
                      <div className="space-y-0.5">
                        {THEME_PRESETS.map((preset) => {
                          const isActive = settings.theme === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={isActive}
                              onClick={() => {
                                handleSelectTheme(preset.id);
                                setIsThemePopoverOpen(false);
                              }}
                              className={`studio-btn flex w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs ${
                                isActive
                                  ? "bg-accent-amber-soft text-ink-primary"
                                  : "text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                              }`}
                            >
                              <span
                                className="flex shrink-0 items-center -space-x-1"
                                aria-hidden="true"
                              >
                                <span
                                  className="h-3.5 w-3.5 rounded-full border border-line-subtle"
                                  style={{ backgroundColor: preset.swatches.canvas }}
                                />
                                <span
                                  className="h-3.5 w-3.5 rounded-full border border-line-subtle"
                                  style={{ backgroundColor: preset.swatches.accent }}
                                />
                              </span>
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {messages.themes[preset.id].label}
                              </span>
                              {isActive && (
                                <Check
                                  className="h-3.5 w-3.5 shrink-0 text-accent-amber"
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                      <div className="mt-1.5 border-t border-line-subtle pt-1.5">
                        <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-ink-muted">
                          {messages.app.langMenuHeading}
                        </div>
                        <div
                          role="group"
                          aria-label={messages.app.langMenuAria}
                          className="grid grid-cols-2 gap-1 px-1 pb-0.5"
                        >
                          {UI_LANGUAGES.map((code) => {
                            const isActive = lang === code;
                            return (
                              <button
                                key={code}
                                type="button"
                                role="menuitemradio"
                                aria-checked={isActive}
                                onClick={() => {
                                  handleSelectLanguage(code);
                                  setIsThemePopoverOpen(false);
                                }}
                                className={`studio-btn flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-xs font-medium ${
                                  isActive
                                    ? "bg-accent-amber-soft font-semibold text-accent-amber"
                                    : "text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                                }`}
                              >
                                <span className="font-mono text-[10px] opacity-80">
                                  {messages.common.languageShort[code]}
                                </span>
                                <span>{messages.common.languageNames[code]}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </header>
          )}

          {activeView === "studio" && studioStage === "setup" && (
            <div
              key="studio-setup"
              className="studio-view-enter grid min-h-0 flex-1 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_336px] lg:items-stretch xl:grid-cols-[minmax(0,1fr)_348px]"
            >
              <div className="flex min-w-0 flex-col lg:h-full">
                <SourceInputPanel
                  uiMode={settings.uiMode}
                  title={sourceTitle}
                  text={sourceText}
                  language={language}
                  speed={speed}
                  hasGeminiApiKey={hasStoredGeminiKey(settings)}
                  onTitleChange={setSourceTitle}
                  onTextChange={handleSourceTextChange}
                  onFileTextLoaded={handleFileTextLoaded}
                  isLoadingFile={isLoadingSourceFile}
                  isLoadingExternalAudio={isLoadingExternalAudio}
                  onLoadFile={handleLoadSourceFile}
                  isModalOpen={anyModalOpen}
                  onLoadSampleSpeech={handleLoadSampleSpeech}
                  onSelectSampleSpeech={handleSelectSampleSpeech}
                  onPickExternalAudio={isTauriRuntime() ? () => void handlePickExternalAudio() : undefined}
                  onExternalAudioFileSelected={(file) => void handleExternalAudioFileSelected(file)}
                  externalAudioName={externalAudio?.name ?? null}
                  onClearExternalAudio={handleClearExternalAudio}
                  blindMode={blindMode}
                  onToggleBlindMode={setBlindMode}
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
                    if (isStartingPractice || isExportingMix) {
                      return;
                    }
                    setExpandSettingsApiGuide(true);
                    setIsSettingsOpen(true);
                  }}
                  isPreparingTts={isPreparingTts}
                  isStartingPractice={isStartingPractice}
                  engine={engine}
                  ttsProgress={ttsProgress}
                  prepareError={prepareError}
                  preparedSummary={preparedSummary}
                  filePickerTriggerRef={filePickerTriggerRef}
                  disabled={isPreparingTts || isStartingPractice}
                />
              </div>

              <div className="min-w-0">
                <SpeechControls
                  uiMode={settings.uiMode}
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
                  defaultGeminiModel={settings.defaultGeminiModel}
                  hasGeminiApiKey={hasStoredGeminiKey(settings)}
                  dailyUsage={dailyUsage}
                  onOpenApiTutorial={() => {
                    if (isStartingPractice || isExportingMix) {
                      return;
                    }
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
                  vuRms={0}
                  vuPeak={0}
                  vuClipping={false}
                  subscribeVuLevels={subscribeVuLevels}
                  edgeVoice={
                    language === "tr-en"
                      ? settings.defaultEdgeVoiceTr
                      : settings.defaultEdgeVoiceEn
                  }
                  edgeVoiceOptions={
                    language === "tr-en" ? EDGE_TR_VOICE_OPTIONS : EDGE_EN_VOICE_OPTIONS
                  }
                  onEdgeVoiceChange={(voiceId) => {
                    persistAudioPref(
                      language === "tr-en"
                        ? { defaultEdgeVoiceTr: voiceId }
                        : { defaultEdgeVoiceEn: voiceId },
                    );
                  }}
                  onOpenVoiceSettings={() => {
                    if (isStartingPractice || isExportingMix) {
                      return;
                    }
                    setExpandSettingsApiGuide(false);
                    setIsSettingsOpen(true);
                  }}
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
                  isModalOpen={anyModalOpen}
                  disabled={
                    isPreparingTts ||
                    isStartingPractice ||
                    isPolishing ||
                    isLoadingExternalAudio
                  }
                />
              </div>
            </div>
          )}

          {activeView === "studio" && studioStage === "booth" && preparedAudio && (
            <div key="studio-booth" className="studio-view-enter">
              <PracticeBooth
                uiMode={settings.uiMode}
                sourceTitle={sourceTitle}
                sourceText={sourceText}
                language={language}
                speed={speed}
                toneLabel={toneDisplayLabel}
                voice={activeVoice}
                ttsResult={preparedAudio.result}
                ttsAudioBytes={preparedAudio.bytes}
                micOptions={micOptions}
                initialHideText={hideTextDuringPractice}
                blindMode={blindMode}
                defaultOriginalGain={settings.defaultOriginalGain}
                defaultTranslationGain={settings.defaultTranslationGain}
                isModalOpen={anyModalOpen}
                onBackToSetup={() => setStudioStage("setup")}
                onRecordingStateChange={setIsRecording}
                onSessionSaved={(saved) => void handleSessionSaved(saved)}
              />
            </div>
          )}

          {activeView === "archive" && (
            <div key="archive" className="studio-view-enter">
              {selectedSession ? (
                <MixStudio
                  uiMode={settings.uiMode}
                  session={selectedSession}
                  defaultOriginalGain={settings.defaultOriginalGain}
                  defaultTranslationGain={settings.defaultTranslationGain}
                  isModalOpen={anyModalOpen}
                  onReloadSessions={reloadSessionsAndCache}
                  onSessionUpdated={handleSessionUpdated}
                  onRetryWithSameText={handleRetryWithSameText}
                  onUnsavedChange={setHasUnsavedMix}
                  onExportBusyChange={setIsExportingMix}
                />
              ) : (
                <div className="mx-auto flex min-h-[65dvh] max-w-lg flex-col items-center justify-center gap-4 text-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line-subtle bg-surface-card text-accent-amber">
                    <Archive className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-semibold text-ink-primary">
                      {messages.app.emptyArchiveTitle}
                    </h2>
                    <p className="text-sm leading-relaxed text-ink-secondary">
                      {messages.app.emptyArchiveDesc}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectView("studio")}
                    className="studio-btn mt-1 rounded-[10px] bg-accent-amber px-5 py-2.5 text-sm font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
                  >
                    {messages.app.goToStudio}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      <WelcomeOnboardingModal
        isOpen={isWelcomeOpen}
        theme={settings.theme}
        onSelectLanguage={handleSelectLanguage}
        onSelectTheme={handleSelectTheme}
        onChooseGeminiSetup={handleChooseGeminiSetup}
        onContinueWithEdge={handleContinueWithEdge}
        onDismiss={handleContinueWithEdge}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        initialExpandApiGuide={expandSettingsApiGuide}
        settings={settings}
        cacheStats={cacheStats}
        cacheStatsLoaded={cacheStatsLoaded}
        isPreparingTts={isPreparingTts || isStartingPractice || isLoadingExternalAudio}
        isUiModeLocked={isUiModeLocked}
        onBusyChange={handleSettingsBusyChange}
        onSelectLanguage={handleSelectLanguage}
        onSelectTheme={handleSelectTheme}
        onSelectUiMode={handleSelectUiMode}
        onToggleAnimations={handleToggleAnimations}
        onClose={handleCloseSettings}
        onSave={handleSaveSettings}
        onSaveApiKey={handleSaveApiKey}
        onClearApiKey={handleClearApiKey}
        onClearCache={handleClearCache}
        sessionsCount={sessions.length}
        onTrashAllSessions={handleTrashAllSessions}
        onRefreshDiagnostics={refreshDiagnostics}
      />

      <ShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={handleCloseShortcuts}
      />

      {pendingNavigation && (
        <div
          className="studio-backdrop-enter fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "var(--color-surface-overlay)" }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-mix-dialog-title"
          onClick={() => setPendingNavigation(null)}
        >
          <div
            ref={unsavedDialogRef}
            tabIndex={-1}
            className="studio-modal-enter origin-center w-full max-w-md space-y-4 border border-line-default bg-surface-card p-5 outline-none"
            style={{ borderRadius: "var(--radius-panel)", boxShadow: "var(--shadow-modal)" }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent-amber-border bg-accent-amber-soft text-accent-amber">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="space-y-1">
                <h2 id="unsaved-mix-dialog-title" className="text-sm font-semibold text-ink-primary">
                  {messages.app.unsavedTitle}
                </h2>
                <p className="text-xs leading-relaxed text-ink-secondary">
                  {messages.app.unsavedDesc}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingNavigation(null)}
                className="studio-btn rounded-[10px] border border-line-default bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-strong"
              >
                {messages.app.stayAndEdit}
              </button>
              <button
                type="button"
                onClick={() => applyNavigation(pendingNavigation)}
                className="studio-btn rounded-[10px] border border-studio-crimson-border bg-studio-crimson-fill px-3.5 py-2 text-xs font-semibold text-ink-on-crimson hover:bg-studio-crimson-fill-hover"
              >
                {messages.app.leaveWithoutSaving}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
