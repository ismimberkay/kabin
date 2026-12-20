import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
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
import type { AppSettings, CacheStats, UpdateCheckResult } from "../types/app";

type PreviewSlot = "gemini" | "edge-en" | "edge-tr";

export interface SettingsModalProps {
  isOpen: boolean;
  initialExpandApiGuide?: boolean;
  settings: AppSettings;
  cacheStats: CacheStats | null;
  cacheStatsLoaded: boolean;
  onClose: () => void;
  onSave: (next: AppSettings, pendingApiKey?: string) => Promise<void>;
  onSaveApiKey: (apiKey: string) => Promise<void>;
  onClearApiKey: () => Promise<void>;
  onClearCache: () => Promise<void>;
}

const GEMINI_API_STUDIO_URL = "https://aistudio.google.com/apikey";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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

const EDGE_EN_VOICES = [
  { id: "en-US-AndrewMultilingualNeural", label: "Andrew (Erkek · Çok Dilli)" },
  { id: "en-US-AvaMultilingualNeural", label: "Ava (Kadın · Çok Dilli)" },
  { id: "en-US-BrianMultilingualNeural", label: "Brian (Erkek · Çok Dilli)" },
  { id: "en-US-EmmaMultilingualNeural", label: "Emma (Kadın · Çok Dilli)" },
  { id: "en-US-GuyNeural", label: "Guy (Erkek · Haber)" },
  { id: "en-US-JennyNeural", label: "Jenny (Kadın · Doğal)" },
] as const;

const EDGE_TR_VOICES = [
  { id: "tr-TR-AhmetNeural", label: "Ahmet (Erkek · Türkçe)" },
  { id: "tr-TR-EmelNeural", label: "Emel (Kadın · Türkçe)" },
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
  onClose,
  onSave,
  onSaveApiKey,
  onClearApiKey,
  onClearCache,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [isUpdatingApiKey, setIsUpdatingApiKey] = useState(false);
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
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previewAudioCtxRef = useRef<AudioContext | null>(null);
  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const previewRequestIdRef = useRef<number>(0);
  const wasOpenRef = useRef<boolean>(false);
  const initialExpandApiGuideRef = useRef(initialExpandApiGuide);
  initialExpandApiGuideRef.current = initialExpandApiGuide;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const hasStoredApiKey = Boolean(settings.hasApiKey || settings.geminiApiKey.trim().length > 0);

  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const saveShortcut = isApple ? "⌘S" : "Ctrl+S";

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
      setApiKeyNotice(null);
      setApiKeyError(null);
      setErrorMsg(null);
      setCacheNotice(null);
      setCacheError(null);
      setPreviewError(null);
      setUpdateError(null);
      setShowKey(false);
      setIsGuideOpen(initialExpandApiGuide || !hasStoredApiKey);
    } else if (isOpen && wasOpenRef.current) {
      setDraft((prev) => ({
        ...prev,
        hasApiKey: settings.hasApiKey,
        apiKeyHint: settings.apiKeyHint,
        apiKeyInKeyring: settings.apiKeyInKeyring,
      }));
    } else if (!isOpen) {
      disposePreviewAudio();
    }
    wasOpenRef.current = isOpen;
  }, [disposePreviewAudio, hasStoredApiKey, initialExpandApiGuide, isOpen, settings]);

  useEffect(() => {
    return () => {
      disposePreviewAudio();
    };
  }, [disposePreviewAudio]);

  const handlePreviewVoice = useCallback(
    async (
      slot: PreviewSlot,
      engine: "gemini-lite" | "edge",
      voice: string,
      language: "en-tr" | "tr-en",
    ) => {
      if (playingPreviewSlot === slot || loadingPreviewSlot === slot) {
        stopVoicePreview();
        return;
      }

      stopVoicePreview();
      setPreviewError(null);

      if (engine === "gemini-lite") {
        if (!hasStoredApiKey && apiKeyInput.trim().length === 0) {
          setPreviewError({
            slot,
            message: "Gemini seslerini önizlemek için önce API anahtarını gir.",
          });
          return;
        }
        if (!hasStoredApiKey && apiKeyInput.trim().length > 0) {
          setPreviewError({
            slot,
            message: "Önizlemek için önce girdiğin API anahtarını kaydet.",
          });
          return;
        }
      }

      const requestId = previewRequestIdRef.current + 1;
      previewRequestIdRef.current = requestId;
      setLoadingPreviewSlot(slot);

      try {
        const result = await previewVoice(engine, voice, language);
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
      }
    },
    [apiKeyInput, hasStoredApiKey, loadingPreviewSlot, playingPreviewSlot, stopVoicePreview],
  );

  const handleSaveApiKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed || isUpdatingApiKey) {
      return;
    }
    setIsUpdatingApiKey(true);
    setApiKeyError(null);
    setApiKeyNotice(null);
    try {
      await onSaveApiKey(trimmed);
      setApiKeyInput("");
      setShowKey(false);
      setApiKeyNotice("API anahtarı güvenli kasaya kaydedildi.");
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
      setApiKeyNotice("API anahtarı silindi.");
    } catch (err) {
      setApiKeyError(err instanceof Error ? err.message : "API anahtarı silinemedi.");
    } finally {
      setIsUpdatingApiKey(false);
    }
  };

  const handleSave = useCallback(async () => {
    if (isSaving) {
      return;
    }
    setIsSaving(true);
    setErrorMsg(null);
    try {
      const pendingKey = apiKeyInput.trim();
      await onSave(draft, pendingKey.length > 0 ? pendingKey : undefined);
      setApiKeyInput("");
      onCloseRef.current();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Ayarlar kaydedilemedi.");
    } finally {
      setIsSaving(false);
    }
  }, [apiKeyInput, draft, isSaving, onSave]);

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
      previouslyFocused?.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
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
        );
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--color-surface-overlay)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[88dvh] w-full max-w-2xl flex-col border border-line-default bg-surface-card"
        style={{ borderRadius: "var(--radius-panel)", boxShadow: "var(--shadow-modal)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line-subtle px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
              <Settings className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 id="settings-modal-title" className="text-base font-semibold text-ink-primary">
                Stüdyo Ayarları
              </h2>
              <p className="text-xs text-ink-muted">
                Seslendirme motorları, varsayılan miks dengesi ve yerel depolama
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Ayarları kapat"
            className="studio-btn flex h-8 w-8 items-center justify-center rounded-lg text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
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
                className="rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3.5 py-2.5 text-sm text-ink-primary"
              >
                {errorMsg}
              </div>
            )}

            <section className="space-y-3.5">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                Gemini Seslendirme
              </h3>

              <div className="space-y-2">
                <label htmlFor="gemini-api-key" className="block text-sm font-medium text-ink-secondary">
                  Google AI Studio API Anahtarı
                </label>

                {hasStoredApiKey && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-studio-emerald-border bg-studio-emerald-soft px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-studio-emerald">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {settings.apiKeyInKeyring !== false
                          ? `Anahtar sistem kasasında kayıtlı${settings.apiKeyHint ? ` (${settings.apiKeyHint})` : ""}`
                          : `API anahtarı kayıtlı${settings.apiKeyHint ? ` (${settings.apiKeyHint})` : ""}`}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleClearApiKey()}
                      disabled={isUpdatingApiKey}
                      className="studio-btn inline-flex items-center gap-1 rounded-md border border-studio-crimson-border bg-studio-crimson-fill px-2.5 py-1 text-[11px] font-semibold text-ink-primary hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      <span>{isUpdatingApiKey ? "Siliniyor…" : "Anahtarı Sil"}</span>
                    </button>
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
                      className="studio-btn absolute right-2 flex h-7 w-7 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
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
                    disabled={isUpdatingApiKey || apiKeyInput.trim().length === 0}
                    className="studio-btn inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-[10px] border border-accent-amber-border bg-accent-amber-soft px-3 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isUpdatingApiKey ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{hasStoredApiKey ? "Anahtarı Güncelle" : "Anahtarı Kaydet"}</span>
                  </button>
                </div>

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
                    className="rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                  >
                    {apiKeyError}
                  </p>
                )}

                <p className="text-xs text-ink-muted">
                  Anahtar işletim sisteminin güvenli kasasında şifreli saklanır; arayüze geri gönderilmez ve üçüncü taraflarla paylaşılmaz.
                </p>
              </div>

              <div className="overflow-hidden rounded-lg border border-accent-amber-border bg-surface-input">
                <button
                  type="button"
                  aria-expanded={isGuideOpen}
                  aria-controls="gemini-api-eli5-guide"
                  onClick={() => setIsGuideOpen((prev) => !prev)}
                  className="studio-btn flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-surface-raised"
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
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-amber-soft font-mono text-[11px] font-semibold text-accent-amber">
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
                            className="studio-btn inline-flex items-center gap-1.5 rounded-md border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:opacity-50"
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {isOpeningUrl ? "Tarayıcı açılıyor…" : "aistudio.google.com/apikey Sayfasını Aç"}
                            </span>
                          </button>
                        </div>
                      </li>

                      <li className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-amber-soft font-mono text-[11px] font-semibold text-accent-amber">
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
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-amber-soft font-mono text-[11px] font-semibold text-accent-amber">
                          3
                        </span>
                        <p>
                          <strong className="font-semibold text-ink-primary">
                            Çıkan{" "}
                            <code translate="no" className="rounded bg-surface-raised px-1 py-0.5 font-mono text-[11px] text-ink-primary">
                              AIza…
                            </code>{" "}
                            kodunu kopyala ve yapıştır:
                          </strong>{" "}
                          Kodu yukarıdaki <em>Google AI Studio API Anahtarı</em> kutusuna yapıştırıp aşağıdan{" "}
                          <strong className="text-ink-primary">Ayarları Kaydet</strong>&apos;e bas.
                        </p>
                      </li>
                    </ol>

                    <div className="flex items-start gap-2 rounded-md border border-studio-emerald-border bg-studio-emerald-soft px-3 py-2 text-[11px] text-ink-primary">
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
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, defaultGeminiModel: event.target.value }))
                    }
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
                        void handlePreviewVoice("gemini", "gemini-lite", draft.defaultGeminiVoice, "en-tr")
                      }
                      aria-label={
                        playingPreviewSlot === "gemini"
                          ? "Gemini ses önizlemesini durdur"
                          : "Gemini sesini örnek dinle"
                      }
                      title="Örnek Dinle"
                      className={`studio-btn inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium ${
                        playingPreviewSlot === "gemini"
                          ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                          : "border-line-default bg-surface-raised text-ink-primary hover:border-line-strong"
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

              {previewError?.slot === "gemini" && (
                <p
                  role="alert"
                  className="rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                >
                  {previewError.message}
                </p>
              )}
            </section>

            <section className="space-y-3.5 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                Edge Seslendirme (Hesap Gerektirmeyen Yedek Sesler)
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="edge-voice-en" className="block text-sm font-medium text-ink-secondary">
                    İngilizce Ses (EN → TR)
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
                      {EDGE_EN_VOICES.map((voice) => (
                        <option key={voice.id} value={voice.id}>
                          {voice.label}
                        </option>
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
                      className={`studio-btn inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium ${
                        playingPreviewSlot === "edge-en"
                          ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                          : "border-line-default bg-surface-raised text-ink-primary hover:border-line-strong"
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
                      {EDGE_TR_VOICES.map((voice) => (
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
                      className={`studio-btn inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium ${
                        playingPreviewSlot === "edge-tr"
                          ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                          : "border-line-default bg-surface-raised text-ink-primary hover:border-line-strong"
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
                  className="rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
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
                <div className="space-y-2 rounded-lg border border-line-subtle bg-surface-input p-3.5">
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

                <div className="space-y-2 rounded-lg border border-line-subtle bg-surface-input p-3.5">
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
                  className="min-w-0 flex-1 truncate rounded-lg border border-line-subtle bg-surface-input px-3 py-2 font-mono text-xs text-ink-secondary"
                  title={draft.outputDir ?? "Varsayılan uygulama kayıt klasörü"}
                >
                  {draft.outputDir ?? "Varsayılan uygulama kayıt klasörü"}
                </div>
                <button
                  type="button"
                  onClick={handlePickOutputDir}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-default bg-surface-raised px-3 py-2 text-xs font-medium text-ink-primary hover:border-line-strong"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  Klasör Seç
                </button>
                {draft.outputDir && (
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, outputDir: null }))}
                    className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-subtle px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Varsayılan
                  </button>
                )}
              </div>
            </section>

            <section className="space-y-3 border-t border-line-subtle pt-4">
              <h3 className="text-xs font-semibold tracking-wide text-ink-secondary">
                Yerel Ses Önbelleği
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                  <p className="text-xs text-ink-muted tabular-nums">
                    {cacheStats
                      ? `${cacheStats.entryCount} ses dosyası · ${formatBytes(cacheStats.totalBytes)}`
                      : cacheStatsLoaded
                        ? "Önbellek bilgisi alınamadı (masaüstü uygulaması dışında)"
                        : "Önbellek bilgisi yükleniyor…"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleClearCache()}
                  disabled={isClearingCache || !cacheStats || cacheStats.entryCount === 0}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-studio-crimson-border bg-studio-crimson-fill px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-45"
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
                  className="rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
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
                  Kabin v{updateResult?.currentVersion ?? "0.1.0"}
                </p>
                <button
                  type="button"
                  onClick={() => void handleCheckUpdates()}
                  disabled={isCheckingUpdates}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-default bg-surface-raised px-3 py-1.5 text-xs font-medium text-ink-primary hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-55"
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
                  className="space-y-2.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3.5 py-3 text-xs text-ink-primary"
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
                        className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover"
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
                  className="rounded-lg border border-line-subtle bg-surface-input px-3 py-2 text-xs text-ink-secondary"
                >
                  {updateResult.message}
                </p>
              )}

              {updateError && (
                <p
                  role="alert"
                  className="rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
                >
                  {updateError}
                </p>
              )}
            </section>
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-line-subtle px-5 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="studio-btn inline-flex items-center gap-2 rounded-lg border border-line-default px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
            >
              İptal
              <kbd className="studio-kbd">Esc</kbd>
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="studio-btn inline-flex items-center gap-2 rounded-lg bg-accent-amber px-4 py-2 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isSaving ? "Kaydediliyor…" : "Ayarları Kaydet"}</span>
              <kbd className="studio-kbd-on-accent">{saveShortcut}</kbd>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
