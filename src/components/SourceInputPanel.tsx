import { useCallback, useEffect, useState } from "react";
import type { MutableRefObject } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpenText,
  CheckCircle2,
  Clock,
  Database,
  FileText,
  Loader2,
  Play,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  Wand2,
  Zap,
} from "lucide-react";
import { pickSourceFile, readSourceFile } from "../lib/tauriApi";
import { SPEED_PRESETS } from "../types/app";
import type { SpeedLevel } from "../types/app";

export interface PreparedSummary {
  fromCache: boolean;
  engineUsed: string;
  durationSec: number;
  fallbackNotice: string | null;
}

export interface PolishFeedback {
  mode: "gemini" | "local";
  notice: string | null;
}

export interface SourceInputPanelProps {
  title: string;
  text: string;
  speed: SpeedLevel;
  hasGeminiApiKey: boolean;
  onTitleChange: (title: string) => void;
  onTextChange: (text: string) => void;
  onLoadSampleSpeech: () => void;
  onPolishSpeech: () => void;
  isPolishing: boolean;
  canUndoPolish: boolean;
  onUndoPolish: () => void;
  polishFeedback: PolishFeedback | null;
  polishError: string | null;
  onPrepareSpeech: () => void;
  onStartPractice: () => void;
  onOpenApiTutorial: () => void;
  isPreparingTts: boolean;
  prepareError: string | null;
  preparedSummary: PreparedSummary | null;
  filePickerTriggerRef?: MutableRefObject<(() => void) | null>;
  disabled?: boolean;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

function countParagraphs(text: string): number {
  return text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean).length;
}

function formatEstimatedTime(words: number, targetWpm: number): string {
  if (words === 0) {
    return "0 sn";
  }
  const totalSeconds = Math.max(1, Math.round((words / targetWpm) * 60));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins === 0) {
    return `~${secs} sn`;
  }
  return `~${mins} dk ${secs} sn`;
}

function formatDurationClock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function SourceInputPanel({
  title,
  text,
  speed,
  hasGeminiApiKey,
  onTitleChange,
  onTextChange,
  onLoadSampleSpeech,
  onPolishSpeech,
  isPolishing,
  canUndoPolish,
  onUndoPolish,
  polishFeedback,
  polishError,
  onPrepareSpeech,
  onStartPractice,
  onOpenApiTutorial,
  isPreparingTts,
  prepareError,
  preparedSummary,
  filePickerTriggerRef,
  disabled = false,
}: SourceInputPanelProps) {
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const openShortcut = isApple ? "⌘O" : "Ctrl+O";
  const prepareShortcut = isApple ? "⌘↵" : "Ctrl+↵";
  const startShortcut = isApple ? "⌘⇧↵" : "Ctrl+Shift+↵";

  const preset = SPEED_PRESETS.find((item) => item.id === speed) ?? SPEED_PRESETS[1];
  const wordCount = countWords(text);
  const paragraphCount = countParagraphs(text);
  const canPrepare = text.trim().length > 0 && !isPreparingTts && !isPolishing && !disabled;
  const canPolish = text.trim().length > 0 && !isPolishing && !isPreparingTts && !disabled;

  const handleLoadFile = useCallback(async () => {
    if (disabled || isLoadingFile) {
      return;
    }
    setFileError(null);
    setIsLoadingFile(true);
    try {
      const path = await pickSourceFile();
      if (!path) {
        return;
      }
      const doc = await readSourceFile(path);
      onTextChange(doc.text);
      if (doc.title.trim()) {
        onTitleChange(doc.title.trim());
      }
    } catch (err) {
      setFileError(err instanceof Error ? err.message : "Dosya okunamadı.");
    } finally {
      setIsLoadingFile(false);
    }
  }, [disabled, isLoadingFile, onTextChange, onTitleChange]);

  useEffect(() => {
    if (!filePickerTriggerRef) {
      return;
    }
    filePickerTriggerRef.current = () => {
      void handleLoadFile();
    };
    return () => {
      filePickerTriggerRef.current = null;
    };
  }, [filePickerTriggerRef, handleLoadFile]);

  return (
    <section className="studio-card flex flex-col overflow-hidden" aria-labelledby="source-panel-heading">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
            <FileText className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 id="source-panel-heading" className="text-sm font-semibold text-ink-primary">
              Konuşma Metni
            </h2>
            <p className="text-xs text-ink-muted">
              .txt, .docx veya .pdf yükle ya da metni yapıştır
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setFileError(null);
              onLoadSampleSpeech();
            }}
            disabled={disabled || isPolishing}
            className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-subtle bg-surface-input px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:opacity-50"
          >
            <BookOpenText className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            <span>Örnek Konuşma (~1 dk)</span>
          </button>

          <button
            type="button"
            onClick={onPolishSpeech}
            disabled={!canPolish}
            className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1.5 text-xs font-medium text-accent-amber hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isPolishing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{isPolishing ? "Düzenleniyor…" : "Konuşmayı Düzenle"}</span>
          </button>

          {canUndoPolish && (
            <button
              type="button"
              onClick={onUndoPolish}
              disabled={disabled || isPolishing}
              className="studio-btn inline-flex items-center gap-1 rounded-lg border border-line-default bg-surface-raised px-2.5 py-1.5 text-xs font-medium text-ink-primary hover:border-line-strong disabled:opacity-50"
            >
              <Undo2 className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
              <span>Geri Al</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleLoadFile()}
            disabled={disabled || isLoadingFile || isPolishing}
            className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-default bg-surface-raised px-2.5 py-1.5 text-xs font-medium text-ink-primary hover:border-line-strong disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            <span>{isLoadingFile ? "Yükleniyor…" : "Dosya Yükle"}</span>
            <kbd className="studio-kbd">{openShortcut}</kbd>
          </button>

          {text.trim().length > 0 && (
            <button
              type="button"
              onClick={() => {
                onTextChange("");
                onTitleChange("");
                setFileError(null);
              }}
              disabled={disabled || isPolishing}
              aria-label="Metni temizle"
              className="studio-btn inline-flex items-center gap-1 rounded-lg border border-line-subtle px-2 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Temizle</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2.5 p-4">
        {fileError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
            <span>{fileError}</span>
          </div>
        )}

        {polishError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
            <span>{polishError}</span>
          </div>
        )}

        {polishFeedback?.mode === "gemini" && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-studio-emerald-border bg-studio-emerald-soft px-3 py-2 text-xs text-ink-primary"
          >
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
              <span>Konuşmacı profiline göre düzenlendi — beğenmezsen tek tıkla geri alabilirsin.</span>
            </span>
            {canUndoPolish && (
              <button
                type="button"
                onClick={onUndoPolish}
                className="studio-btn inline-flex items-center gap-1 rounded border border-studio-emerald-border bg-surface-card px-2 py-0.5 text-[11px] font-semibold text-studio-emerald hover:bg-surface-raised"
              >
                <Undo2 className="h-3 w-3" aria-hidden="true" />
                Geri Al
              </button>
            )}
          </div>
        )}

        {polishFeedback?.mode === "local" && (
          <div
            role="status"
            className="space-y-1.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
              <span className="leading-relaxed">
                {polishFeedback.notice ||
                  "Anahtarsız temizlik yalnızca temel paragraf ve biçim düzenlemesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarınızı girin."}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pl-5">
              <button
                type="button"
                onClick={onOpenApiTutorial}
                className="studio-btn inline-flex items-center gap-1 text-[11px] font-semibold text-accent-amber underline-offset-2 hover:underline"
              >
                <span>1 dk&apos;da Gemini Anahtarı Ekle</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
              {canUndoPolish && (
                <button
                  type="button"
                  onClick={onUndoPolish}
                  className="studio-btn inline-flex items-center gap-1 rounded border border-accent-amber-border bg-surface-card px-2 py-0.5 text-[11px] font-semibold text-ink-primary hover:bg-surface-raised"
                >
                  <Undo2 className="h-3 w-3 text-accent-amber" aria-hidden="true" />
                  Geri Al
                </button>
              )}
            </div>
          </div>
        )}

        <div>
          <label htmlFor="source-title-input" className="sr-only">
            Konuşma başlığı
          </label>
          <input
            id="source-title-input"
            type="text"
            value={title}
            onChange={(event) => onTitleChange(event.target.value)}
            disabled={disabled}
            placeholder="Başlık (isteğe bağlı — boş bırakılırsa tarih ve ilk kelimelerden oluşturulur)"
            className="studio-input w-full px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted disabled:opacity-60"
          />
        </div>

        <div>
          <label htmlFor="source-text-input" className="sr-only">
            Seslendirilecek konuşma metni
          </label>
          <textarea
            id="source-text-input"
            value={text}
            onChange={(event) => onTextChange(event.target.value)}
            disabled={disabled}
            rows={10}
            placeholder="Konuşma metnini buraya yapıştır… Paragrafları boş satırla ayırman pratik sırasında aktif paragraf takibini kolaylaştırır."
            className="studio-input studio-scrollbar h-[228px] min-h-[196px] w-full resize-y px-3.5 py-3 font-serif text-[16px] leading-[1.7] text-ink-primary placeholder:font-sans placeholder:text-sm placeholder:text-ink-muted disabled:opacity-60 xl:h-[304px]"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <div className="flex items-center gap-2.5 font-mono tabular-nums">
            <span>
              <strong className="font-semibold text-ink-secondary">{wordCount}</strong> kelime
            </span>
            <span>·</span>
            <span>
              <strong className="font-semibold text-ink-secondary">{paragraphCount}</strong> paragraf
            </span>
          </div>

          <div className="flex items-center gap-1.5 font-mono tabular-nums text-ink-secondary">
            <Clock className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            <span>
              Tahmini {formatEstimatedTime(wordCount, preset.targetWpm)} ({preset.wpmLabel})
            </span>
          </div>
        </div>
      </div>

      <div
        className="space-y-2.5 border-t border-line-subtle bg-surface-input px-4 py-3"
        aria-label="Sesi hazırlama ve pratiği başlatma"
      >
        {prepareError && (
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2.5 text-xs text-ink-primary"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
              <span>{prepareError}</span>
            </div>
            {!hasGeminiApiKey && (
              <button
                type="button"
                onClick={onOpenApiTutorial}
                className="studio-btn inline-flex items-center gap-1 text-[11px] font-medium text-accent-amber underline-offset-2 hover:underline"
              >
                <span>
                  Ses kalitesinde sorun mu yaşıyorsun veya daha doğal konuşmacı tonları mı istiyorsun? 1 dakikanı ayırıp ücretsiz Gemini anahtarı ekleyebilirsin
                </span>
                <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {preparedSummary?.fallbackNotice && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
            <span>{preparedSummary.fallbackNotice}</span>
          </div>
        )}

        {preparedSummary && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-medium ${
                preparedSummary.fromCache
                  ? "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald"
                  : "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
              }`}
            >
              {preparedSummary.fromCache ? (
                <Database className="h-3 w-3" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              )}
              {preparedSummary.fromCache ? "Önbellekten yüklendi" : "Ses hazır"}
            </span>

            <span
              translate="no"
              className="inline-flex items-center gap-1 rounded-md border border-line-subtle bg-surface-card px-2 py-0.5 font-mono text-[11px] text-ink-secondary"
            >
              <Volume2 className="h-3 w-3 text-ink-muted" aria-hidden="true" />
              {preparedSummary.engineUsed}
            </span>

            <span className="rounded-md border border-line-subtle bg-surface-card px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-secondary">
              {formatDurationClock(preparedSummary.durationSec)}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onPrepareSpeech}
            disabled={!canPrepare}
            className={`studio-btn inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45 ${
              preparedSummary
                ? "border border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-surface-raised"
                : "bg-accent-amber text-ink-on-accent hover:bg-accent-amber-hover"
            }`}
          >
            {isPreparingTts ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {isPreparingTts
                ? "Ses Hazırlanıyor…"
                : preparedSummary
                  ? "Yeniden Hazırla"
                  : "Sesi Hazırla"}
            </span>
            <kbd className={preparedSummary ? "studio-kbd" : "studio-kbd-on-accent"}>
              {prepareShortcut}
            </kbd>
          </button>

          <button
            type="button"
            onClick={onStartPractice}
            disabled={!preparedSummary || isPreparingTts}
            className={`studio-btn inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
              preparedSummary
                ? "bg-accent-amber text-ink-on-accent hover:bg-accent-amber-hover"
                : "border border-line-default bg-surface-raised text-ink-secondary"
            }`}
          >
            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            <span>Pratiğe Başla</span>
            <kbd className={preparedSummary ? "studio-kbd-on-accent" : "studio-kbd"}>
              {startShortcut}
            </kbd>
          </button>
        </div>

        {!preparedSummary && (
          <p className="flex items-start gap-1.5 text-[11px] leading-snug text-ink-muted">
            <Zap className="mt-0.5 h-3 w-3 shrink-0 text-accent-amber" aria-hidden="true" />
            <span>
              Önceden bastığınızda konuşma sesi hazır bekler, pratiğe başlarken beklemezsiniz.
            </span>
          </p>
        )}
      </div>
    </section>
  );
}
