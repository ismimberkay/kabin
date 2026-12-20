export interface VuMeterProps {
  rms: number;
  peak: number;
  clipping: boolean;
  label?: string;
  isActive?: boolean;
  compact?: boolean;
}

const SEGMENT_COUNT = 28;

function linearToDb(value: number): number {
  if (value <= 0.00001) {
    return -60;
  }
  return Math.max(-60, Math.min(0, 20 * Math.log10(value)));
}

function dbToNormalized(db: number): number {
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

export function VuMeter({
  rms,
  peak,
  clipping,
  label = "Giriş Seviyesi",
  isActive = true,
  compact = false,
}: VuMeterProps) {
  const rmsDb = linearToDb(rms);
  const peakDb = linearToDb(peak);
  const rmsRatio = isActive ? dbToNormalized(rmsDb) : 0;
  const peakIndex = isActive ? Math.floor(dbToNormalized(peakDb) * (SEGMENT_COUNT - 1)) : -1;
  const litSegments = Math.round(rmsRatio * SEGMENT_COUNT);

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-ink-secondary">{label}</span>
        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="text-ink-muted">
            {isActive && rmsDb > -59.5 ? `${rmsDb.toFixed(1)} dB` : "-∞ dB"}
          </span>
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wider ${
              clipping && isActive
                ? "bg-studio-crimson text-ink-primary"
                : "bg-surface-input text-ink-muted"
            }`}
          >
            CLIP
          </span>
        </div>
      </div>

      <div
        role="meter"
        aria-label={label}
        aria-valuemin={-60}
        aria-valuemax={0}
        aria-valuenow={Math.round(rmsDb)}
        className="grid gap-[3px] rounded-md border border-line-subtle bg-surface-input p-1.5"
        style={{ gridTemplateColumns: `repeat(${SEGMENT_COUNT}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: SEGMENT_COUNT }, (_, idx) => {
          const ratio = (idx + 1) / SEGMENT_COUNT;
          const isLit = idx < litSegments || idx === peakIndex;
          let colorVar = "var(--color-studio-emerald)";
          if (ratio > 0.88) {
            colorVar = "var(--color-studio-crimson)";
          } else if (ratio > 0.68) {
            colorVar = "var(--color-meter-warn)";
          }

          return (
            <span
              key={idx}
              className={compact ? "h-2.5 rounded-[2px]" : "h-3.5 rounded-[2px]"}
              style={{
                backgroundColor: isLit ? colorVar : "var(--color-meter-track)",
                opacity: isLit ? (idx === peakIndex && idx >= litSegments ? 0.95 : 1) : 0.7,
              }}
            />
          );
        })}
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
