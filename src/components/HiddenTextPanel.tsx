import { useEffect, useMemo, useRef } from "react";
import { Eye, EyeOff } from "lucide-react";
import { buildTextTimeline, resolveTextSyncPosition } from "../audio/textProgress";
import type { TextChunkMeta } from "../types/app";

export interface HiddenTextPanelProps {
  paragraphs: string[];
  activeParagraphIndex: number;
  isVisible: boolean;
  isPlaying: boolean;
  onToggle: () => void;
  currentSec?: number;
  durationSec?: number;
  chunks?: TextChunkMeta[];
}

export function HiddenTextPanel({
  paragraphs,
  activeParagraphIndex,
  isVisible,
  isPlaying,
  onToggle,
  currentSec,
  durationSec,
  chunks,
}: HiddenTextPanelProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const paragraphRefs = useRef<Array<HTMLParagraphElement | null>>([]);
  const activeSentenceRef = useRef<HTMLSpanElement | null>(null);
  const wasVisibleRef = useRef<boolean>(false);

  const hasTimeContext =
    typeof currentSec === "number" &&
    Number.isFinite(currentSec) &&
    typeof durationSec === "number" &&
    Number.isFinite(durationSec) &&
    durationSec > 0;

  const timeline = useMemo(
    () => buildTextTimeline(paragraphs, chunks, durationSec),
    [paragraphs, chunks, durationSec]
  );

  const syncPosition = useMemo(() => {
    if (!hasTimeContext) {
      return null;
    }
    return resolveTextSyncPosition(timeline, currentSec, durationSec);
  }, [hasTimeContext, timeline, currentSec, durationSec]);

  const resolvedParagraphIndex = Math.max(
    0,
    Math.min(
      Math.max(0, paragraphs.length - 1),
      syncPosition ? syncPosition.paragraphIndex : activeParagraphIndex
    )
  );
  const resolvedSentenceIndex = syncPosition ? syncPosition.sentenceIndex : -1;

  paragraphRefs.current.length = paragraphs.length;

  useEffect(() => {
    if (!isVisible) {
      wasVisibleRef.current = false;
      return;
    }

    const justOpened = !wasVisibleRef.current;
    wasVisibleRef.current = true;

    const scrollToActive = (instant: boolean): void => {
      const container = scrollContainerRef.current;
      const target = activeSentenceRef.current ?? paragraphRefs.current[resolvedParagraphIndex];
      if (!container || !target) {
        return;
      }

      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const offsetWithinViewport = targetRect.top - containerRect.top;
      const visibleHeight = container.clientHeight;

      if (!instant && visibleHeight > 0) {
        const topBand = visibleHeight * 0.22;
        const bottomBand = visibleHeight * 0.68;
        const targetMid = offsetWithinViewport + targetRect.height / 2;
        if (targetMid >= topBand && targetMid <= bottomBand) {
          return;
        }
      }

      const relativeTop = offsetWithinViewport + container.scrollTop;
      const desiredTop = relativeTop - visibleHeight / 2 + targetRect.height / 2;
      const maxScroll = Math.max(0, container.scrollHeight - visibleHeight);
      const clampedTop = Math.max(0, Math.min(maxScroll, desiredTop));

      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      container.scrollTo({
        top: clampedTop,
        behavior: instant || reducedMotion ? "auto" : "smooth",
      });
    };

    scrollToActive(justOpened);

    if (justOpened && typeof window !== "undefined") {
      const rafId = window.requestAnimationFrame(() => {
        scrollToActive(true);
      });
      return () => window.cancelAnimationFrame(rafId);
    }

    return undefined;
  }, [isVisible, resolvedParagraphIndex, resolvedSentenceIndex]);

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
              Paragraf {Math.min(resolvedParagraphIndex + 1, paragraphs.length)} / {paragraphs.length}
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
        <div
          ref={scrollContainerRef}
          className="studio-scrollbar max-h-[340px] overflow-y-auto px-6 py-5"
        >
          <div className="mx-auto max-w-[65ch] space-y-3">
            {paragraphs.length === 0 ? (
              <p className="text-sm text-ink-muted">Görüntülenecek metin bulunamadı.</p>
            ) : (
              paragraphs.map((paragraph, index) => {
                const isActive = index === resolvedParagraphIndex;
                const pSentences = timeline.paragraphs[index]?.sentences ?? [paragraph];
                const highlightSentences =
                  isActive && resolvedSentenceIndex >= 0 && pSentences.length > 1;

                return (
                  <p
                    key={`${index}-${paragraph.slice(0, 16)}`}
                    ref={(node) => {
                      paragraphRefs.current[index] = node;
                    }}
                    className={`rounded-lg border-l-2 px-4 py-3 font-serif text-[18px] leading-[1.75] ${
                      isActive
                        ? "border-accent-amber bg-accent-amber-soft text-ink-primary"
                        : isPlaying && index < resolvedParagraphIndex
                          ? "border-transparent text-ink-muted"
                          : "border-transparent text-ink-secondary"
                    }`}
                  >
                    {highlightSentences
                      ? pSentences.map((sentence, sIdx) => {
                          const isCurrentSentence = sIdx === resolvedSentenceIndex;
                          const isPastSentence = isPlaying && sIdx < resolvedSentenceIndex;
                          return (
                            <span
                              key={sIdx}
                              ref={isCurrentSentence ? activeSentenceRef : undefined}
                              className={
                                isCurrentSentence
                                  ? "rounded bg-accent-amber-soft px-0.5 text-ink-primary underline decoration-accent-amber-border decoration-2 underline-offset-4"
                                  : isPastSentence
                                    ? "text-ink-muted"
                                    : "text-ink-secondary"
                              }
                            >
                              {sentence}
                            </span>
                          );
                        })
                      : paragraph}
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
