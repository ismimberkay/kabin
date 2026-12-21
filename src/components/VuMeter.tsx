import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../i18n";

export interface VuMeterLevels {
  rms: number;
  peak: number;
  clipped: boolean;
}

export interface VuMeterProps {
  rms?: number;
  peak?: number;
  clipping?: boolean;
  subscribeLevels?: (cb: (levels: VuMeterLevels) => void) => () => void;
  label?: string;
  isActive?: boolean;
  compact?: boolean;
}

const SEGMENT_COUNT = 28;
const ATTACK_TAU_SEC = 0.022;
const RELEASE_TAU_SEC = 0.165;
const PEAK_HOLD_SEC = 0.55;
const PEAK_FALL_RATE = 0.48;
const CLIP_HOLD_SEC = 1.4;
const DB_TEXT_UPDATE_MS = 80;

function linearToDb(value: number): number {
  if (!Number.isFinite(value) || value <= 0.00001) {
    return -60;
  }
  return Math.max(-60, Math.min(0, 20 * Math.log10(value)));
}

function dbToNormalized(db: number): number {
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

function normalizedToDb(norm: number): number {
  return Math.max(-60, Math.min(0, norm * 60 - 60));
}

function segmentColorVar(index: number): string {
  const ratio = (index + 1) / SEGMENT_COUNT;
  if (ratio > 0.88) {
    return "var(--color-studio-crimson)";
  }
  if (ratio > 0.68) {
    return "var(--color-meter-warn)";
  }
  return "var(--color-studio-emerald)";
}

export function VuMeter({
  rms = 0,
  peak = 0,
  clipping = false,
  subscribeLevels,
  label,
  isActive = true,
  compact = false,
}: VuMeterProps) {
  const { messages } = useI18n();
  const resolvedLabel = label ?? messages.vuMeter.defaultLabel;
  const clipTooltipId = useId();
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [isClipTooltipOpen, setIsClipTooltipOpen] = useState(false);
  const wakeAnimationRef = useRef<(() => void) | null>(null);

  const targetRef = useRef({
    rmsNorm: 0,
    peakNorm: 0,
    clipping: false,
    isActive,
  });

  const smoothRef = useRef({
    rmsNorm: 0,
    peakNorm: 0,
    peakHoldRemaining: 0,
    clipHoldRemaining: 0,
    lastFrameMs: 0,
    lastTextMs: 0,
  });

  const segmentRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const peakNeedleTrackRef = useRef<HTMLSpanElement | null>(null);
  const peakNeedleBarRef = useRef<HTMLSpanElement | null>(null);
  const dbTextRef = useRef<HTMLSpanElement | null>(null);
  const clipBadgeRef = useRef<HTMLSpanElement | null>(null);
  const meterRegionRef = useRef<HTMLDivElement | null>(null);

  const targetRmsDb = linearToDb(rms);
  const targetPeakDb = linearToDb(peak);
  const targetRmsNorm = isActive ? dbToNormalized(targetRmsDb) : 0;
  const targetPeakNorm = isActive ? dbToNormalized(targetPeakDb) : 0;

  targetRef.current.isActive = isActive;
  if (!subscribeLevels) {
    targetRef.current.rmsNorm = targetRmsNorm;
    targetRef.current.peakNorm = targetPeakNorm;
    targetRef.current.clipping = Boolean(clipping && isActive);
  } else if (!isActive) {
    targetRef.current.rmsNorm = 0;
    targetRef.current.peakNorm = 0;
    targetRef.current.clipping = false;
  }

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefersReducedMotion(query.matches);
    const onChange = (event: MediaQueryListEvent): void => {
      setPrefersReducedMotion(event.matches);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const paintMeter = useCallback(
    (
      displayRmsNorm: number,
      displayPeakNorm: number,
      isClipLatched: boolean,
      active: boolean,
      updateReadout: boolean,
    ): void => {
      const exactSegments = displayRmsNorm * SEGMENT_COUNT;
      const peakSegmentIndex =
        active && displayPeakNorm > 0.015
          ? Math.min(SEGMENT_COUNT - 1, Math.floor(displayPeakNorm * SEGMENT_COUNT))
          : -1;

      for (let idx = 0; idx < SEGMENT_COUNT; idx++) {
        const el = segmentRefs.current[idx];
        if (!el) {
          continue;
        }
        const fill = Math.max(0, Math.min(1, exactSegments - idx));
        const isPeakCap = idx === peakSegmentIndex && fill < 0.75;
        if (fill > 0.01) {
          el.style.backgroundColor = segmentColorVar(idx);
          el.style.opacity = String(0.32 + fill * 0.68);
        } else if (isPeakCap) {
          el.style.backgroundColor = segmentColorVar(idx);
          el.style.opacity = "0.95";
        } else {
          el.style.backgroundColor = "var(--color-meter-track)";
          el.style.opacity = "0.72";
        }
      }

      if (peakNeedleTrackRef.current && peakNeedleBarRef.current) {
        if (active && displayPeakNorm > 0.012) {
          const clampedPct = Math.max(0, Math.min(99.2, displayPeakNorm * 100));
          peakNeedleTrackRef.current.style.transform = `translateX(${clampedPct.toFixed(2)}%)`;
          peakNeedleTrackRef.current.style.opacity = "1";
          peakNeedleBarRef.current.style.backgroundColor =
            displayPeakNorm > 0.88
              ? "var(--color-studio-crimson)"
              : displayPeakNorm > 0.68
                ? "var(--color-meter-warn)"
                : "var(--color-ink-primary)";
        } else {
          peakNeedleTrackRef.current.style.opacity = "0";
        }
      }

      if (clipBadgeRef.current) {
        clipBadgeRef.current.classList.toggle("bg-studio-crimson-fill", isClipLatched);
        clipBadgeRef.current.classList.toggle("text-ink-on-crimson", isClipLatched);
        clipBadgeRef.current.classList.toggle("bg-surface-input", !isClipLatched);
        clipBadgeRef.current.classList.toggle("text-ink-muted", !isClipLatched);
      }

      if (updateReadout) {
        const displayDb = normalizedToDb(displayRmsNorm);
        if (dbTextRef.current) {
          dbTextRef.current.textContent =
            active && displayDb > -59.2 ? `${displayDb.toFixed(1)} dB` : "-∞ dB";
        }
        if (meterRegionRef.current) {
          meterRegionRef.current.setAttribute("aria-valuenow", String(Math.round(displayDb)));
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!isClipTooltipOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsClipTooltipOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isClipTooltipOpen]);

  useEffect(() => {
    if (!subscribeLevels) {
      return;
    }

    if (!isActive) {
      targetRef.current.rmsNorm = 0;
      targetRef.current.peakNorm = 0;
      targetRef.current.clipping = false;
      if (prefersReducedMotion) {
        paintMeter(0, 0, false, false, true);
      } else {
        wakeAnimationRef.current?.();
      }
      return;
    }

    return subscribeLevels((levels) => {
      const nextRmsNorm = dbToNormalized(linearToDb(levels.rms));
      const nextPeakNorm = dbToNormalized(linearToDb(levels.peak));
      const nextClipped = Boolean(levels.clipped);
      if (prefersReducedMotion) {
        targetRef.current.rmsNorm = nextRmsNorm;
        targetRef.current.peakNorm = nextPeakNorm;
        targetRef.current.clipping = nextClipped;
        paintMeter(nextRmsNorm, nextPeakNorm, nextClipped, true, true);
        return;
      }
      targetRef.current.rmsNorm = nextRmsNorm;
      targetRef.current.peakNorm = Math.max(targetRef.current.peakNorm, nextPeakNorm);
      targetRef.current.clipping = targetRef.current.clipping || nextClipped;
      if (nextRmsNorm > 0 || nextPeakNorm > 0 || nextClipped) {
        wakeAnimationRef.current?.();
      }
    });
  }, [subscribeLevels, isActive, prefersReducedMotion, paintMeter]);

  useEffect(() => {
    if (prefersReducedMotion) {
      wakeAnimationRef.current = null;
      return;
    }

    let rafId = 0;
    let running = true;

    const step = (now: number): void => {
      if (!running) {
        return;
      }

      const state = smoothRef.current;
      const target = targetRef.current;
      const dt = Math.min(0.05, Math.max(0.001, (now - state.lastFrameMs) / 1000));
      state.lastFrameMs = now;

      const rmsTau = target.rmsNorm > state.rmsNorm ? ATTACK_TAU_SEC : RELEASE_TAU_SEC;
      const rmsAlpha = 1 - Math.exp(-dt / rmsTau);
      state.rmsNorm += (target.rmsNorm - state.rmsNorm) * rmsAlpha;
      if (state.rmsNorm < 0.0005 && target.rmsNorm === 0) {
        state.rmsNorm = 0;
      }

      if (target.peakNorm >= state.peakNorm) {
        state.peakNorm = target.peakNorm;
        state.peakHoldRemaining = PEAK_HOLD_SEC;
      } else if (state.peakHoldRemaining > 0) {
        state.peakHoldRemaining = Math.max(0, state.peakHoldRemaining - dt);
      } else {
        state.peakNorm = Math.max(state.rmsNorm, state.peakNorm - PEAK_FALL_RATE * dt);
        if (state.peakNorm < 0.0005 && target.peakNorm === 0) {
          state.peakNorm = 0;
        }
      }

      if (target.clipping) {
        state.clipHoldRemaining = CLIP_HOLD_SEC;
      } else if (state.clipHoldRemaining > 0) {
        state.clipHoldRemaining = Math.max(0, state.clipHoldRemaining - dt);
      }

      if (subscribeLevels) {
        target.peakNorm = target.rmsNorm;
        target.clipping = false;
      }

      const isIdle =
        (!target.isActive || (target.rmsNorm === 0 && target.peakNorm === 0 && !target.clipping)) &&
        state.rmsNorm === 0 &&
        state.peakNorm === 0 &&
        state.clipHoldRemaining === 0;

      const shouldUpdateText = isIdle || now - state.lastTextMs >= DB_TEXT_UPDATE_MS;
      if (shouldUpdateText) {
        state.lastTextMs = now;
      }

      paintMeter(
        state.rmsNorm,
        state.peakNorm,
        state.clipHoldRemaining > 0,
        target.isActive,
        shouldUpdateText,
      );

      if (isIdle) {
        rafId = 0;
        return;
      }

      rafId = requestAnimationFrame(step);
    };

    const wake = (): void => {
      if (!running || rafId !== 0) {
        return;
      }
      smoothRef.current.lastFrameMs = performance.now();
      rafId = requestAnimationFrame(step);
    };

    wakeAnimationRef.current = wake;
    wake();

    return () => {
      running = false;
      if (wakeAnimationRef.current === wake) {
        wakeAnimationRef.current = null;
      }
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
  }, [prefersReducedMotion, subscribeLevels, paintMeter]);

  useEffect(() => {
    if (prefersReducedMotion) {
      return;
    }
    if (
      isActive ||
      targetRmsNorm > 0 ||
      targetPeakNorm > 0 ||
      clipping ||
      smoothRef.current.rmsNorm > 0 ||
      smoothRef.current.peakNorm > 0 ||
      smoothRef.current.clipHoldRemaining > 0
    ) {
      wakeAnimationRef.current?.();
    }
  }, [prefersReducedMotion, isActive, targetRmsNorm, targetPeakNorm, clipping]);

  useEffect(() => {
    if (prefersReducedMotion && !subscribeLevels) {
      paintMeter(targetRmsNorm, targetPeakNorm, Boolean(clipping && isActive), isActive, true);
    }
  }, [prefersReducedMotion, subscribeLevels, targetRmsNorm, targetPeakNorm, clipping, isActive, paintMeter]);

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate font-medium text-ink-secondary">{resolvedLabel}</span>
        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
          <span ref={dbTextRef} className="min-w-[52px] text-right text-ink-muted">
            {isActive && targetRmsDb > -59.2 ? `${targetRmsDb.toFixed(1)} dB` : "-∞ dB"}
          </span>
          <span
            className="relative inline-flex"
            onMouseEnter={() => setIsClipTooltipOpen(true)}
            onMouseLeave={() => setIsClipTooltipOpen(false)}
          >
            <span
              ref={clipBadgeRef}
              tabIndex={0}
              aria-describedby={clipTooltipId}
              aria-label={messages.vuMeter.clipAriaLabel}
              onFocus={() => setIsClipTooltipOpen(true)}
              onBlur={() => setIsClipTooltipOpen(false)}
              className={`cursor-help rounded-[var(--radius-chip)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)] ${
                clipping && isActive
                  ? "bg-studio-crimson-fill text-ink-on-crimson"
                  : "bg-surface-input text-ink-muted"
              }`}
            >
              {messages.vuMeter.clipBadge}
            </span>
            <span
              className={`absolute bottom-full right-0 z-30 pb-1.5 ${
                isClipTooltipOpen ? "pointer-events-auto" : "pointer-events-none"
              }`}
            >
              <span
                id={clipTooltipId}
                role="tooltip"
                aria-hidden={!isClipTooltipOpen}
                className={`studio-tooltip-panel origin-bottom-right block w-48 rounded-[var(--radius-control)] border border-line-default bg-surface-card px-2.5 py-1.5 font-sans text-[11px] font-normal leading-snug text-ink-secondary ${
                  isClipTooltipOpen
                    ? "translate-y-0 scale-100 opacity-100"
                    : "translate-y-1 scale-[0.97] opacity-0"
                }`}
              >
                {messages.vuMeter.clipTooltip}
              </span>
            </span>
          </span>
        </div>
      </div>

      <div
        ref={meterRegionRef}
        role="meter"
        aria-label={resolvedLabel}
        aria-valuemin={-60}
        aria-valuemax={0}
        aria-valuenow={Math.round(isActive ? targetRmsDb : -60)}
        className="relative overflow-hidden rounded-[var(--radius-control)] bg-surface-input p-1.5"
      >
        <div
          className="relative grid gap-[3px]"
          style={{ gridTemplateColumns: `repeat(${SEGMENT_COUNT}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: SEGMENT_COUNT }, (_, idx) => (
            <span
              key={idx}
              ref={(el) => {
                segmentRefs.current[idx] = el;
              }}
              className={compact ? "h-2.5 rounded-[2px]" : "h-3.5 rounded-[2px]"}
              style={{
                backgroundColor: "var(--color-meter-track)",
                opacity: 0.72,
              }}
            />
          ))}

          <span
            ref={peakNeedleTrackRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              transform: "translateX(0%)",
              opacity: 0,
            }}
          >
            <span
              ref={peakNeedleBarRef}
              className="block h-full w-[2px] rounded-[var(--radius-pill)]"
              style={{
                backgroundColor: "var(--color-ink-primary)",
              }}
            />
          </span>
        </div>
      </div>

      {!compact && (
        <div className="flex justify-between font-mono text-[10px] tabular-nums text-ink-muted">
          <span>-60</span>
          <span>-36</span>
          <span>-18</span>
          <span>-6</span>
          <span>0 dB</span>
        </div>
      )}
    </div>
  );
}
