import { useEffect, useRef, useState } from "react";

export interface VuMeterProps {
  rms: number;
  peak: number;
  clipping: boolean;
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
  rms,
  peak,
  clipping,
  label = "Giriş Seviyesi",
  isActive = true,
  compact = false,
}: VuMeterProps) {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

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
  const barFillRef = useRef<HTMLDivElement | null>(null);
  const peakNeedleTrackRef = useRef<HTMLSpanElement | null>(null);
  const peakNeedleBarRef = useRef<HTMLSpanElement | null>(null);
  const dbTextRef = useRef<HTMLSpanElement | null>(null);
  const clipBadgeRef = useRef<HTMLSpanElement | null>(null);
  const meterRegionRef = useRef<HTMLDivElement | null>(null);

  const targetRmsDb = linearToDb(rms);
  const targetPeakDb = linearToDb(peak);
  const targetRmsNorm = isActive ? dbToNormalized(targetRmsDb) : 0;
  const targetPeakNorm = isActive ? dbToNormalized(targetPeakDb) : 0;

  targetRef.current.rmsNorm = targetRmsNorm;
  targetRef.current.peakNorm = targetPeakNorm;
  targetRef.current.clipping = Boolean(clipping && isActive);
  targetRef.current.isActive = isActive;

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

  const paintMeter = (
    displayRmsNorm: number,
    displayPeakNorm: number,
    isClipLatched: boolean,
    active: boolean,
    updateReadout: boolean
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

    if (barFillRef.current) {
      barFillRef.current.style.transform = `scaleX(${displayRmsNorm.toFixed(4)})`;
      barFillRef.current.style.opacity = displayRmsNorm > 0.005 ? "1" : "0";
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
      if (isClipLatched) {
        clipBadgeRef.current.style.backgroundColor = "var(--color-studio-crimson)";
        clipBadgeRef.current.style.color = "var(--color-ink-primary)";
      } else {
        clipBadgeRef.current.style.backgroundColor = "var(--color-surface-input)";
        clipBadgeRef.current.style.color = "var(--color-ink-muted)";
      }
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
  };

  useEffect(() => {
    if (prefersReducedMotion) {
      paintMeter(targetRmsNorm, targetPeakNorm, Boolean(clipping && isActive), isActive, true);
      return;
    }

    let rafId = 0;
    let running = true;
    smoothRef.current.lastFrameMs = performance.now();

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

      const shouldUpdateText = now - state.lastTextMs >= DB_TEXT_UPDATE_MS;
      if (shouldUpdateText) {
        state.lastTextMs = now;
      }

      paintMeter(
        state.rmsNorm,
        state.peakNorm,
        state.clipHoldRemaining > 0,
        target.isActive,
        shouldUpdateText
      );

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      running = false;
      cancelAnimationFrame(rafId);
    };
  }, [prefersReducedMotion]);

  useEffect(() => {
    if (prefersReducedMotion) {
      paintMeter(targetRmsNorm, targetPeakNorm, Boolean(clipping && isActive), isActive, true);
    }
  }, [prefersReducedMotion, targetRmsNorm, targetPeakNorm, clipping, isActive]);

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-ink-secondary">{label}</span>
        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <span ref={dbTextRef} className="min-w-[54px] text-right text-ink-muted">
            {isActive && targetRmsDb > -59.2 ? `${targetRmsDb.toFixed(1)} dB` : "-∞ dB"}
          </span>
          <span
            ref={clipBadgeRef}
            className="rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wider"
            style={{
              backgroundColor:
                clipping && isActive
                  ? "var(--color-studio-crimson)"
                  : "var(--color-surface-input)",
              color:
                clipping && isActive
                  ? "var(--color-ink-primary)"
                  : "var(--color-ink-muted)",
            }}
          >
            CLIP
          </span>
        </div>
      </div>

      <div
        ref={meterRegionRef}
        role="meter"
        aria-label={label}
        aria-valuemin={-60}
        aria-valuemax={0}
        aria-valuenow={Math.round(isActive ? targetRmsDb : -60)}
        className="relative overflow-hidden rounded-md border border-line-subtle bg-surface-input p-1.5"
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
              className="block h-full w-[2px] rounded-full"
              style={{
                backgroundColor: "var(--color-ink-primary)",
              }}
            />
          </span>
        </div>

        <div className="mt-1 h-[2px] w-full overflow-hidden rounded-full bg-meter-track">
          <div
            ref={barFillRef}
            className="h-full w-full origin-left rounded-full"
            style={{
              transform: "scaleX(0)",
              opacity: 0,
              background:
                "linear-gradient(90deg, var(--color-studio-emerald) 0%, var(--color-studio-emerald) 66%, var(--color-meter-warn) 84%, var(--color-studio-crimson) 100%)",
            }}
          />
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
