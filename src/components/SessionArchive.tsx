import { Archive, Disc3, HardDrive, Keyboard, Mic, Settings, Sliders } from "lucide-react";
import { SPEED_PRESETS } from "../types/app";
import type { CacheStats, SessionMetadata } from "../types/app";

export type AppViewMode = "studio" | "archive";

export interface SessionArchiveProps {
  activeView: AppViewMode;
  onSelectView: (view: AppViewMode) => void;
  sessions: SessionMetadata[];
  selectedSessionId: string | null;
  onSelectSession: (session: SessionMetadata) => void;
  cacheStats: CacheStats | null;
  isRecording: boolean;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatCacheSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeedShort(speedId: string): string {
  const found = SPEED_PRESETS.find((preset) => preset.id === speedId);
  return found ? found.label : speedId;
}

function formatLanguageShort(language: string): string {
  return language === "tr-en" ? "TR→EN" : "EN→TR";
}

export function SessionArchive({
  activeView,
  onSelectView,
  sessions,
  selectedSessionId,
  onSelectSession,
  cacheStats,
  isRecording,
  onOpenSettings,
  onOpenShortcuts,
}: SessionArchiveProps) {
  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

  return (
    <aside
      aria-label="Ana gezinme ve oturum arşivi"
      className="sticky top-0 flex h-dvh w-[276px] shrink-0 flex-col border-r border-line-subtle bg-surface-sidebar"
    >
      <div className="flex items-center justify-between border-b border-line-subtle px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent-amber-border bg-accent-amber-soft text-accent-amber">
            <Disc3 className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-base font-semibold tracking-tight text-ink-primary">Kabin</span>
              <span
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                  isRecording
                    ? "bg-studio-crimson-soft text-studio-crimson"
                    : "bg-studio-emerald-soft text-studio-emerald"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isRecording ? "rec-dot-pulse bg-studio-crimson" : "bg-studio-emerald"
                  }`}
                />
                {isRecording ? "KAYIT" : "HAZIR"}
              </span>
            </div>
            <p className="text-[11px] text-ink-muted">Simultane Çeviri Stüdyosu</p>
          </div>
        </div>
      </div>

      <nav aria-label="Görünüm seçimi" className="space-y-1 p-3">
        <button
          type="button"
          onClick={() => onSelectView("studio")}
          className={`studio-btn flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium ${
            activeView === "studio"
              ? "border border-accent-amber-border bg-accent-amber-soft text-ink-primary"
              : "border border-transparent text-ink-secondary hover:bg-surface-card hover:text-ink-primary"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Mic
              className={`h-4 w-4 ${activeView === "studio" ? "text-accent-amber" : "text-ink-muted"}`}
              aria-hidden="true"
            />
            Stüdyo
          </span>
          <span className="font-mono text-[11px] text-ink-muted">Pratik</span>
        </button>

        <button
          type="button"
          onClick={() => onSelectView("archive")}
          className={`studio-btn flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium ${
            activeView === "archive"
              ? "border border-accent-amber-border bg-accent-amber-soft text-ink-primary"
              : "border border-transparent text-ink-secondary hover:bg-surface-card hover:text-ink-primary"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Sliders
              className={`h-4 w-4 ${activeView === "archive" ? "text-accent-amber" : "text-ink-muted"}`}
              aria-hidden="true"
            />
            Miks & Arşiv
          </span>
          <span className="rounded-md bg-surface-raised px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink-secondary">
            {sessions.length}
          </span>
        </button>
      </nav>

      <div className="flex min-h-0 flex-1 flex-col border-t border-line-subtle">
        <div className="flex items-center justify-between px-4 pb-2 pt-3.5">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            Son Oturumlar
          </span>
          <span className="font-mono text-[11px] tabular-nums text-ink-muted">
            {sessions.length} kayıt
          </span>
        </div>

        <div className="studio-scrollbar flex-1 space-y-1.5 overflow-y-auto px-3 pb-3">
          {sessions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line-subtle px-3.5 py-5 text-center">
              <p className="text-xs leading-relaxed text-ink-muted">
                Henüz kayıtlı deneme yok. İlk pratiğini tamamlayınca oturumların burada listelenir.
              </p>
            </div>
          ) : (
            sessions.map((session) => {
              const isSelected = activeView === "archive" && selectedSessionId === session.id;
              return (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => onSelectSession(session)}
                  className={`studio-btn group w-full rounded-lg border px-3 py-2.5 text-left ${
                    isSelected
                      ? "border-accent-amber-border bg-accent-amber-soft"
                      : "border-line-subtle bg-surface-card hover:border-line-default hover:bg-surface-raised"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="line-clamp-1 text-xs font-medium text-ink-primary">
                      {session.sourceTitle}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-muted">
                      {formatDuration(session.durationSec)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-ink-muted">
                    <span className="font-mono font-medium text-accent-amber">
                      Deneme #{session.attemptNumber}
                    </span>
                    <span>·</span>
                    <span className="font-mono">{formatLanguageShort(session.language)}</span>
                    <span>·</span>
                    <span className="truncate">{formatSpeedShort(session.speed)}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      <div className="space-y-2 border-t border-line-subtle p-3">
        {cacheStats && (
          <div className="flex items-center justify-between rounded-lg border border-line-subtle bg-surface-input px-3 py-1.5 text-[11px] text-ink-muted">
            <span className="flex items-center gap-1.5">
              <HardDrive className="h-3 w-3" aria-hidden="true" />
              TTS Önbelleği
            </span>
            <span className="font-mono tabular-nums text-ink-secondary">
              {formatCacheSize(cacheStats.totalBytes)}
            </span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onOpenShortcuts}
            className="studio-btn flex items-center justify-between rounded-lg border border-line-subtle bg-surface-card px-2.5 py-2 text-xs font-medium text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary"
          >
            <span className="flex items-center gap-1.5">
              <Keyboard className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              Kısayollar
            </span>
            <kbd className="rounded bg-surface-input px-1 py-0.5 font-mono text-[10px] text-ink-muted">
              ?
            </kbd>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="studio-btn flex items-center justify-between rounded-lg border border-line-subtle bg-surface-card px-2.5 py-2 text-xs font-medium text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary"
          >
            <span className="flex items-center gap-1.5">
              <Settings className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              Ayarlar
            </span>
            <kbd className="rounded bg-surface-input px-1 py-0.5 font-mono text-[10px] text-ink-muted">
              {isApple ? "⌘," : "Ctrl+,"}
            </kbd>
          </button>
        </div>
      </div>
    </aside>
  );
}
