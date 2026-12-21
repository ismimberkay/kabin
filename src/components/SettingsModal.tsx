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
import { THEME_PRESETS, UI_MODE_OPTIONS } from "../lib/theme";
import type {
  AppSettings,
  CacheStats,
  ThemeId,
  TtsEngine,
  UiMode,
  UpdateCheckResult,
} from "../types/app";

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
  onSelectTheme: (theme: ThemeId) => void;
  onSelectUiMode: (mode: UiMode) => void;
  onToggleAnimations: (enabled: boolean) => void;
  onClose: () => void;
  onSave: (next: AppSettings, pendingApiKey?: string) => Promise<void>;
  onSaveApiKey: (apiKey: string) => Promise<void>;
  onClearApiKey: () => Promise<void>;
  onClearCache: () => Promise<void>;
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
    group: "ABD ve Çok Dilli (Euro / Uluslararası)",
    voices: [
      { id: "en-US-AndrewMultilingualNeural", label: "Andrew (ABD · Erkek · Çok Dilli)" },
      { id: "en-US-AvaMultilingualNeural", label: "Ava (ABD · Kadın · Çok Dilli)" },
      { id: "en-US-BrianMultilingualNeural", label: "Brian (ABD · Erkek · Çok Dilli)" },
      { id: "en-US-EmmaMultilingualNeural", label: "Emma (ABD · Kadın · Çok Dilli)" },
      { id: "en-US-AriaNeural", label: "Aria (ABD · Kadın · Doğal)" },
      { id: "en-US-GuyNeural", label: "Guy (ABD · Erkek · Haber)" },
      { id: "en-US-JennyNeural", label: "Jenny (ABD · Kadın · Konuşma)" },
    ],
  },
  {
    group: "Britanya Aksanı (Birleşik Krallık)",
    voices: [
      { id: "en-GB-SoniaNeural", label: "Sonia (İngiltere · Kadın · Britanya)" },
      { id: "en-GB-RyanNeural", label: "Ryan (İngiltere · Erkek · Britanya)" },
      { id: "en-GB-LibbyNeural", label: "Libby (İngiltere · Kadın · Britanya)" },
    ],
  },
  {
    group: "Hindistan Aksanı",
    voices: [
      { id: "en-IN-NeerjaNeural", label: "Neerja (Hindistan · Kadın)" },
      { id: "en-IN-PrabhatNeural", label: "Prabhat (Hindistan · Erkek)" },
    ],
  },
  {
    group: "Avustralya Aksanı",
    voices: [
      { id: "en-AU-NatashaNeural", label: "Natasha (Avustralya · Kadın)" },
      { id: "en-AU-WilliamNeural", label: "William (Avustralya · Erkek)" },
    ],
  },
  {
    group: "İrlanda ve Kanada Aksanları",
    voices: [
      { id: "en-IE-EmilyNeural", label: "Emily (İrlanda · Kadın)" },
      { id: "en-IE-ConnorNeural", label: "Connor (İrlanda · Erkek)" },
      { id: "en-CA-ClaraNeural", label: "Clara (Kanada · Kadın)" },
      { id: "en-CA-LiamNeural", label: "Liam (Kanada · Erkek)" },
    ],
  },
] as const;

export const EDGE_EN_VOICE_OPTIONS = EDGE_EN_VOICE_GROUPS.flatMap((entry) =>
  entry.voices.map((voice) => ({ ...voice, accent: entry.group })),
);

export const EDGE_TR_VOICE_OPTIONS = [
  { id: "tr-TR-AhmetNeural", label: "Ahmet (Türkiye · Erkek)", accent: "Türkçe" },
  { id: "tr-TR-EmelNeural", label: "Emel (Türkiye · Kadın)", accent: "Türkçe" },
] as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsModal({
  isOpen,
  initialExpandApiGuide = false,
  settings,
  cacheStats,
  cacheStatsLoaded,
  isPreparingTts = false,
  isUiModeLocked = false,
  onBusyChange,
  onSelectTheme,
  onSelectUiMode,
  onToggleAnimations,
  onClose,
  onSave,
  onSaveApiKey,
  onClearApiKey,
  onClearCache,
  onRefreshDiagnostics,
}: SettingsModalProps) {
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

  const isBusy = isSaving || isUpdatingApiKey || isClearingCache;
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
            message: "Gemini seslerini önizlemek için önce API anahtarını gir.",
          });
          return;
        }
        if (apiKeyInput.trim().length > 0) {
          setPreviewError({
            slot,
            message: hasStoredApiKey
              ? "Önizlemek için önce girdiğin yeni anahtarı yanındaki Anahtarı Güncelle düğmesiyle kaydet."
              : "Önizlemek için önce girdiğin anahtarı yanındaki Anahtarı Kaydet düğmesiyle kaydet.",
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
            message:
              result.fallbackNotice?.trim() ||
              "Gemini kota sınırına ulaştığı için örnek ses Edge ile oynatıldı.",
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
          message: err instanceof Error ? err.message : "Örnek ses oynatılamadı.",
        });
      } finally {
        void onRefreshDiagnostics?.();
      }
    },
    [apiKeyInput, hasStoredApiKey, loadingPreviewSlot, onRefreshDiagnostics, playingPreviewSlot, stopVoicePreview],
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
      setApiKeyNotice("API anahtarı kaydedildi.");
    } catch (err) {
      setApiKeyError(err instanceof Error ? err.message : "API anahtarı kaydedilemedi.");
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
      setApiKeyNotice("API anahtarı silindi.");
      window.requestAnimationFrame(() => {
        apiKeyInputRef.current?.focus();
      });
    } catch (err) {
      setApiKeyError(err instanceof Error ? err.message : "API anahtarı silinemedi.");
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
      setErrorMsg(err instanceof Error ? err.message : "Ayarlar kaydedilemedi.");
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }, [
    apiKeyInput,
    draft,
    isClearingCache,
    isSaving,
    isUpdatingApiKey,
    onSave,
    settings.animationsEnabled,
    settings.theme,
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
          ? err.message
          : "Tarayıcı açılamadı. aistudio.google.com/apikey adresini kendin açabilirsin.",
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
      setErrorMsg(err instanceof Error ? err.message : "Klasör seçilemedi.");
    }
  };

  const handleClearCache = async () => {
    setIsClearingCache(true);
    setCacheNotice(null);
    setCacheError(null);
    try {
      await onClearCache();
      setCacheNotice("Ses önbelleği temizlendi.");
    } catch (err) {
      setCacheError(err instanceof Error ? err.message : "Önbellek temizlenemedi.");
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
          ? err.message
          : "Güncelleme denetimi şu an yapılamadı. İnternet bağlantını kontrol edip tekrar dene.",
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
        err instanceof Error ? err.message : "İndirme sayfası tarayıcıda açılamadı.",
      );
    }
  };

  const resolvedVersion = updateResult?.currentVersion ?? appVersion;
  const hasUnsavedApiKeyInput = apiKeyInput.trim().length > 0;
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
                Stüdyo Ayarları
              </h2>
              <p className="text-xs text-ink-muted">
                Görünüm, seslendirme motorları, varsayılan miks dengesi ve yerel depolama
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            disabled={isBusy}
            onClick={requestClose}
            aria-label="Ayarları kapat"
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
                  <span>Görünüm</span>
                </h3>
                <span className="text-[11px] text-ink-muted">Anında uygulanır</span>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium text-ink-secondary">Renk Teması</p>
                <div
                  role="radiogroup"
                  aria-label="Renk teması"
                  className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                >
                  {THEME_PRESETS.map((preset) => {
                    const isActive = settings.theme === preset.id;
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
                              {preset.label}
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
                            {preset.description}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-ink-secondary">Arayüz Modu</p>
                  {isUiModeLocked && (
                    <span className="text-[11px] text-accent-amber">
                      Aktif işlem sürerken değiştirilemez
                    </span>
                  )}
                </div>
                <div
                  role="radiogroup"
                  aria-label="Arayüz modu"
                  className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                >
                  {UI_MODE_OPTIONS.map((option) => {
                    const isActive = settings.uiMode === option.id;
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
                            {option.label}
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
                          {option.description}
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
                      Arayüz Animasyonları
                    </span>
                    <span className="block text-[11px] leading-snug text-ink-muted">
                      Geçişler, kayan seçiciler ve mikro etkileşimleri etkinleştirir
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
                    Sistemde &quot;Hareketi Azalt&quot; etkin olduğu için animasyonlar otomatik sınırlandırılır
                  </p>
                )}
              </div>
            </section>

            <section className="space-y-3.5 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                Gemini Seslendirme
              </h3>

              <div className="space-y-2">
                <label htmlFor="gemini-api-key" className="block text-sm font-medium text-ink-secondary">
                  Google AI Studio API Anahtarı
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
                          ? `Yerel ayar dosyasında kayıtlı${settings.apiKeyHint ? ` (${settings.apiKeyHint})` : ""} — işletim sistemi kasasına erişilemedi`
                          : settings.apiKeyInKeyring === true
                            ? `İşletim sistemi kasasında şifreli kayıtlı${settings.apiKeyHint ? ` (${settings.apiKeyHint})` : ""}`
                            : `API anahtarı kayıtlı${settings.apiKeyHint ? ` (${settings.apiKeyHint})` : ""}`}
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
                        <span>Anahtarı Sil</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5" role="group" aria-label="Anahtar silme onayı">
                        <span className="text-[11px] font-medium text-ink-primary">Emin misin?</span>
                        <button
                          type="button"
                          onClick={() => void handleClearApiKey()}
                          disabled={isUpdatingApiKey}
                          className="studio-btn inline-flex items-center gap-1 rounded-[var(--radius-chip)] border border-studio-crimson-border bg-studio-crimson-fill px-2.5 py-1 text-[11px] font-semibold text-ink-on-crimson hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {isUpdatingApiKey ? "Siliniyor…" : "Sil"}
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
                          İptal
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
                    <span>{keyringWarning}</span>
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
                        hasStoredApiKey ? "Yeni anahtar girerek değiştir (AIza…)" : "AIza…"
                      }
                      autoComplete="off"
                      className="studio-input w-full py-2 pl-3 pr-10 font-mono text-sm text-ink-primary placeholder:text-ink-muted"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((prev) => !prev)}
                      aria-label={showKey ? "API anahtarını gizle" : "API anahtarını göster"}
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
                    <span>{hasStoredApiKey ? "Anahtarı Güncelle" : "Anahtarı Kaydet"}</span>
                  </button>
                </div>

                {hasUnsavedApiKeyInput && (
                  <p className="text-xs text-accent-amber">
                    Girdiğin anahtar henüz kaydedilmedi — yanındaki düğmeyle hemen kaydedebilir veya alttaki{" "}
                    <strong className="font-semibold">Ayarları Kaydet</strong> ile tüm ayarlarla birlikte uygulayabilirsin.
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
                  Anahtar öncelikle işletim sisteminin güvenli kasasında şifreli saklanır; kasa kullanılamıyorsa yalnızca bu cihazdaki yerel ayar dosyasına yazılır ve üçüncü taraflarla paylaşılmaz.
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
                    API Anahtarı Nasıl Alınır? — 1 Dakikada Kurulum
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
                      Hiç teknik bilgi gerekmez — bir şifre oluşturur gibi 3 kısa adımda ücretsiz anahtarını alabilirsin:
                    </p>

                    <ol className="space-y-2.5">
                      <li className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-pill)] bg-accent-amber-soft font-mono text-[11px] font-semibold text-accent-amber">
                          1
                        </span>
                        <div className="space-y-1.5">
                          <p>
                            <strong className="font-semibold text-ink-primary">
                              Google AI Studio&apos;ya Google hesabınla gir:
                            </strong>{" "}
                            Normal Gmail hesabınla oturum açman yeterli.
                          </p>
                          <button
                            type="button"
                            disabled={isOpeningUrl}
                            onClick={() => void handleOpenAiStudio()}
                            className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:opacity-50"
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {isOpeningUrl ? "Tarayıcı açılıyor…" : "aistudio.google.com/apikey Sayfasını Aç"}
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
                            &quot;Create API Key&quot; butonuna bas:
                          </strong>{" "}
                          Açılan pencerede yeni bir proje oluştur veya hazır projeyi seçerek anahtar üret.
                        </p>
                      </li>

                      <li className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-pill)] bg-accent-amber-soft font-mono text-[11px] font-semibold text-accent-amber">
                          3
                        </span>
                        <p>
                          <strong className="font-semibold text-ink-primary">
                            Çıkan{" "}
                            <code
                              translate="no"
                              className="rounded-[var(--radius-chip)] bg-surface-raised px-1 py-0.5 font-mono text-[11px] text-ink-primary"
                            >
                              AIza…
                            </code>{" "}
                            kodunu kopyala ve yapıştır:
                          </strong>{" "}
                          Kodu yukarıdaki <em>Google AI Studio API Anahtarı</em> kutusuna yapıştırıp yanındaki{" "}
                          <strong className="text-ink-primary">Anahtarı Kaydet</strong> düğmesine bas (istersen doğrudan pencerenin altından{" "}
                          <strong className="text-ink-primary">Ayarları Kaydet</strong> ile tüm ayarlarla birlikte kaydedebilirsin).
                        </p>
                      </li>
                    </ol>

                    <div className="flex items-start gap-2 rounded-[var(--radius-control)] border border-studio-emerald-border bg-studio-emerald-soft px-3 py-2 text-[11px] text-ink-primary">
                      <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
                      <p>
                        <strong className="font-semibold">Ücretsiz Kullanım Kotası + Hesapsız Seçenek:</strong>{" "}
                        Google AI Studio kredi kartı istemeden günlük ücretsiz kullanım kotası sunar. Anahtar almak istemezsen de stüdyoda{" "}
                        <strong className="font-semibold">Edge Seslendirme</strong>{" "}
                        motorunu seçerek anında ve tamamen ücretsiz çalışabilirsin.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="default-gemini-model" className="block text-sm font-medium text-ink-secondary">
                    Varsayılan Gemini Modeli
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
                        {model.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="default-gemini-voice" className="block text-sm font-medium text-ink-secondary">
                    Varsayılan Gemini Sesi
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
                          {voice.label}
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
                          ? "Gemini ses önizlemesini durdur"
                          : "Gemini sesini örnek dinle"
                      }
                      title="Örnek Dinle"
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
                      <span>{playingPreviewSlot === "gemini" ? "Durdur" : "Örnek Dinle"}</span>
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
                  Edge Seslendirme ve Aksan Seçimi (Hesapsız)
                </h3>
                <p className="text-xs text-ink-muted">
                  Britanya, Hindistan, Avustralya, İrlanda, Kanada ve ABD aksanlarıyla farklı konuşmacılara alışabilirsin.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="edge-voice-en" className="block text-sm font-medium text-ink-secondary">
                    İngilizce Ses ve Aksan (EN → TR)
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
                        <optgroup key={group.group} label={group.group}>
                          {group.voices.map((voice) => (
                            <option key={voice.id} value={voice.id}>
                              {voice.label}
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
                          ? "İngilizce Edge ses önizlemesini durdur"
                          : "İngilizce Edge sesini örnek dinle"
                      }
                      title="Örnek Dinle"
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
                      <span>{playingPreviewSlot === "edge-en" ? "Durdur" : "Örnek Dinle"}</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="edge-voice-tr" className="block text-sm font-medium text-ink-secondary">
                    Türkçe Ses (TR → EN)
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
                      {EDGE_TR_VOICE_OPTIONS.map((voice) => (
                        <option key={voice.id} value={voice.id}>
                          {voice.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        void handlePreviewVoice("edge-tr", "edge", draft.defaultEdgeVoiceTr, "tr-en")
                      }
                      aria-label={
                        playingPreviewSlot === "edge-tr"
                          ? "Türkçe Edge ses önizlemesini durdur"
                          : "Türkçe Edge sesini örnek dinle"
                      }
                      title="Örnek Dinle"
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
                      <span>{playingPreviewSlot === "edge-tr" ? "Durdur" : "Örnek Dinle"}</span>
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
                Varsayılan Miks Dengesi
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2 rounded-[var(--radius-control)] bg-surface-input p-3.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="default-orig-gain" className="text-sm font-medium text-ink-secondary">
                      Orijinal Konuşma
                    </label>
                    <span className="font-mono text-sm font-semibold tabular-nums text-accent-amber">
                      %{Math.round(draft.defaultOriginalGain * 100)}
                    </span>
                  </div>
                  <input
                    id="default-orig-gain"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={Math.round(draft.defaultOriginalGain * 100)}
                    aria-valuetext={`Yüzde ${Math.round(draft.defaultOriginalGain * 100)}`}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        defaultOriginalGain: Number(event.target.value) / 100,
                      }))
                    }
                    style={
                      {
                        "--range-progress": `${Math.min(100, Math.max(0, Math.round(draft.defaultOriginalGain * 100)))}%`,
                      } as CSSProperties
                    }
                    className="studio-range studio-range-amber"
                  />
                  <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
                    <span>%0</span>
                    <span>Varsayılan %30</span>
                    <span>%100</span>
                  </div>
                </div>

                <div className="space-y-2 rounded-[var(--radius-control)] bg-surface-input p-3.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="default-trans-gain" className="text-sm font-medium text-ink-secondary">
                      Çeviri Sesim
                    </label>
                    <span className="font-mono text-sm font-semibold tabular-nums text-studio-emerald">
                      %{Math.round(draft.defaultTranslationGain * 100)}
                    </span>
                  </div>
                  <input
                    id="default-trans-gain"
                    type="range"
                    min={0}
                    max={150}
                    step={5}
                    value={Math.round(draft.defaultTranslationGain * 100)}
                    aria-valuetext={`Yüzde ${Math.round(draft.defaultTranslationGain * 100)}`}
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
                    <span>%0</span>
                    <span>Varsayılan %80</span>
                    <span>%150</span>
                  </div>
                </div>
              </div>
            </section>

            <section className="space-y-3 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                Oturum Kayıt Klasörü
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="min-w-0 flex-1 truncate rounded-[var(--radius-control)] bg-surface-input px-3 py-2 font-mono text-xs text-ink-secondary"
                  title={draft.outputDir ?? "Varsayılan uygulama kayıt klasörü"}
                >
                  {draft.outputDir ?? "Varsayılan uygulama kayıt klasörü"}
                </div>
                <button
                  type="button"
                  onClick={handlePickOutputDir}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line-subtle bg-surface-raised px-3 py-2 text-xs font-medium text-ink-primary hover:border-line-default"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  Klasör Seç
                </button>
                {draft.outputDir && (
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, outputDir: null }))}
                    className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line-subtle px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Varsayılan
                  </button>
                )}
              </div>
              <p className="text-xs text-ink-muted">
                Yeni klasör yalnızca bundan sonraki kayıtlar için geçerlidir; mevcut oturumlar taşınana kadar eski klasörde kalır.
              </p>
            </section>

            <section className="space-y-3 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                Yerel Ses Önbelleği
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                  <p className="text-xs tabular-nums text-ink-muted">
                    {cacheStats
                      ? `${cacheStats.entryCount} ses dosyası · ${formatBytes(cacheStats.totalBytes)}`
                      : cacheStatsLoaded
                        ? "Önbellek bilgisi şu an kullanılamıyor."
                        : "Önbellek bilgisi yükleniyor…"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleClearCache()}
                  disabled={isClearingCache || isPreparingTts || !cacheStats || cacheStats.entryCount === 0}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-fill px-3 py-1.5 text-xs font-medium text-ink-on-crimson hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {isClearingCache ? "Temizleniyor…" : "Önbelleği Temizle"}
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

            <section className="space-y-3 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                Uygulama Sürümü ve Güncelleme
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="font-mono text-xs tabular-nums text-ink-secondary">
                  {resolvedVersion ? `Kabin v${resolvedVersion}` : "Kabin (Web önizleme)"}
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
                  <span>{isCheckingUpdates ? "Denetleniyor…" : "Güncellemeleri Denetle"}</span>
                </button>
              </div>

              {updateResult?.status === "up_to_date" && (
                <p
                  role="status"
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-emerald"
                >
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Uygulama güncel</span>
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
                      Yeni sürüm hazır: v{updateResult.latestVersion}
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
                        İndirme Sayfasını Aç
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
                  {updateResult.message}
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
              İptal
              <kbd className="studio-kbd">Esc</kbd>
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="studio-btn inline-flex items-center gap-2 rounded-[var(--radius-control)] bg-accent-amber px-4 py-2 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isSaving ? "Kaydediliyor…" : "Ayarları Kaydet"}</span>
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
