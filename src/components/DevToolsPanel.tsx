import { Fragment, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  FileText,
  RefreshCw,
  RotateCcw,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  DailyUsageStats,
  DevTestSpeechKey,
  RecordingDiagnostics,
} from "../types/app";

export interface DevToolsPanelProps {
  onReload: () => void;
  onResetOnboarding: () => void;
  onLoadDevSpeech: (key: DevTestSpeechKey) => void;
  onClearCache: () => Promise<void>;
  actionsDisabled?: boolean;
  lastTtsEngine: string | null;
  lastTtsFromCache: boolean | null;
  lastTtsDurationSec: number | null;
  dailyUsage: DailyUsageStats | null;
  lastRecordingDiagnostics: RecordingDiagnostics | null;
}

export function DevToolsPanel(props: DevToolsPanelProps) {
  if (!import.meta.env.DEV) {
    return null;
  }

  return <DevToolsPanelInner {...props} />;
}

function DevToolsPanelInner({
  onReload,
  onResetOnboarding,
  onLoadDevSpeech,
  onClearCache,
  actionsDisabled = false,
  lastTtsEngine,
  lastTtsFromCache,
  lastTtsDurationSec,
  dailyUsage,
  lastRecordingDiagnostics,
}: DevToolsPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [copied, setCopied] = useState(false);

  const toggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setIsOpen(false);
        window.requestAnimationFrame(() => {
          toggleButtonRef.current?.focus();
        });
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen]);

  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const reloadKeys = isApple ? ["⌘", "⇧", "R"] : ["Ctrl", "Shift", "R"];

  const handleClose = () => {
    setIsOpen(false);
    window.requestAnimationFrame(() => {
      toggleButtonRef.current?.focus();
    });
  };

  const handleClearCache = async () => {
    if (isClearing || actionsDisabled) {
      return;
    }
    setIsClearing(true);
    try {
      await onClearCache();
    } catch {
      return;
    } finally {
      setIsClearing(false);
    }
  };

  const handleCopyDiagnostics = async () => {
    const payload = {
      timestamp: new Date().toISOString(),
      tts: {
        engine: lastTtsEngine,
        fromCache: lastTtsFromCache,
        durationSec: lastTtsDurationSec,
      },
      dailyUsage,
      lastRecording: lastRecordingDiagnostics,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      return;
    }
  };

  return (
    <div className={isOpen ? "fixed bottom-3 right-3 z-40" : "fixed bottom-2.5 right-0 z-40"}>
      {!isOpen ? (
        <button
          ref={toggleButtonRef}
          type="button"
          onClick={() => setIsOpen(true)}
          aria-expanded={false}
          aria-label="Geliştirici araçlarını aç"
          className="studio-btn inline-flex items-center gap-1.5 rounded-l-[var(--radius-pill)] rounded-r-none border border-r-0 border-accent-amber-border bg-surface-card py-1.5 pl-3 pr-2.5 font-mono text-[10px] font-semibold text-accent-amber hover:bg-surface-raised"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <Terminal className="h-3 w-3" aria-hidden="true" />
          <span translate="no">DEV</span>
        </button>
      ) : (
        <section
          aria-label="Geliştirici Araçları"
          className="w-[336px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-[var(--radius-panel)] border border-accent-amber-border bg-surface-card"
          style={{ boxShadow: "var(--shadow-modal)" }}
        >
          <div className="flex items-center justify-between border-b border-line-subtle px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-[var(--radius-chip)] bg-accent-amber-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent-amber">
                <Terminal className="h-3 w-3" aria-hidden="true" />
                <span translate="no">DEV</span>
              </span>
              <span className="text-xs font-semibold text-ink-primary">Stüdyo Araçları</span>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={handleClose}
              aria-label="Geliştirici panelini kapat"
              className="studio-btn flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-3 p-3.5 text-xs">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={onReload}
                className="studio-btn flex items-center justify-between gap-1.5 rounded-[var(--radius-control)] border border-line-default bg-surface-raised px-2.5 py-1.5 text-[11px] font-medium text-ink-primary hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="inline-flex items-center gap-1.5">
                  <RefreshCw className="h-3 w-3 text-accent-amber" aria-hidden="true" />
                  Yenile
                </span>
                <span className="inline-flex items-center gap-0.5">
                  {reloadKeys.map((keyLabel, idx) => (
                    <Fragment key={keyLabel}>
                      {idx > 0 && (
                        <span aria-hidden="true" className="text-[9px] text-ink-muted">
                          +
                        </span>
                      )}
                      <kbd className="studio-kbd">{keyLabel}</kbd>
                    </Fragment>
                  ))}
                </span>
              </button>

              <button
                type="button"
                disabled={actionsDisabled}
                onClick={onResetOnboarding}
                className="studio-btn inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-line-default bg-surface-raised px-2.5 py-1.5 text-[11px] font-medium text-ink-primary hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3 text-accent-amber" aria-hidden="true" />
                İlk Açılışı Sıfırla
              </button>
            </div>

            <div className="space-y-1.5">
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary">
                <FileText className="h-3 w-3 text-ink-muted" aria-hidden="true" />
                Hızlı Test Metinleri
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  disabled={actionsDisabled}
                  onClick={() => onLoadDevSpeech("short")}
                  className="studio-btn rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-2 py-1.5 font-mono text-[11px] text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  10 sn
                </button>
                <button
                  type="button"
                  disabled={actionsDisabled}
                  onClick={() => onLoadDevSpeech("medium")}
                  className="studio-btn rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-2 py-1.5 font-mono text-[11px] text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  1 dk
                </button>
                <button
                  type="button"
                  disabled={actionsDisabled}
                  onClick={() => onLoadDevSpeech("long")}
                  className="studio-btn rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-2 py-1.5 font-mono text-[11px] text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Uzun (2p)
                </button>
              </div>
            </div>

            <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line-subtle bg-surface-input p-2.5 font-mono text-[11px]">
              <div className="flex items-center justify-between gap-2 text-ink-secondary">
                <span className="text-ink-muted">Son TTS</span>
                <span translate="no" className="truncate tabular-nums">
                  {lastTtsEngine
                    ? `${lastTtsEngine} · ${lastTtsFromCache ? "HIT" : "MISS"} · ${
                        lastTtsDurationSec !== null ? `${lastTtsDurationSec.toFixed(1)}s` : "—"
                      }`
                    : "Yok"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-ink-secondary">
                <span className="text-ink-muted">Sayaç</span>
                <span className="tabular-nums">
                  {dailyUsage
                    ? `G:${dailyUsage.geminiTtsCalls} C:${dailyUsage.cacheHitsSaved} P:${dailyUsage.geminiTextPolishCalls} E:${dailyUsage.edgeTtsCalls}`
                    : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-ink-secondary">
                <span className="text-ink-muted">Kayıt</span>
                <span translate="no" className="truncate tabular-nums">
                  {lastRecordingDiagnostics
                    ? `${lastRecordingDiagnostics.captureEngine} · ${lastRecordingDiagnostics.sampleRate}Hz · ${lastRecordingDiagnostics.durationSec.toFixed(1)}s`
                    : "Yok"}
                </span>
              </div>
              {lastRecordingDiagnostics && (
                <div className="flex items-center justify-between gap-2 text-ink-secondary">
                  <span className="text-ink-muted">Seviye</span>
                  <span className="tabular-nums">
                    peak {lastRecordingDiagnostics.peakLevel.toFixed(3)} · rms{" "}
                    {lastRecordingDiagnostics.rmsLevel.toFixed(3)}
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleClearCache()}
                disabled={isClearing || actionsDisabled}
                className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-2.5 py-1.5 text-[11px] font-medium text-ink-primary hover:bg-studio-crimson-fill disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                {isClearing ? "Temizleniyor…" : "Önbelleği Temizle"}
              </button>

              <button
                type="button"
                onClick={() => void handleCopyDiagnostics()}
                className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line-default bg-surface-raised px-2.5 py-1.5 text-[11px] font-medium text-ink-primary hover:border-line-strong"
              >
                {copied ? (
                  <>
                    <Check className="h-3 w-3 text-studio-emerald" aria-hidden="true" />
                    Kopyalandı
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3 text-ink-muted" aria-hidden="true" />
                    Teşhis Kopyala
                  </>
                )}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
