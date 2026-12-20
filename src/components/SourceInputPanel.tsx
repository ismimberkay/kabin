import { useState } from "react";
import { Clock, FileText, Trash2, Upload } from "lucide-react";
import { pickSourceFile, readSourceFile } from "../lib/tauriApi";
import { SPEED_PRESETS } from "../types/app";
import type { SpeedLevel } from "../types/app";

export interface SourceInputPanelProps {
  title: string;
  text: string;
  speed: SpeedLevel;
  onTitleChange: (title: string) => void;
  onTextChange: (text: string) => void;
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

export function SourceInputPanel({
  title,
  text,
  speed,
  onTitleChange,
  onTextChange,
  disabled = false,
}: SourceInputPanelProps) {
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const preset = SPEED_PRESETS.find((item) => item.id === speed) ?? SPEED_PRESETS[1];
  const wordCount = countWords(text);
  const paragraphCount = countParagraphs(text);

  const handleLoadFile = async () => {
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
  };

  return (
    <section className="studio-card flex flex-col p-5" aria-labelledby="source-panel-heading">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
            <FileText className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 id="source-panel-heading" className="text-sm font-semibold text-ink-primary">
              Konuşma Metni
            </h2>
            <p className="text-xs text-ink-muted">
              .txt veya .docx belgesi yükle ya da metni doğrudan yapıştır
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {text.trim().length > 0 && (
            <button
              type="button"
              onClick={() => {
                onTextChange("");
                onTitleChange("");
                setFileError(null);
              }}
              disabled={disabled}
              className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-subtle px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Temizle
            </button>
          )}
          <button
            type="button"
            onClick={handleLoadFile}
            disabled={disabled || isLoadingFile}
            className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-default bg-surface-raised px-3.5 py-1.5 text-xs font-medium text-ink-primary hover:border-line-strong disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            {isLoadingFile ? "Yükleniyor..." : "Dosya Yükle (.txt / .docx)"}
          </button>
        </div>
      </div>

      {fileError && (
        <div
          role="alert"
          className="mb-3 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3.5 py-2 text-xs text-ink-primary"
        >
          {fileError}
        </div>
      )}

      <div className="mb-3">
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
          className="studio-input w-full px-3.5 py-2 text-sm text-ink-primary placeholder:text-ink-muted disabled:opacity-60"
        />
      </div>

      <div className="flex flex-1 flex-col">
        <label htmlFor="source-text-input" className="sr-only">
          Seslendirilecek konuşma metni
        </label>
        <textarea
          id="source-text-input"
          value={text}
          onChange={(event) => onTextChange(event.target.value)}
          disabled={disabled}
          rows={11}
          placeholder="Konuşma metnini buraya yapıştır... Paragrafları boş satırla ayırman pratik sırasında aktif paragraf takibini kolaylaştırır."
          className="studio-input studio-scrollbar min-h-[260px] w-full flex-1 resize-y px-4 py-3.5 font-serif text-[16px] leading-[1.7] text-ink-primary placeholder:font-sans placeholder:text-sm placeholder:text-ink-muted disabled:opacity-60"
        />
      </div>

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle pt-3 text-xs text-ink-muted">
        <div className="flex items-center gap-3 font-mono tabular-nums">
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
            Tahmini süre {formatEstimatedTime(wordCount, preset.targetWpm)} ({preset.wpmLabel})
          </span>
        </div>
      </div>
    </section>
  );
}
