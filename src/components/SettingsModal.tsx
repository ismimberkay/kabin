import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { getVersion } from "@tauri-apps/api/app";
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  Loader2,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  checkForUpdates,
  openExternalUrl,
  pickDirectory,
  previewVoice,
  readBinaryFile,
} from "../lib/tauriApi";
import { UI_LANGUAGES, useI18n } from "../i18n";
import { THEME_PRESETS, UI_MODE_OPTIONS } from "../lib/theme";
import type {
  AppSettings,
  CacheStats,
  ThemeId,
  TtsEngine,
  UiLanguage,
  UiMode,
  UpdateCheckResult,
} from "../types/app";
import { SlidingThumb } from "./SlidingIndicator";

type PreviewSlot = "gemini" | "edge-en" | "edge-tr";

export interface SettingsModalProps {
  isOpen: boolean;
  initialExpandApiGuide?: boolean;
  settings: AppSettings;
  cacheStats: CacheStats | null;
  cacheStatsLoaded: boolean;
  isPreparingTts?: boolean;
  isUiModeLocked?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onSelectLanguage: (lang: UiLanguage) => void;
  onSelectTheme: (theme: ThemeId) => void;
  onSelectUiMode: (mode: UiMode) => void;
  onToggleAnimations: (enabled: boolean) => void;
  onClose: () => void;
  onSave: (next: AppSettings, pendingApiKey?: string) => Promise<void>;
  onSaveApiKey: (apiKey: string) => Promise<void>;
  onClearApiKey: () => Promise<void>;
  onClearCache: () => Promise<void>;
  sessionsCount?: number;
  onTrashAllSessions?: () => Promise<void>;
  onRefreshDiagnostics?: () => Promise<void> | void;
}

const GEMINI_API_STUDIO_URL = "https://aistudio.google.com/apikey";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';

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

const GEMINI_MODELS = [
  { id: "gemini-3.8-flash-lite-tts", label: "Gemini 3.8 Flash-Lite (Hızlı)" },
  { id: "gemini-3.8-flash-tts", label: "Gemini 3.8 Flash (Yüksek ifade)" },
  { id: "gemini-2.5-flash-preview-tts", label: "Gemini 2.5 Flash (Eski sürüm)" },
] as const;

const GEMINI_VOICES = [
  { id: "Kore", label: "Kore (Kadın — Dengeli)" },
  { id: "Aoede", label: "Aoede (Kadın — Akıcı)" },
  { id: "Zephyr", label: "Zephyr (Kadın — Parlak)" },
  { id: "Leda", label: "Leda (Kadın — Genç)" },
  { id: "Puck", label: "Puck (Erkek — Dinamik)" },
  { id: "Charon", label: "Charon (Erkek — Bilgilendirici)" },
  { id: "Fenrir", label: "Fenrir (Erkek — Güçlü)" },
  { id: "Orus", label: "Orus (Erkek — Otoriter)" },
] as const;

export const GEMINI_VOICE_OPTIONS = GEMINI_VOICES;

const EDGE_EN_VOICE_GROUPS = [
  {
    groupKey: "recommendedFast" as const,
    group: "Önerilen (Hızlı Standart)",
    voices: [
      { id: "en-US-AriaNeural" as const, label: "Aria (ABD · Kadın · Doğal)" },
      { id: "en-US-GuyNeural" as const, label: "Guy (ABD · Erkek · Haber)" },
      { id: "en-US-JennyNeural" as const, label: "Jenny (ABD · Kadın · Konuşma)" },
      { id: "en-GB-RyanNeural" as const, label: "Ryan (İngiltere · Erkek · Britanya)" },
      { id: "en-GB-SoniaNeural" as const, label: "Sonia (İngiltere · Kadın · Britanya)" },
    ],
  },
  {
    groupKey: "uk" as const,
    group: "Britanya Aksanı (Birleşik Krallık)",
    voices: [
      { id: "en-GB-LibbyNeural" as const, label: "Libby (İngiltere · Kadın · Britanya)" },
    ],
  },
  {
    groupKey: "india" as const,
    group: "Hindistan Aksanı",
    voices: [
      { id: "en-IN-NeerjaNeural" as const, label: "Neerja (Hindistan · Kadın)" },
      { id: "en-IN-PrabhatNeural" as const, label: "Prabhat (Hindistan · Erkek)" },
    ],
  },
  {
    groupKey: "australia" as const,
    group: "Avustralya Aksanı",
    voices: [
      { id: "en-AU-NatashaNeural" as const, label: "Natasha (Avustralya · Kadın)" },
      { id: "en-AU-WilliamNeural" as const, label: "William (Avustralya · Erkek)" },
    ],
  },
  {
    groupKey: "irelandCanada" as const,
    group: "İrlanda ve Kanada Aksanları",
    voices: [
      { id: "en-IE-EmilyNeural" as const, label: "Emily (İrlanda · Kadın)" },
      { id: "en-IE-ConnorNeural" as const, label: "Connor (İrlanda · Erkek)" },
      { id: "en-CA-ClaraNeural" as const, label: "Clara (Kanada · Kadın)" },
      { id: "en-CA-LiamNeural" as const, label: "Liam (Kanada · Erkek)" },
    ],
  },
  {
    groupKey: "multilingualSlow" as const,
    group: "Çok Dilli (Daha Yavaş / Deneysel)",
    voices: [
      {
        id: "en-US-BrianMultilingualNeural" as const,
        label: "Brian (ABD · Erkek · Çok Dilli — Yavaş)",
      },
      {
        id: "en-US-EmmaMultilingualNeural" as const,
        label: "Emma (ABD · Kadın · Çok Dilli — Yavaş)",
      },
    ],
  },
] as const;

export const EDGE_EN_VOICE_OPTIONS = EDGE_EN_VOICE_GROUPS.flatMap((entry) =>
  entry.voices.map((voice) => ({ ...voice, accent: entry.group })),
);

export const EDGE_TR_VOICE_OPTIONS = [
  { id: "tr-TR-AhmetNeural" as const, label: "Ahmet (Türkiye · Erkek)", accent: "Türkçe" },
  { id: "tr-TR-EmelNeural" as const, label: "Emel (Türkiye · Kadın)", accent: "Türkçe" },
] as const;

export function SettingsModal({
  isOpen,
  initialExpandApiGuide = false,
  settings,
  cacheStats,
  cacheStatsLoaded,
  isPreparingTts = false,
  isUiModeLocked = false,
  onBusyChange,
  onSelectLanguage,
  onSelectTheme,
  onSelectUiMode,
  onToggleAnimations,
  onClose,
  onSave,
  onSaveApiKey,
  onClearApiKey,
  onClearCache,
  sessionsCount = 0,
  onTrashAllSessions,
  onRefreshDiagnostics,
}: SettingsModalProps) {
  const { lang, messages, t, tp, format } = useI18n();
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [isUpdatingApiKey, setIsUpdatingApiKey] = useState(false);
  const [isConfirmingDeleteKey, setIsConfirmingDeleteKey] = useState(false);
  const [apiKeyNotice, setApiKeyNotice] = useState<string | null>(null);
  const [apiKeyError, setApiKeyError] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [isOpeningUrl, setIsOpeningUrl] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [isConfirmingClearSessions, setIsConfirmingClearSessions] = useState(false);
  const [isClearingSessions, setIsClearingSessions] = useState(false);
  const [sessionsNotice, setSessionsNotice] = useState<string | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loadingPreviewSlot, setLoadingPreviewSlot] = useState<PreviewSlot | null>(null);
  const [playingPreviewSlot, setPlayingPreviewSlot] = useState<PreviewSlot | null>(null);
  const [previewError, setPreviewError] = useState<{ slot: PreviewSlot; message: string } | null>(null);
  const [previewNotice, setPreviewNotice] = useState<{ slot: PreviewSlot; message: string } | null>(null);
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const langGroupRef = useRef<HTMLDivElement | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const deleteKeyTriggerButtonRef = useRef<HTMLButtonElement | null>(null);
  const cancelDeleteKeyButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreDeleteKeyFocusRef = useRef<boolean>(false);
  const previewAudioCtxRef = useRef<AudioContext | null>(null);
  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const previewRequestIdRef = useRef<number>(0);
  const savingRef = useRef<boolean>(false);
  const wasOpenRef = useRef<boolean>(false);
  const initialExpandApiGuideRef = useRef(initialExpandApiGuide);
  initialExpandApiGuideRef.current = initialExpandApiGuide;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const isConfirmingDeleteKeyRef = useRef(isConfirmingDeleteKey);
  isConfirmingDeleteKeyRef.current = isConfirmingDeleteKey;

  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;

  const isBusy = isSaving || isUpdatingApiKey || isClearingCache || isClearingSessions;
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  useEffect(() => {
    onBusyChangeRef.current?.(isOpen && isBusy);
    return () => {
      onBusyChangeRef.current?.(false);
    };
  }, [isBusy, isOpen]);

  const requestClose = useCallback(() => {
    if (!isBusyRef.current) {
      onCloseRef.current();
    }
  }, []);

  const hasStoredApiKey = Boolean(settings.hasApiKey || settings.geminiApiKey.trim().length > 0);
  const isUsingLocalFileFallback = hasStoredApiKey && settings.apiKeyInKeyring === false;
  const keyringWarning = settings.keyringWarning?.trim() || null;
  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const saveKeys = isApple ? ["⌘", "S"] : ["Ctrl", "S"];

  const stopVoicePreview = useCallback(() => {
    previewRequestIdRef.current += 1;
    const activeSource = previewSourceRef.current;
    previewSourceRef.current = null;
    if (activeSource) {
      activeSource.onended = null;
      try {
        activeSource.stop();
      } catch {
        undefined;
      }
      try {
        activeSource.disconnect();
      } catch {
        undefined;
      }
    }
    setLoadingPreviewSlot(null);
    setPlayingPreviewSlot(null);
  }, []);

  const disposePreviewAudio = useCallback(() => {
    stopVoicePreview();
    const ctx = previewAudioCtxRef.current;
    previewAudioCtxRef.current = null;
    if (ctx && ctx.state !== "closed") {
      void ctx.close().catch(() => undefined);
    }
  }, [stopVoicePreview]);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setDraft(settings);
      setApiKeyInput("");
      setIsConfirmingDeleteKey(false);
      setApiKeyNotice(null);
      setApiKeyError(null);
      setErrorMsg(null);
      setCacheNotice(null);
      setCacheError(null);
      setIsConfirmingClearSessions(false);
      setSessionsNotice(null);
      setSessionsError(null);
      setPreviewError(null);
      setPreviewNotice(null);
      setUpdateError(null);
      setShowKey(false);
      setIsGuideOpen(initialExpandApiGuide || !hasStoredApiKey);
    } else if (isOpen && wasOpenRef.current) {
      setDraft((prev) => ({
        ...prev,
        hasApiKey: settings.hasApiKey,
        apiKeyHint: settings.apiKeyHint,
        apiKeyInKeyring: settings.apiKeyInKeyring,
        theme: settings.theme,
        uiMode: settings.uiMode,
        uiLanguage: settings.uiLanguage,
        animationsEnabled: settings.animationsEnabled,
      }));
    } else if (!isOpen) {
      setIsConfirmingDeleteKey(false);
      disposePreviewAudio();
    }
    wasOpenRef.current = isOpen;
  }, [disposePreviewAudio, hasStoredApiKey, initialExpandApiGuide, isOpen, settings]);

  useEffect(() => {
    if (!isOpen || appVersion !== null) {
      return;
    }

    let cancelled = false;
    void getVersion()
      .then((version) => {
        if (!cancelled && version.trim().length > 0) {
          setAppVersion(version.trim());
        }
      })
      .catch(() => {
        undefined;
      });

    return () => {
      cancelled = true;
    };
  }, [appVersion, isOpen]);

  useEffect(() => {
    return () => {
      disposePreviewAudio();
    };
  }, [disposePreviewAudio]);

  const handlePreviewVoice = useCallback(
    async (
      slot: PreviewSlot,
      engine: TtsEngine,
      voice: string,
      language: "en-tr" | "tr-en",
      model?: string,
    ) => {
      if (playingPreviewSlot === slot || loadingPreviewSlot === slot) {
        stopVoicePreview();
        return;
      }

      stopVoicePreview();
      setPreviewError(null);
      setPreviewNotice(null);

      if (engine !== "edge") {
        if (!hasStoredApiKey && apiKeyInput.trim().length === 0) {
          setPreviewError({
            slot,
            message: messages.settings.previewNeedKey,
          });
          return;
        }
        if (apiKeyInput.trim().length > 0) {
          setPreviewError({
            slot,
            message: hasStoredApiKey
              ? messages.settings.previewSaveNewKeyFirst
              : messages.settings.previewSaveKeyFirst,
          });
          return;
        }
      }

      const requestId = previewRequestIdRef.current + 1;
      previewRequestIdRef.current = requestId;
      setLoadingPreviewSlot(slot);

      try {
        const result = await previewVoice(engine, voice, language, model);
        if (previewRequestIdRef.current !== requestId) {
          return;
        }

        const bytes = await readBinaryFile(result.audioPath);
        if (previewRequestIdRef.current !== requestId) {
          return;
        }

        let ctx = previewAudioCtxRef.current;
        if (!ctx || ctx.state === "closed") {
          ctx = new AudioContext();
          previewAudioCtxRef.current = ctx;
        }
        if (ctx.state === "suspended") {
          await ctx.resume();
        }

        const arrayBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const decoded = await ctx.decodeAudioData(arrayBuf);
        if (previewRequestIdRef.current !== requestId) {
          return;
        }

        const source = ctx.createBufferSource();
        source.buffer = decoded;
        source.connect(ctx.destination);
        source.onended = () => {
          if (previewSourceRef.current === source) {
            previewSourceRef.current = null;
            setPlayingPreviewSlot(null);
          }
        };

        previewSourceRef.current = source;
        setLoadingPreviewSlot(null);
        setPlayingPreviewSlot(slot);
        if (engine !== "edge" && result.engineUsed === "edge") {
          setPreviewNotice({
            slot,
            message: result.fallbackNotice?.trim()
              ? format.backendMessage(result.fallbackNotice.trim())
              : messages.settings.previewRateLimitFallback,
          });
        }
        source.start(0);
      } catch (err) {
        if (previewRequestIdRef.current !== requestId) {
          return;
        }
        setLoadingPreviewSlot(null);
        setPlayingPreviewSlot(null);
        setPreviewError({
          slot,
          message:
            err instanceof Error
              ? format.backendMessage(err.message)
              : messages.settings.previewFailed,
        });
      } finally {
        void onRefreshDiagnostics?.();
      }
    },
    [
      apiKeyInput,
      format,
      hasStoredApiKey,
      loadingPreviewSlot,
      messages.settings.previewFailed,
      messages.settings.previewNeedKey,
      messages.settings.previewRateLimitFallback,
      messages.settings.previewSaveKeyFirst,
      messages.settings.previewSaveNewKeyFirst,
      onRefreshDiagnostics,
      playingPreviewSlot,
      stopVoicePreview,
    ],
  );

  const handleSaveApiKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed || isUpdatingApiKey) {
      return;
    }
    setIsUpdatingApiKey(true);
    setIsConfirmingDeleteKey(false);
    setApiKeyError(null);
    setApiKeyNotice(null);
    try {
      await onSaveApiKey(trimmed);
      setApiKeyInput("");
      setShowKey(false);
      setApiKeyNotice(messages.settings.apiKeySaved);
    } catch (err) {
      setApiKeyError(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.settings.apiKeySaveFailed,
      );
    } finally {
      setIsUpdatingApiKey(false);
    }
  };

  const handleClearApiKey = async () => {
    if (isUpdatingApiKey) {
      return;
    }
    setIsUpdatingApiKey(true);
    setApiKeyError(null);
    setApiKeyNotice(null);
    try {
      await onClearApiKey();
      setApiKeyInput("");
      setIsConfirmingDeleteKey(false);
      setApiKeyNotice(messages.settings.apiKeyDeleted);
      window.requestAnimationFrame(() => {
        apiKeyInputRef.current?.focus();
      });
    } catch (err) {
      setApiKeyError(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.settings.apiKeyDeleteFailed,
      );
    } finally {
      setIsUpdatingApiKey(false);
    }
  };

  useEffect(() => {
    if (isConfirmingDeleteKey) {
      cancelDeleteKeyButtonRef.current?.focus();
    } else if (restoreDeleteKeyFocusRef.current) {
      restoreDeleteKeyFocusRef.current = false;
      deleteKeyTriggerButtonRef.current?.focus();
    }
  }, [isConfirmingDeleteKey]);

  const handleSave = useCallback(async () => {
    if (savingRef.current || isSaving || isUpdatingApiKey || isClearingCache) {
      return;
    }
    savingRef.current = true;
    setIsSaving(true);
    setErrorMsg(null);
    setApiKeyError(null);
    setApiKeyNotice(null);
    try {
      const pendingKey = apiKeyInput.trim();
      await onSave(
        {
          ...draft,
          theme: settings.theme,
          uiMode: settings.uiMode,
          uiLanguage: settings.uiLanguage,
          animationsEnabled: settings.animationsEnabled,
        },
        pendingKey.length > 0 ? pendingKey : undefined,
      );
      if (pendingKey.length > 0) {
        setApiKeyInput("");
        setShowKey(false);
      }
      onCloseRef.current();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.settings.saveSettingsFailed,
      );
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }, [
    apiKeyInput,
    draft,
    format,
    isClearingCache,
    isSaving,
    isUpdatingApiKey,
    messages.settings.saveSettingsFailed,
    onSave,
    settings.animationsEnabled,
    settings.theme,
    settings.uiLanguage,
    settings.uiMode,
  ]);

  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const rafId = window.requestAnimationFrame(() => {
      if (initialExpandApiGuideRef.current) {
        apiKeyInputRef.current?.focus();
      } else {
        closeButtonRef.current?.focus();
      }
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      if (canRestoreFocusTo(previouslyFocused)) {
        previouslyFocused.focus();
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
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (isBusyRef.current) {
          return;
        }
        if (isConfirmingDeleteKeyRef.current) {
          restoreDeleteKeyFocusRef.current = true;
          setIsConfirmingDeleteKey(false);
          return;
        }
        onCloseRef.current();
        return;
      }

      const hasCommandMod = isApple ? event.metaKey : event.ctrlKey;
      if (hasCommandMod && (event.key === "s" || event.key === "S")) {
        event.preventDefault();
        void handleSaveRef.current();
        return;
      }

      if (event.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.getClientRects().length > 0);
        if (focusables.length === 0) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey) {
          if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !dialogRef.current.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isApple, isOpen]);

  if (!isOpen) {
    return null;
  }

  const handleOpenAiStudio = async () => {
    setIsOpeningUrl(true);
    setErrorMsg(null);
    try {
      await openExternalUrl(GEMINI_API_STUDIO_URL);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.settings.openBrowserFailed,
      );
    } finally {
      setIsOpeningUrl(false);
    }
  };

  const handlePickOutputDir = async () => {
    try {
      const selected = await pickDirectory();
      if (selected) {
        setDraft((prev) => ({ ...prev, outputDir: selected }));
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.settings.pickFolderFailed,
      );
    }
  };

  const handleClearCache = async () => {
    setIsClearingCache(true);
    setCacheNotice(null);
    setCacheError(null);
    try {
      await onClearCache();
      setCacheNotice(messages.settings.cacheCleared);
    } catch (err) {
      setCacheError(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.settings.cacheClearFailed,
      );
    } finally {
      setIsClearingCache(false);
    }
  };

  const handleCheckUpdates = async () => {
    if (isCheckingUpdates) {
      return;
    }
    setIsCheckingUpdates(true);
    setUpdateError(null);
    try {
      const result = await checkForUpdates();
      setUpdateResult(result);
    } catch (err) {
      setUpdateResult(null);
      setUpdateError(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.settings.updateCheckFailed,
      );
    } finally {
      setIsCheckingUpdates(false);
    }
  };

  const handleOpenReleaseUrl = async (url: string) => {
    setUpdateError(null);
    try {
      await openExternalUrl(url);
    } catch (err) {
      setUpdateError(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.settings.openDownloadFailed,
      );
    }
  };

  const resolvedVersion = updateResult?.currentVersion ?? appVersion;
  const hasUnsavedApiKeyInput = apiKeyInput.trim().length > 0;
  const apiKeyHintSuffix = settings.apiKeyHint ? ` (${settings.apiKeyHint})` : "";
  const originalGainPct = Math.round(draft.defaultOriginalGain * 100);
  const translationGainPct = Math.round(draft.defaultTranslationGain * 100);
  const prefersReducedMotion =
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

  return (
    <div
      className="studio-backdrop-enter fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--color-surface-overlay)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={requestClose}
    >
      <div
        ref={dialogRef}
        className="studio-modal-enter origin-center flex max-h-[88dvh] w-full max-w-2xl flex-col rounded-[var(--radius-panel)] border border-line-default bg-surface-card"
        style={{ boxShadow: "var(--shadow-modal)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line-subtle px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] bg-accent-amber-soft text-accent-amber">
              <Settings className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 id="settings-modal-title" className="text-base font-semibold text-ink-primary">
                {messages.settings.title}
              </h2>
              <p className="text-xs text-ink-muted">
                {messages.settings.subtitle}
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            disabled={isBusy}
            onClick={requestClose}
            aria-label={messages.settings.closeAria}
            className="studio-btn flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-45"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="studio-scrollbar overscroll-contain flex-1 space-y-5 overflow-y-auto px-5 py-4">
            {errorMsg && (
              <div
                role="alert"
                className="rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-3.5 py-2.5 text-sm text-ink-primary"
              >
                {errorMsg}
              </div>
            )}

            <section className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink-secondary">
                  <Palette className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                  <span>{messages.settings.appearanceHeading}</span>
                </h3>
                <span className="text-[11px] text-ink-muted">{messages.settings.appliesImmediately}</span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-3.5 py-2.5">
                <p className="text-sm font-medium text-ink-secondary">{messages.settings.languageLabel}</p>
                <div
                  ref={langGroupRef}
                  role="radiogroup"
                  aria-label={messages.settings.languageAria}
                  className="relative inline-grid grid-cols-2 items-center rounded-[var(--radius-control)] border border-line-subtle bg-surface-card p-0.5"
                >
                  <SlidingThumb containerRef={langGroupRef} activeKey={lang} />
                  {UI_LANGUAGES.map((code) => {
                    const isActive = lang === code;
                    return (
                      <button
                        key={code}
                        type="button"
                        role="radio"
                        aria-checked={isActive}
                        data-segment-key={code}
                        onClick={() => {
                          setDraft((prev) => ({ ...prev, uiLanguage: code }));
                          onSelectLanguage(code);
                        }}
                        className={`studio-btn relative z-10 rounded-[6px] px-3 py-1 text-xs font-medium ${
                          isActive
                            ? "font-semibold text-accent-amber"
                            : "text-ink-muted hover:text-ink-primary"
                        }`}
                      >
                        {messages.common.languageNames[code]}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium text-ink-secondary">{messages.settings.themeLabel}</p>
                <div
                  role="radiogroup"
                  aria-label={messages.settings.themeAria}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                >
                  {THEME_PRESETS.map((preset) => {
                    const isActive = settings.theme === preset.id;
                    const themeCopy = messages.themes[preset.id];
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        aria-checked={isActive}
                        onClick={() => {
                          setDraft((prev) => ({ ...prev, theme: preset.id }));
                          onSelectTheme(preset.id);
                        }}
                        className={`studio-card-interactive touch-manipulation flex flex-col gap-2 rounded-[var(--radius-control)] border p-2.5 text-left ${
                          isActive
                            ? "border-accent-amber bg-accent-amber-soft"
                            : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised"
                        }`}
                      >
                        <div
                          aria-hidden="true"
                          className="flex h-8 w-full items-center gap-1.5 overflow-hidden rounded-[6px] p-1.5"
                          style={{ backgroundColor: preset.swatches.canvas }}
                        >
                          <div
                            className="flex h-full flex-1 flex-col justify-between rounded-[4px] px-1.5 py-1"
                            style={{ backgroundColor: preset.swatches.card }}
                          >
                            <span
                              className="block h-1 w-9 rounded-full"
                              style={{ backgroundColor: preset.swatches.ink, opacity: 0.9 }}
                            />
                            <span
                              className="block h-1 w-5 rounded-full"
                              style={{ backgroundColor: preset.swatches.ink, opacity: 0.45 }}
                            />
                          </div>
                          <span
                            className="h-full w-4 shrink-0 rounded-[4px]"
                            style={{ backgroundColor: preset.swatches.accent }}
                          />
                        </div>
                        <div className="space-y-0.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-xs font-semibold text-ink-primary">
                              {themeCopy.label}
                            </span>
                            {isActive && (
                              <span
                                aria-hidden="true"
                                className="studio-check-enter flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent-amber text-ink-on-accent"
                              >
                                <Check className="h-2.5 w-2.5 stroke-[3]" />
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] leading-snug text-ink-muted">
                            {themeCopy.description}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-ink-secondary">{messages.settings.uiModeLabel}</p>
                  {isUiModeLocked && (
                    <span className="text-[11px] text-accent-amber">
                      {messages.settings.uiModeLockedHint}
                    </span>
                  )}
                </div>
                <div
                  role="radiogroup"
                  aria-label={messages.settings.uiModeAria}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                >
                  {UI_MODE_OPTIONS.map((option) => {
                    const isActive = settings.uiMode === option.id;
                    const modeCopy = messages.uiModes[option.id];
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={isActive}
                        disabled={isUiModeLocked}
                        onClick={() => {
                          if (isUiModeLocked) {
                            return;
                          }
                          setDraft((prev) => ({ ...prev, uiMode: option.id }));
                          onSelectUiMode(option.id);
                        }}
                        className={`studio-card-interactive touch-manipulation flex flex-col gap-1 rounded-[var(--radius-control)] border p-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50 disabled:transform-none ${
                          isActive
                            ? "border-accent-amber bg-accent-amber-soft"
                            : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-semibold text-ink-primary">
                            {modeCopy.label}
                          </span>
                          {isActive && (
                            <span
                              aria-hidden="true"
                              className="studio-check-enter flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent-amber text-ink-on-accent"
                            >
                              <Check className="h-2.5 w-2.5 stroke-[3]" />
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] leading-snug text-ink-muted">
                          {modeCopy.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.animationsEnabled}
                  onClick={() => {
                    const nextEnabled = !settings.animationsEnabled;
                    setDraft((prev) => ({ ...prev, animationsEnabled: nextEnabled }));
                    onToggleAnimations(nextEnabled);
                  }}
                  className="studio-card-interactive touch-manipulation flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-3.5 py-3 text-left hover:border-line-default hover:bg-surface-raised"
                >
                  <span className="min-w-0 space-y-0.5">
                    <span className="block text-xs font-semibold text-ink-primary">
                      {messages.settings.animationsLabel}
                    </span>
                    <span className="block text-[11px] leading-snug text-ink-muted">
                      {messages.settings.animationsDesc}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={`studio-switch-track relative inline-flex h-5 w-9 shrink-0 items-center rounded-[var(--radius-pill)] border ${
                      settings.animationsEnabled
                        ? "border-accent-amber bg-accent-amber"
                        : "border-line-strong bg-surface-raised"
                    }`}
                  >
                    <span
                      className={`studio-switch-thumb inline-block h-3.5 w-3.5 rounded-[var(--radius-pill)] ${
                        settings.animationsEnabled
                          ? "translate-x-4 bg-ink-on-accent"
                          : "translate-x-0.5 bg-ink-secondary"
                      }`}
                    />
                  </span>
                </button>
                {prefersReducedMotion && (
                  <p className="text-[11px] text-ink-muted">
                    {messages.settings.reducedMotionNotice}
                  </p>
                )}
              </div>
            </section>

            <section className="space-y-3.5 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                {messages.settings.geminiHeading}
              </h3>

              <div className="space-y-2">
                <label htmlFor="gemini-api-key" className="block text-sm font-medium text-ink-secondary">
                  {messages.settings.apiKeyLabel}
                </label>

                {hasStoredApiKey && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3 py-2 ${
                      isUsingLocalFileFallback
                        ? "border-accent-amber-border bg-accent-amber-soft"
                        : "border-studio-emerald-border bg-studio-emerald-soft"
                    }`}
                  >
                    <span
                      className={`inline-flex items-start gap-1.5 text-xs font-medium ${
                        isUsingLocalFileFallback ? "text-accent-amber" : "text-studio-emerald"
                      }`}
                    >
                      {isUsingLocalFileFallback ? (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>
                        {isUsingLocalFileFallback
                          ? t(messages.settings.apiKeyLocalFallback, { hint: apiKeyHintSuffix })
                          : settings.apiKeyInKeyring === true
                            ? t(messages.settings.apiKeyKeyring, { hint: apiKeyHintSuffix })
                            : t(messages.settings.apiKeyStored, { hint: apiKeyHintSuffix })}
                      </span>
                    </span>

                    {!isConfirmingDeleteKey ? (
                      <button
                        ref={deleteKeyTriggerButtonRef}
                        type="button"
                        onClick={() => {
                          setApiKeyError(null);
                          setApiKeyNotice(null);
                          setIsConfirmingDeleteKey(true);
                        }}
                        disabled={isUpdatingApiKey}
                        className="studio-btn inline-flex items-center gap-1 rounded-[var(--radius-chip)] border border-studio-crimson-border bg-studio-crimson-soft px-2.5 py-1 text-[11px] font-semibold text-ink-primary hover:bg-studio-crimson-fill hover:text-ink-on-crimson disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        <span>{messages.settings.deleteKey}</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5" role="group" aria-label={messages.settings.deleteKeyConfirmAria}>
                        <span className="text-[11px] font-medium text-ink-primary">{messages.settings.areYouSure}</span>
                        <button
                          type="button"
                          onClick={() => void handleClearApiKey()}
                          disabled={isUpdatingApiKey}
                          className="studio-btn inline-flex items-center gap-1 rounded-[var(--radius-chip)] border border-studio-crimson-border bg-studio-crimson-fill px-2.5 py-1 text-[11px] font-semibold text-ink-on-crimson hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {isUpdatingApiKey ? messages.common.deleting : messages.settings.deleteKeyBtn}
                        </button>
                        <button
                          ref={cancelDeleteKeyButtonRef}
                          type="button"
                          onClick={() => {
                            restoreDeleteKeyFocusRef.current = true;
                            setIsConfirmingDeleteKey(false);
                          }}
                          disabled={isUpdatingApiKey}
                          className="studio-btn rounded-[var(--radius-chip)] border border-line-subtle bg-surface-card px-2 py-1 text-[11px] font-medium text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:opacity-50"
                        >
                          {messages.settings.deleteKeyCancel}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {keyringWarning && (
                  <div
                    role="status"
                    className="flex items-start gap-2 rounded-[var(--radius-control)] border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                    <span>{format.backendMessage(keyringWarning)}</span>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <div className="relative flex min-w-0 flex-1 items-center">
                    <input
                      ref={apiKeyInputRef}
                      id="gemini-api-key"
                      type={showKey ? "text" : "password"}
                      value={apiKeyInput}
                      onChange={(event) => {
                        setApiKeyInput(event.target.value);
                        setApiKeyError(null);
                        setApiKeyNotice(null);
                      }}
                      placeholder={
                        hasStoredApiKey
                          ? messages.settings.apiKeyPlaceholderReplace
                          : messages.settings.apiKeyPlaceholderNew
                      }
                      autoComplete="off"
                      className="studio-input w-full py-2 pl-3 pr-10 font-mono text-sm text-ink-primary placeholder:text-ink-muted"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((prev) => !prev)}
                      aria-label={
                        showKey ? messages.settings.hideApiKeyAria : messages.settings.showApiKeyAria
                      }
                      className="studio-btn absolute right-2 flex h-7 w-7 items-center justify-center rounded-[var(--radius-chip)] text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                    >
                      {showKey ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveApiKey()}
                    disabled={isUpdatingApiKey || !hasUnsavedApiKeyInput}
                    className="studio-btn inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-accent-amber-border bg-accent-amber-soft px-3 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isUpdatingApiKey ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {hasStoredApiKey ? messages.settings.updateKey : messages.settings.saveKey}
                    </span>
                  </button>
                </div>

                {hasUnsavedApiKeyInput && (
                  <p className="text-xs text-accent-amber">
                    {messages.settings.unsavedKeyHintBefore}{" "}
                    <strong className="font-semibold">{messages.settings.unsavedKeyHintStrong}</strong>{" "}
                    {messages.settings.unsavedKeyHintAfter}
                  </p>
                )}

                {apiKeyNotice && (
                  <p
                    role="status"
                    aria-live="polite"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-emerald"
                  >
                    <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{apiKeyNotice}</span>
                  </p>
                )}

                {apiKeyError && (
                  <p
                    role="alert"
                    className="rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                  >
                    {apiKeyError}
                  </p>
                )}

                <p className="text-xs text-ink-muted">
                  {messages.settings.apiKeyStorageNote}
                </p>
              </div>

              <div className="rounded-[var(--radius-control)] border border-accent-amber-border bg-surface-input">
                <button
                  type="button"
                  aria-expanded={isGuideOpen}
                  aria-controls="gemini-api-eli5-guide"
                  onClick={() => setIsGuideOpen((prev) => !prev)}
                  className={`studio-btn flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-surface-raised focus-visible:outline-offset-[-2px] ${
                    isGuideOpen
                      ? "rounded-t-[calc(var(--radius-control)-1px)]"
                      : "rounded-[calc(var(--radius-control)-1px)]"
                  }`}
                >
                  <span className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                    <BookOpen className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                    {messages.settings.guideHeading}
                  </span>
                  {isGuideOpen ? (
                    <ChevronUp className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  )}
                </button>

                {isGuideOpen && (
                  <div
                    id="gemini-api-eli5-guide"
                    className="space-y-3 border-t border-line-subtle px-3.5 py-3 text-xs leading-relaxed text-ink-secondary"
                  >
                    <p className="text-ink-primary">
                      {messages.settings.guideIntro}
                    </p>

                    <ol className="space-y-2.5">
                      <li className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-pill)] bg-accent-amber-soft font-mono text-[11px] font-semibold text-accent-amber">
                          1
                        </span>
                        <div className="space-y-1.5">
                          <p>
                            <strong className="font-semibold text-ink-primary">
                              {messages.settings.guideStep1Title}
                            </strong>{" "}
                            {messages.settings.guideStep1Body}
                          </p>
                          <button
                            type="button"
                            disabled={isOpeningUrl}
                            onClick={() => void handleOpenAiStudio()}
                            className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:opacity-50"
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {isOpeningUrl
                                ? messages.settings.openingBrowser
                                : messages.settings.openAiStudioBtn}
                            </span>
                          </button>
                        </div>
                      </li>

                      <li className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-pill)] bg-accent-amber-soft font-mono text-[11px] font-semibold text-accent-amber">
                          2
                        </span>
                        <p>
                          <strong className="font-semibold text-ink-primary">
                            {messages.settings.guideStep2Title}
                          </strong>{" "}
                          {messages.settings.guideStep2Body}
                        </p>
                      </li>

                      <li className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-pill)] bg-accent-amber-soft font-mono text-[11px] font-semibold text-accent-amber">
                          3
                        </span>
                        <p>
                          <strong className="font-semibold text-ink-primary">
                            {messages.settings.guideStep3TitleBefore}{" "}
                            <code
                              translate="no"
                              className="rounded-[var(--radius-chip)] bg-surface-raised px-1 py-0.5 font-mono text-[11px] text-ink-primary"
                            >
                              AIza…
                            </code>{" "}
                            {messages.settings.guideStep3TitleAfter}
                          </strong>{" "}
                          {messages.settings.guideStep3Body1}{" "}
                          <em>{messages.settings.apiKeyLabel}</em>{" "}
                          {messages.settings.guideStep3Body2}{" "}
                          <strong className="text-ink-primary">{messages.settings.saveKey}</strong>{" "}
                          {messages.settings.guideStep3Body3}{" "}
                          <strong className="text-ink-primary">{messages.settings.saveSettings}</strong>{" "}
                          {messages.settings.guideStep3Body4}
                        </p>
                      </li>
                    </ol>

                    <div className="flex items-start gap-2 rounded-[var(--radius-control)] border border-studio-emerald-border bg-studio-emerald-soft px-3 py-2 text-[11px] text-ink-primary">
                      <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
                      <p>
                        <strong className="font-semibold">{messages.settings.guideFreeQuotaTitle}</strong>{" "}
                        {messages.settings.guideFreeQuotaBody1}{" "}
                        <strong className="font-semibold">{messages.common.engines.edge}</strong>{" "}
                        {messages.settings.guideFreeQuotaBody2}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="default-gemini-model" className="block text-sm font-medium text-ink-secondary">
                    {messages.settings.defaultGeminiModel}
                  </label>
                    <select
                      id="default-gemini-model"
                      value={draft.defaultGeminiModel}
                      onChange={(event) => {
                        if (playingPreviewSlot === "gemini" || loadingPreviewSlot === "gemini") {
                          stopVoicePreview();
                        }
                        setPreviewNotice((prev) => (prev?.slot === "gemini" ? null : prev));
                        setDraft((prev) => ({ ...prev, defaultGeminiModel: event.target.value }));
                      }}
                      className="studio-input w-full px-3 py-2 text-sm text-ink-primary"
                    >
                    {GEMINI_MODELS.map((model) => (
                      <option key={model.id} value={model.id}>
                        {messages.settings.geminiModels[model.id]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="default-gemini-voice" className="block text-sm font-medium text-ink-secondary">
                    {messages.settings.defaultGeminiVoice}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      id="default-gemini-voice"
                      value={draft.defaultGeminiVoice}
                      onChange={(event) => {
                        if (playingPreviewSlot === "gemini" || loadingPreviewSlot === "gemini") {
                          stopVoicePreview();
                        }
                        setPreviewNotice((prev) => (prev?.slot === "gemini" ? null : prev));
                        setDraft((prev) => ({ ...prev, defaultGeminiVoice: event.target.value }));
                      }}
                      className="studio-input min-w-0 flex-1 px-3 py-2 text-sm text-ink-primary"
                    >
                      {GEMINI_VOICES.map((voice) => (
                        <option key={voice.id} value={voice.id}>
                          {messages.settings.geminiVoices[voice.id]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        void handlePreviewVoice(
                          "gemini",
                          draft.defaultGeminiModel === "gemini-3.8-flash-tts"
                            ? "gemini-flash"
                            : "gemini-lite",
                          draft.defaultGeminiVoice,
                          "en-tr",
                          draft.defaultGeminiModel,
                        )
                      }
                      aria-label={
                        playingPreviewSlot === "gemini"
                          ? messages.settings.previewGeminiStopAria
                          : messages.settings.previewGeminiPlayAria
                      }
                      title={
                        playingPreviewSlot === "gemini"
                          ? messages.settings.previewStop
                          : messages.settings.previewListen
                      }
                      className={`studio-btn inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium ${
                        playingPreviewSlot === "gemini"
                          ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                          : "border-line-subtle bg-surface-raised text-ink-primary hover:border-line-default"
                      }`}
                    >
                      {loadingPreviewSlot === "gemini" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-amber" aria-hidden="true" />
                      ) : playingPreviewSlot === "gemini" ? (
                        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                      )}
                      <span>
                        {playingPreviewSlot === "gemini"
                          ? messages.settings.previewStop
                          : messages.settings.previewListen}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              {previewNotice?.slot === "gemini" && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-start gap-2 rounded-[var(--radius-control)] border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                  <span>{previewNotice.message}</span>
                </div>
              )}

              {previewError?.slot === "gemini" && (
                <p
                  role="alert"
                  className="rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                >
                  {previewError.message}
                </p>
              )}
            </section>

            <section className="space-y-3.5 border-t border-line-subtle pt-4">
              <div className="space-y-0.5">
                <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                  {messages.settings.edgeHeading}
                </h3>
                <p className="text-xs text-ink-muted">
                  {messages.settings.edgeDesc}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="edge-voice-en" className="block text-sm font-medium text-ink-secondary">
                    {messages.settings.edgeVoiceEnLabel}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      id="edge-voice-en"
                      value={draft.defaultEdgeVoiceEn}
                      onChange={(event) => {
                        if (playingPreviewSlot === "edge-en" || loadingPreviewSlot === "edge-en") {
                          stopVoicePreview();
                        }
                        setDraft((prev) => ({ ...prev, defaultEdgeVoiceEn: event.target.value }));
                      }}
                      className="studio-input min-w-0 flex-1 px-3 py-2 text-sm text-ink-primary"
                    >
                      {EDGE_EN_VOICE_GROUPS.map((group) => (
                        <optgroup key={group.groupKey} label={messages.settings.edgeEnGroups[group.groupKey]}>
                          {group.voices.map((voice) => (
                            <option key={voice.id} value={voice.id}>
                              {messages.settings.edgeVoices[voice.id]}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        void handlePreviewVoice("edge-en", "edge", draft.defaultEdgeVoiceEn, "en-tr")
                      }
                      aria-label={
                        playingPreviewSlot === "edge-en"
                          ? messages.settings.previewEdgeEnStopAria
                          : messages.settings.previewEdgeEnPlayAria
                      }
                      title={
                        playingPreviewSlot === "edge-en"
                          ? messages.settings.previewStop
                          : messages.settings.previewListen
                      }
                      className={`studio-btn inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium ${
                        playingPreviewSlot === "edge-en"
                          ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                          : "border-line-subtle bg-surface-raised text-ink-primary hover:border-line-default"
                      }`}
                    >
                      {loadingPreviewSlot === "edge-en" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-amber" aria-hidden="true" />
                      ) : playingPreviewSlot === "edge-en" ? (
                        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                      )}
                      <span>
                        {playingPreviewSlot === "edge-en"
                          ? messages.settings.previewStop
                          : messages.settings.previewListen}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="edge-voice-tr" className="block text-sm font-medium text-ink-secondary">
                    {messages.settings.edgeVoiceTrLabel}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      id="edge-voice-tr"
                      value={draft.defaultEdgeVoiceTr}
                      onChange={(event) => {
                        if (playingPreviewSlot === "edge-tr" || loadingPreviewSlot === "edge-tr") {
                          stopVoicePreview();
                        }
                        setDraft((prev) => ({ ...prev, defaultEdgeVoiceTr: event.target.value }));
                      }}
                      className="studio-input min-w-0 flex-1 px-3 py-2 text-sm text-ink-primary"
                    >
                      <optgroup label={messages.settings.edgeTrGroup}>
                        {EDGE_TR_VOICE_OPTIONS.map((voice) => (
                          <option key={voice.id} value={voice.id}>
                            {messages.settings.edgeVoices[voice.id]}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        void handlePreviewVoice("edge-tr", "edge", draft.defaultEdgeVoiceTr, "tr-en")
                      }
                      aria-label={
                        playingPreviewSlot === "edge-tr"
                          ? messages.settings.previewEdgeTrStopAria
                          : messages.settings.previewEdgeTrPlayAria
                      }
                      title={
                        playingPreviewSlot === "edge-tr"
                          ? messages.settings.previewStop
                          : messages.settings.previewListen
                      }
                      className={`studio-btn inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium ${
                        playingPreviewSlot === "edge-tr"
                          ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                          : "border-line-subtle bg-surface-raised text-ink-primary hover:border-line-default"
                      }`}
                    >
                      {loadingPreviewSlot === "edge-tr" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-amber" aria-hidden="true" />
                      ) : playingPreviewSlot === "edge-tr" ? (
                        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                      )}
                      <span>
                        {playingPreviewSlot === "edge-tr"
                          ? messages.settings.previewStop
                          : messages.settings.previewListen}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              {(previewError?.slot === "edge-en" || previewError?.slot === "edge-tr") && (
                <p
                  role="alert"
                  className="rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                >
                  {previewError.message}
                </p>
              )}
            </section>

            <section className="space-y-3.5 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                {messages.settings.defaultMixHeading}
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2 rounded-[var(--radius-control)] bg-surface-input p-3.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="default-orig-gain" className="text-sm font-medium text-ink-secondary">
                      {messages.mix.originalSpeech}
                    </label>
                    <span className="font-mono text-sm font-semibold tabular-nums text-accent-amber">
                      {format.percent(originalGainPct)}
                    </span>
                  </div>
                  <input
                    id="default-orig-gain"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={originalGainPct}
                    aria-valuetext={format.percentAria(originalGainPct)}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        defaultOriginalGain: Number(event.target.value) / 100,
                      }))
                    }
                    style={
                      {
                        "--range-progress": `${Math.min(100, Math.max(0, originalGainPct))}%`,
                      } as CSSProperties
                    }
                    className="studio-range studio-range-amber"
                  />
                  <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
                    <span>{format.percent(0)}</span>
                    <span>{t(messages.mix.defaultPercent, { percent: format.percent(30) })}</span>
                    <span>{format.percent(100)}</span>
                  </div>
                </div>

                <div className="space-y-2 rounded-[var(--radius-control)] bg-surface-input p-3.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="default-trans-gain" className="text-sm font-medium text-ink-secondary">
                      {messages.mix.myTranslation}
                    </label>
                    <span className="font-mono text-sm font-semibold tabular-nums text-studio-emerald">
                      {format.percent(translationGainPct)}
                    </span>
                  </div>
                  <input
                    id="default-trans-gain"
                    type="range"
                    min={0}
                    max={150}
                    step={5}
                    value={translationGainPct}
                    aria-valuetext={format.percentAria(translationGainPct)}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        defaultTranslationGain: Number(event.target.value) / 100,
                      }))
                    }
                    style={
                      {
                        "--range-progress": `${Math.min(100, Math.max(0, Math.round((draft.defaultTranslationGain / 1.5) * 100)))}%`,
                      } as CSSProperties
                    }
                    className="studio-range studio-range-emerald"
                  />
                  <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
                    <span>{format.percent(0)}</span>
                    <span>{t(messages.mix.defaultPercent, { percent: format.percent(80) })}</span>
                    <span>{format.percent(150)}</span>
                  </div>
                </div>
              </div>
            </section>

            <section className="space-y-3 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                {messages.settings.outputDirHeading}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="min-w-0 flex-1 truncate rounded-[var(--radius-control)] bg-surface-input px-3 py-2 font-mono text-xs text-ink-secondary"
                  title={draft.outputDir ?? messages.settings.defaultOutputDir}
                >
                  {draft.outputDir ?? messages.settings.defaultOutputDir}
                </div>
                <button
                  type="button"
                  onClick={handlePickOutputDir}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line-subtle bg-surface-raised px-3 py-2 text-xs font-medium text-ink-primary hover:border-line-default"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  {messages.settings.chooseFolder}
                </button>
                {draft.outputDir && (
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, outputDir: null }))}
                    className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line-subtle px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    {messages.common.defaultLabel}
                  </button>
                )}
              </div>
              <p className="text-xs text-ink-muted">
                {messages.settings.outputDirHint}
              </p>
            </section>

            <section className="space-y-3 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                {messages.settings.cacheHeading}
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                  <p className="text-xs tabular-nums text-ink-muted">
                    {cacheStats
                      ? tp(messages.settings.cacheEntries, cacheStats.entryCount, {
                          size: format.bytes(cacheStats.totalBytes),
                        })
                      : cacheStatsLoaded
                        ? messages.settings.cacheUnavailable
                        : messages.settings.cacheLoading}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleClearCache()}
                  disabled={isClearingCache || isPreparingTts || !cacheStats || cacheStats.entryCount === 0}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-fill px-3 py-1.5 text-xs font-medium text-ink-on-crimson hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {isClearingCache ? messages.settings.clearingCache : messages.settings.clearCache}
                </button>
              </div>
              {cacheNotice && (
                <p
                  role="status"
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-emerald"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  {cacheNotice}
                </p>
              )}
              {cacheError && (
                <p
                  role="alert"
                  className="rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                >
                  {cacheError}
                </p>
              )}
              {cacheStats?.cacheDir && (
                <p
                  translate="no"
                  className="truncate font-mono text-[11px] text-ink-muted"
                  title={cacheStats.cacheDir}
                >
                  {cacheStats.cacheDir}
                </p>
              )}
            </section>

            {onTrashAllSessions && (
              <section className="space-y-3 border-t border-line-subtle pt-4">
                <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                  {messages.settings.clearAllSessionsHeading}
                </h3>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Trash2 className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                    <p className="text-xs tabular-nums text-ink-muted">
                      {sessionsCount > 0
                        ? tp(messages.settings.clearAllSessionsCount, sessionsCount)
                        : messages.settings.clearAllSessionsEmpty}
                    </p>
                  </div>
                  {isConfirmingClearSessions ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isClearingSessions}
                        onClick={() => setIsConfirmingClearSessions(false)}
                        className="studio-btn rounded-[var(--radius-control)] border border-line-default bg-surface-raised px-3 py-1.5 text-xs font-medium text-ink-secondary hover:border-line-strong hover:text-ink-primary disabled:opacity-45"
                      >
                        {messages.sidebar.trashCancel}
                      </button>
                      <button
                        type="button"
                        disabled={isClearingSessions || sessionsCount === 0}
                        onClick={() => {
                          setIsClearingSessions(true);
                          setSessionsNotice(null);
                          setSessionsError(null);
                          void onTrashAllSessions()
                            .then(() => {
                              setIsConfirmingClearSessions(false);
                              setSessionsNotice(messages.settings.clearAllSessionsCleared);
                            })
                            .catch((err) => {
                              setSessionsError(
                                err instanceof Error
                                  ? format.backendMessage(err.message)
                                  : messages.settings.clearAllSessionsFailed,
                              );
                            })
                            .finally(() => {
                              setIsClearingSessions(false);
                            });
                        }}
                        className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-fill px-3 py-1.5 text-xs font-semibold text-ink-on-crimson hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {isClearingSessions ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {isClearingSessions
                          ? messages.sidebar.clearAllClearing
                          : messages.settings.clearAllSessionsConfirm}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={isClearingSessions || isPreparingTts || sessionsCount === 0}
                      onClick={() => {
                        setSessionsNotice(null);
                        setSessionsError(null);
                        setIsConfirmingClearSessions(true);
                      }}
                      className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-fill px-3 py-1.5 text-xs font-medium text-ink-on-crimson hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      {messages.settings.clearAllSessionsButton}
                    </button>
                  )}
                </div>
                {sessionsNotice && (
                  <p
                    role="status"
                    aria-live="polite"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-emerald"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    {sessionsNotice}
                  </p>
                )}
                {sessionsError && (
                  <p
                    role="alert"
                    className="rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                  >
                    {sessionsError}
                  </p>
                )}
              </section>
            )}

            <section className="space-y-3 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                {messages.settings.versionHeading}
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="font-mono text-xs tabular-nums text-ink-secondary">
                  {resolvedVersion ? `Kabin v${resolvedVersion}` : messages.settings.webPreviewVersion}
                </p>
                <button
                  type="button"
                  onClick={() => void handleCheckUpdates()}
                  disabled={isCheckingUpdates}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line-subtle bg-surface-raised px-3 py-1.5 text-xs font-medium text-ink-primary hover:border-line-default disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {isCheckingUpdates ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-amber" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                  )}
                  <span>
                    {isCheckingUpdates
                      ? messages.settings.checkingUpdates
                      : messages.settings.checkUpdates}
                  </span>
                </button>
              </div>

              {updateResult?.status === "up_to_date" && (
                <p
                  role="status"
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-emerald"
                >
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{messages.settings.upToDate}</span>
                </p>
              )}

              {updateResult?.status === "update_available" && (
                <div
                  role="status"
                  aria-live="polite"
                  className="space-y-2.5 rounded-[var(--radius-control)] border border-accent-amber-border bg-accent-amber-soft px-3.5 py-3 text-xs text-ink-primary"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-accent-amber">
                      {t(messages.settings.updateAvailable, {
                        version: updateResult.latestVersion ?? "",
                      })}
                    </span>
                    {updateResult.releaseUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          if (updateResult.releaseUrl) {
                            void handleOpenReleaseUrl(updateResult.releaseUrl);
                          }
                        }}
                        className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        {messages.settings.openDownloadPage}
                      </button>
                    )}
                  </div>
                  {updateResult.releaseNotes && (
                    <p className="line-clamp-4 whitespace-pre-line text-[11px] leading-relaxed text-ink-secondary">
                      {updateResult.releaseNotes}
                    </p>
                  )}
                </div>
              )}

              {(updateResult?.status === "not_published" || updateResult?.status === "offline") && (
                <p
                  role="status"
                  aria-live="polite"
                  className="rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-3 py-2 text-xs text-ink-secondary"
                >
                  {format.backendMessage(updateResult.message)}
                </p>
              )}

              {updateError && (
                <p
                  role="alert"
                  className="rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                >
                  {updateError}
                </p>
              )}
            </section>
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-line-subtle px-5 py-3.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={requestClose}
              className="studio-btn inline-flex items-center gap-2 rounded-[var(--radius-control)] border border-line-subtle px-3.5 py-2 text-xs font-medium text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-45"
            >
              {messages.common.cancel}
              <kbd className="studio-kbd">Esc</kbd>
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="studio-btn inline-flex items-center gap-2 rounded-[var(--radius-control)] bg-accent-amber px-4 py-2 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {isSaving ? messages.settings.savingSettings : messages.settings.saveSettings}
              </span>
              <span className="inline-flex items-center gap-0.5">
                {saveKeys.map((keyLabel, idx) => (
                  <Fragment key={keyLabel}>
                    {idx > 0 && (
                      <span aria-hidden="true" className="font-mono text-[9px] text-ink-on-accent/70">
                        +
                      </span>
                    )}
                    <kbd className="studio-kbd-on-accent">{keyLabel}</kbd>
                  </Fragment>
                ))}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
