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
      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({
        behavior: reducedMotion ? "auto" : "smooth",
        block: "center",
      });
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
          <kbd className="studio-kbd">T</kbd>
        </button>
      </div>

      {!isVisible ? (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-10 text-center">
          <span className="flex h-10 w-10 items-center justify-center rounded-full border border-line-subtle bg-surface-input text-ink-muted">
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="max-w-sm space-y-1">
            <p className="text-sm font-medium text-ink-primary">
              Metin gerçek kabin simülasyonu için gizli
            </p>
            <p className="text-xs leading-relaxed text-ink-muted">
              Takıldığın anda <kbd className="studio-kbd mx-0.5">T</kbd> tuşuna basarak veya yukarıdaki düğmeyle aktif paragrafa anında göz atabilirsin.
            </p>
          </div>
        </div>
      ) : (
        <div className="studio-scrollbar max-h-[340px] overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-[65ch] space-y-3">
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
        </div>
      )}
    </section>
  );
}
