import { useEffect, useRef } from "react";
import { Eye, EyeOff } from "lucide-react";

export interface HiddenTextPanelProps {
  paragraphs: string[];
  activeParagraphIndex: number;
  isVisible: boolean;
  isPlaying: boolean;
  onToggle: () => void;
}

export function HiddenTextPanel({
  paragraphs,
  activeParagraphIndex,
  isVisible,
  isPlaying,
  onToggle,
}: HiddenTextPanelProps) {
  const paragraphRefs = useRef<Array<HTMLParagraphElement | null>>([]);

  useEffect(() => {
    if (!isVisible) {
      return;
    }
    const target = paragraphRefs.current[activeParagraphIndex];
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [isVisible, activeParagraphIndex]);

  return (
    <section
      className="studio-card flex flex-col overflow-hidden"
      aria-labelledby="booth-text-heading"
    >
      <div className="flex items-center justify-between border-b border-line-subtle px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <h3 id="booth-text-heading" className="text-sm font-semibold text-ink-primary">
            Kaynak Metin
          </h3>
          {isVisible && paragraphs.length > 0 && (
            <span className="rounded-md bg-surface-raised px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-secondary">
              Paragraf {Math.min(activeParagraphIndex + 1, paragraphs.length)} / {paragraphs.length}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onToggle}
          className="studio-btn inline-flex items-center gap-2 rounded-lg border border-line-default bg-surface-raised px-3 py-1.5 text-xs font-medium text-ink-primary hover:border-line-strong"
        >
          {isVisible ? (
            <>
              <EyeOff className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
              Metni Gizle
            </>
          ) : (
            <>
              <Eye className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
              Metni Göster
            </>
          )}
          <kbd className="rounded bg-surface-input px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
            T
          </kbd>
        </button>
      </div>

      {!isVisible ? (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-full border border-line-subtle bg-surface-input text-ink-muted">
            <EyeOff className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="max-w-sm space-y-1">
            <p className="text-sm font-medium text-ink-primary">
              Metin gerçek kabin simülasyonu için gizli
            </p>
            <p className="text-xs leading-relaxed text-ink-muted">
              Takıldığın anda <kbd className="rounded bg-surface-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-secondary">T</kbd> tuşuna basarak veya yukarıdaki düğmeyle aktif paragrafa anında göz atabilirsin.
            </p>
          </div>
        </div>
      ) : (
        <div className="studio-scrollbar max-h-[340px] space-y-3 overflow-y-auto px-6 py-5">
          {paragraphs.length === 0 ? (
            <p className="text-sm text-ink-muted">Görüntülenecek metin bulunamadı.</p>
          ) : (
            paragraphs.map((paragraph, index) => {
              const isActive = index === activeParagraphIndex;
              return (
                <p
                  key={`${index}-${paragraph.slice(0, 16)}`}
                  ref={(node) => {
                    paragraphRefs.current[index] = node;
                  }}
                  className={`rounded-lg border-l-2 px-4 py-3 font-serif text-[18px] leading-[1.75] ${
                    isActive
                      ? "border-accent-amber bg-accent-amber-soft text-ink-primary"
                      : isPlaying && index < activeParagraphIndex
                        ? "border-transparent text-ink-muted"
                        : "border-transparent text-ink-secondary"
                  }`}
                >
                  {paragraph}
                </p>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
