import { type RefObject, useLayoutEffect, useRef, useState } from "react";

export interface SlidingThumbProps {
  containerRef: RefObject<HTMLElement | null>;
  activeKey: string;
  className?: string;
}

interface ThumbRect {
  x: number;
  y: number;
  width: number;
  height: number;
  ready: boolean;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

export function SlidingThumb({ containerRef, activeKey, className }: SlidingThumbProps) {
  const [rect, setRect] = useState<ThumbRect>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    ready: false,
  });
  const [instant, setInstant] = useState(true);
  const hasPositionedRef = useRef(false);
  const thumbRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    let rafId = 0;

    const measure = () => {
      const target = container.querySelector<HTMLElement>(
        `[data-segment-key="${escapeAttrValue(activeKey)}"]`,
      );
      if (!target || target.offsetWidth === 0 || target.offsetHeight === 0) {
        setRect((prev) => (prev.ready ? { ...prev, ready: false } : prev));
        return;
      }

      const nextX = target.offsetLeft;
      const nextY = target.offsetTop;
      const nextW = target.offsetWidth;
      const nextH = target.offsetHeight;

      setRect((prev) => {
        if (
          prev.ready &&
          prev.x === nextX &&
          prev.y === nextY &&
          prev.width === nextW &&
          prev.height === nextH
        ) {
          return prev;
        }
        return { x: nextX, y: nextY, width: nextW, height: nextH, ready: true };
      });

      if (!hasPositionedRef.current && rafId === 0) {
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            hasPositionedRef.current = true;
            setInstant(false);
          });
        } else {
          hasPositionedRef.current = true;
          setInstant(false);
        }
      }
    };

    measure();

    let resizeObserver: ResizeObserver | null = null;
    const observedElements = new Set<Element>();

    const syncResizeTargets = () => {
      if (!resizeObserver) {
        return;
      }
      const nextTargets = new Set<Element>([container]);
      const segments = container.querySelectorAll<HTMLElement>("[data-segment-key]");
      for (const seg of segments) {
        nextTargets.add(seg);
      }
      for (const prevEl of observedElements) {
        if (!nextTargets.has(prevEl)) {
          resizeObserver.unobserve(prevEl);
          observedElements.delete(prevEl);
        }
      }
      for (const nextEl of nextTargets) {
        if (!observedElements.has(nextEl)) {
          resizeObserver.observe(nextEl);
          observedElements.add(nextEl);
        }
      }
    };

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        measure();
      });
      syncResizeTargets();
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver((records) => {
        const thumbEl = thumbRef.current;
        const hasRelevantChange = records.some(
          (record) => !thumbEl || (record.target !== thumbEl && !thumbEl.contains(record.target)),
        );
        if (!hasRelevantChange) {
          return;
        }
        syncResizeTargets();
        measure();
      });
      mutationObserver.observe(container, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }

    return () => {
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      if (mutationObserver) {
        mutationObserver.disconnect();
      }
      if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
    };
  }, [containerRef, activeKey]);

  const thumbClassName = className
    ? `studio-seg-thumb z-0 ${className}`
    : "studio-seg-thumb z-0 border border-line-subtle bg-surface-raised shadow-[var(--shadow-thumb)]";

  return (
    <span
      ref={thumbRef}
      aria-hidden="true"
      className={thumbClassName}
      data-ready={rect.ready ? "true" : "false"}
      data-instant={instant ? "true" : "false"}
      style={{
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
      }}
    />
  );
}
