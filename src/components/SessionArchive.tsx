import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ChevronRight,
  Clock,
  Disc3,
  HardDrive,
  Keyboard,
  Loader2,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sliders,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { CacheStats, SessionMetadata, SpeedLevel, UiMode } from "../types/app";
import { SlidingThumb } from "./SlidingIndicator";

export type AppViewMode = "studio" | "archive";
type ArchiveLanguageFilter = "all" | "en-tr" | "tr-en";

export interface SessionArchiveProps {
  activeView: AppViewMode;
  onSelectView: (view: AppViewMode) => void;
  sessions: SessionMetadata[];
  selectedSessionId: string | null;
  onSelectSession: (session: SessionMetadata) => void;
  onTrashSession: (sessionId: string) => Promise<void>;
  onTrashAllSessions?: () => Promise<void>;
  onClearCache?: () => Promise<void>;
  isClearingCache?: boolean;
  cacheStats: CacheStats | null;
  isRecording: boolean;
  boothLocked?: boolean;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  uiMode?: UiMode;
}

interface SpeechSessionGroup {
  key: string;
  title: string;
  language: string;
  latestCreatedAtMs: number;
  sessions: SessionMetadata[];
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function normalizeSpeechGroupKey(session: SessionMetadata): string {
  const basis = session.sourceTitle.trim() || session.folderName.trim();
  const folded = basis
    .replace(/[çÇ]/g, "c")
    .replace(/[ğĞ]/g, "g")
    .replace(/[ıİI]/g, "i")
    .replace(/[öÖ]/g, "o")
    .replace(/[şŞ]/g, "s")
    .replace(/[üÜ]/g, "u")
    .replace(/[âÂ]/g, "a")
    .replace(/[îÎ]/g, "i")
    .replace(/[ûÛ]/g, "u")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const trimmed = folded
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const capped = trimmed.slice(0, 48).replace(/-+$/g, "");
  return `${session.language}:${capped || "oturum"}`;
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function parseCreatedAtMs(isoString: string): number {
  const ms = Date.parse(isoString);
  return Number.isFinite(ms) ? ms : 0;
}

function foldArchiveSearchText(value: string): string {
  return value
    .replace(/[ıİI]/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function matchesArchiveSearch(field: string, queryTr: string, queryFolded: string): boolean {
  return (
    field.toLocaleLowerCase("tr").includes(queryTr) ||
    (queryFolded.length > 0 && foldArchiveSearchText(field).includes(queryFolded))
  );
}

export function SessionArchive({
  activeView,
  onSelectView,
  sessions,
  selectedSessionId,
  onSelectSession,
  onTrashSession,
  onTrashAllSessions,
  onClearCache,
  isClearingCache = false,
  cacheStats,
  isRecording,
  boothLocked = false,
  onOpenSettings,
  onOpenShortcuts,
  collapsed = false,
  onToggleCollapse,
  uiMode = "detailed",
}: SessionArchiveProps) {
  const { messages, t, tp, format } = useI18n();
  const isSimple = uiMode === "simple";
  const isDetailed = uiMode === "detailed";
  const [searchQuery, setSearchQuery] = useState("");
  const [langFilter, setLangFilter] = useState<ArchiveLanguageFilter>("all");
  const [confirmTrashId, setConfirmTrashId] = useState<string | null>(null);
  const [trashingId, setTrashingId] = useState<string | null>(null);
  const [trashError, setTrashError] = useState<string | null>(null);
  const [isConfirmClearAllOpen, setIsConfirmClearAllOpen] = useState(false);
  const [isClearingAll, setIsClearingAll] = useState(false);
  const [sidebarCacheError, setSidebarCacheError] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const cancelTrashButtonRef = useRef<HTMLButtonElement | null>(null);
  const cancelClearAllButtonRef = useRef<HTMLButtonElement | null>(null);
  const clearAllTriggerRef = useRef<HTMLButtonElement | null>(null);
  const trashTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const sessionButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const archiveNavButtonRef = useRef<HTMLButtonElement | null>(null);
  const expandedNavRef = useRef<HTMLElement | null>(null);
  const collapsedNavRef = useRef<HTMLElement | null>(null);
  const langFilterRef = useRef<HTMLDivElement | null>(null);
  const restoreTrashTriggerIdRef = useRef<string | null>(null);
  const pendingPostTrashFocusRef = useRef<string | null>(null);

  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const navLocked = isRecording || boothLocked;
  const lockedTitle = isRecording
    ? messages.sidebar.navLockedRecording
    : boothLocked
      ? messages.sidebar.navLockedBooth
      : undefined;

  const formatSpeedShort = (speedId: string): string => {
    if (Object.prototype.hasOwnProperty.call(messages.speeds, speedId)) {
      return messages.speeds[speedId as SpeedLevel].label;
    }
    return speedId;
  };

  const formatLanguageShort = (language: string): string => {
    return language === "tr-en"
      ? messages.common.directions.trEn
      : messages.common.directions.enTr;
  };

  useEffect(() => {
    if (navLocked) {
      setConfirmTrashId(null);
      setIsConfirmClearAllOpen(false);
    }
  }, [navLocked]);

  useEffect(() => {
    if (sessions.length === 0 && isConfirmClearAllOpen && !isClearingAll) {
      setIsConfirmClearAllOpen(false);
    }
  }, [isClearingAll, isConfirmClearAllOpen, sessions.length]);

  useEffect(() => {
    if (isConfirmClearAllOpen) {
      cancelClearAllButtonRef.current?.focus();
    }
  }, [isConfirmClearAllOpen]);

  useEffect(() => {
    if (!isConfirmClearAllOpen) {
      return;
    }
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isClearingAll) {
        event.preventDefault();
        event.stopPropagation();
        setIsConfirmClearAllOpen(false);
        clearAllTriggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [isClearingAll, isConfirmClearAllOpen]);

  useEffect(() => {
    if (confirmTrashId && !sessions.some((item) => item.id === confirmTrashId)) {
      setConfirmTrashId(null);
    }
  }, [confirmTrashId, sessions]);

  useEffect(() => {
    if (confirmTrashId) {
      cancelTrashButtonRef.current?.focus();
    } else if (restoreTrashTriggerIdRef.current) {
      const targetId = restoreTrashTriggerIdRef.current;
      restoreTrashTriggerIdRef.current = null;
      trashTriggerRefs.current[targetId]?.focus();
    }
  }, [confirmTrashId]);

  const weeklySummary = useMemo(() => {
    const cutoffMs = Date.now() - SEVEN_DAYS_MS;
    let weeklyDurationSec = 0;
    let weeklyEnTr = 0;
    let weeklyTrEn = 0;
    let totalEnTr = 0;
    let totalTrEn = 0;

    for (const session of sessions) {
      if (session.language === "tr-en") {
        totalTrEn += 1;
      } else {
        totalEnTr += 1;
      }
      const createdMs = parseCreatedAtMs(session.createdAt);
      if (createdMs >= cutoffMs) {
        weeklyDurationSec += Math.max(0, session.durationSec);
        if (session.language === "tr-en") {
          weeklyTrEn += 1;
        } else {
          weeklyEnTr += 1;
        }
      }
    }

    const useWeeklyCounts = weeklyEnTr + weeklyTrEn > 0;
    const enTrCount = useWeeklyCounts ? weeklyEnTr : totalEnTr;
    const trEnCount = useWeeklyCounts ? weeklyTrEn : totalTrEn;
    const totalCount = enTrCount + trEnCount;
    const enTrPercent = totalCount > 0 ? Math.round((enTrCount / totalCount) * 100) : 50;

    return {
      weeklyDurationSec,
      useWeeklyCounts,
      enTrCount,
      trEnCount,
      enTrPercent,
      totalCount,
    };
  }, [sessions]);

  const effectiveSearchQuery = isSimple ? "" : searchQuery;
  const effectiveLangFilter: ArchiveLanguageFilter = isDetailed ? langFilter : "all";

  const filteredSessions = useMemo(() => {
    const rawQuery = effectiveSearchQuery.trim();
    const queryTr = rawQuery.toLocaleLowerCase("tr");
    const queryFolded = rawQuery ? foldArchiveSearchText(rawQuery) : "";
    return sessions.filter((session) => {
      if (effectiveLangFilter !== "all" && session.language !== effectiveLangFilter) {
        return false;
      }
      if (!rawQuery) {
        return true;
      }
      return (
        matchesArchiveSearch(session.sourceTitle, queryTr, queryFolded) ||
        matchesArchiveSearch(session.folderName, queryTr, queryFolded) ||
        matchesArchiveSearch(session.sourceText, queryTr, queryFolded)
      );
    });
  }, [effectiveLangFilter, effectiveSearchQuery, sessions]);

  const simpleSessions = useMemo(
    () =>
      [...sessions].sort(
        (a, b) => parseCreatedAtMs(b.createdAt) - parseCreatedAtMs(a.createdAt),
      ),
    [sessions],
  );

  const groupedSessions = useMemo<SpeechSessionGroup[]>(() => {
    const groupMap = new Map<string, SpeechSessionGroup>();

    for (const session of filteredSessions) {
      const key = normalizeSpeechGroupKey(session);
      const createdMs = parseCreatedAtMs(session.createdAt);
      const existing = groupMap.get(key);
      if (!existing) {
        groupMap.set(key, {
          key,
          title: session.sourceTitle,
          language: session.language,
          latestCreatedAtMs: createdMs,
          sessions: [session],
        });
      } else {
        existing.sessions.push(session);
        if (createdMs > existing.latestCreatedAtMs) {
          existing.latestCreatedAtMs = createdMs;
          existing.title = session.sourceTitle;
        }
      }
    }

    const groups = Array.from(groupMap.values());
    for (const group of groups) {
      group.sessions.sort((a, b) => {
        if (b.attemptNumber !== a.attemptNumber) {
          return b.attemptNumber - a.attemptNumber;
        }
        return parseCreatedAtMs(b.createdAt) - parseCreatedAtMs(a.createdAt);
      });
    }

    groups.sort((a, b) => b.latestCreatedAtMs - a.latestCreatedAtMs);
    return groups;
  }, [filteredSessions]);

  const hasActiveFilter = effectiveSearchQuery.trim().length > 0 || effectiveLangFilter !== "all";

  const toggleGroup = (key: string, currentExpanded: boolean) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [key]: !currentExpanded,
    }));
  };

  const cancelTrashConfirm = (sessionId: string) => {
    restoreTrashTriggerIdRef.current = sessionId;
    setConfirmTrashId(null);
  };

  const handleConfirmTrash = async (sessionId: string) => {
    if (navLocked || trashingId !== null) {
      return;
    }
    const visibleIds = isSimple
      ? simpleSessions.map((item) => item.id)
      : groupedSessions.flatMap((group) => group.sessions.map((item) => item.id));
    const idx = visibleIds.indexOf(sessionId);
    const nextFocusId =
      idx >= 0 ? visibleIds[idx + 1] ?? visibleIds[idx - 1] ?? null : null;
    setTrashingId(sessionId);
    setTrashError(null);
    let restoreCancelFocus = false;
    try {
      await onTrashSession(sessionId);
      pendingPostTrashFocusRef.current = nextFocusId ?? "__header__";
      setConfirmTrashId(null);
    } catch (err) {
      restoreCancelFocus = true;
      setTrashError(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.sidebar.trashFailed,
      );
    } finally {
      setTrashingId(null);
      if (restoreCancelFocus) {
        window.requestAnimationFrame(() => {
          if (cancelTrashButtonRef.current?.disabled) {
            window.requestAnimationFrame(() => {
              cancelTrashButtonRef.current?.focus();
            });
          } else {
            cancelTrashButtonRef.current?.focus();
          }
        });
      }
    }
  };

  const handleConfirmClearAll = async () => {
    if (!onTrashAllSessions || isClearingAll || navLocked || sessions.length === 0) {
      return;
    }
    setIsClearingAll(true);
    setTrashError(null);
    try {
      await onTrashAllSessions();
      setConfirmTrashId(null);
      setIsConfirmClearAllOpen(false);
      setSearchQuery("");
      setLangFilter("all");
    } catch (err) {
      setTrashError(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.sidebar.clearAllFailed,
      );
    } finally {
      setIsClearingAll(false);
    }
  };

  const handleSidebarClearCache = async () => {
    if (
      !onClearCache ||
      isClearingCache ||
      navLocked ||
      !cacheStats ||
      cacheStats.totalBytes === 0
    ) {
      return;
    }
    setSidebarCacheError(null);
    try {
      await onClearCache();
    } catch (err) {
      setSidebarCacheError(
        err instanceof Error
          ? format.backendMessage(err.message)
          : messages.sidebar.clearCacheFailed,
      );
    }
  };

  useEffect(() => {
    const target = pendingPostTrashFocusRef.current;
    if (!target) {
      return;
    }
    pendingPostTrashFocusRef.current = null;
    const targetBtn = target !== "__header__" ? sessionButtonRefs.current[target] : null;
    if (targetBtn && targetBtn.isConnected && !targetBtn.disabled) {
      targetBtn.focus();
      return;
    }
    const firstVisibleBtn = Object.values(sessionButtonRefs.current).find(
      (el): el is HTMLButtonElement => Boolean(el && el.isConnected && !el.disabled),
    );
    (firstVisibleBtn ?? archiveNavButtonRef.current)?.focus();
  }, [groupedSessions, sessions]);

  const renderSessionCard = (session: SessionMetadata, compactInGroup: boolean) => {
    const isSelected = activeView === "archive" && selectedSessionId === session.id;
    const isConfirming = confirmTrashId === session.id;
    const isTrashing = trashingId === session.id;
    const metaSpeedLabel =
      session.engineUsed.trim().toLowerCase() === "external"
        ? messages.sidebar.externalAudioTag
        : formatSpeedShort(session.speed);

    return (
      <div
        key={session.id}
        onKeyDown={(event) => {
          if (event.key === "Escape" && isConfirming) {
            event.stopPropagation();
            cancelTrashConfirm(session.id);
          }
        }}
        className={`group relative rounded-[10px] border transition-[background-color,border-color] duration-[var(--dur-fast)] ease-[var(--ease-out)] ${
          isSelected
            ? compactInGroup
              ? "border-transparent border-l-2 border-l-accent-amber bg-surface-raised"
              : "border-line-subtle border-l-2 border-l-accent-amber bg-surface-raised"
            : compactInGroup
              ? "border-transparent hover:bg-surface-raised"
              : "border-line-subtle bg-surface-card hover:border-line-default hover:bg-surface-raised"
        }`}
      >
        <button
          ref={(el) => {
            sessionButtonRefs.current[session.id] = el;
          }}
          type="button"
          disabled={navLocked || isTrashing}
          aria-current={isSelected ? "true" : undefined}
          title={lockedTitle}
          onClick={() => onSelectSession(session)}
          className={`w-full rounded-[10px] px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-45 ${
            !navLocked && !isConfirming ? "pr-8" : ""
          }`}
        >
          {compactInGroup ? (
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
                <span className="rounded bg-accent-amber-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-accent-amber">
                  #{session.attemptNumber}
                </span>
                {isDetailed && (
                  <span
                    className={`truncate ${
                      isSelected ? "text-ink-primary" : "text-ink-secondary"
                    }`}
                  >
                    {metaSpeedLabel}
                  </span>
                )}
              </div>
              <span
                className={`shrink-0 font-mono text-[11px] tabular-nums ${
                  isSelected ? "text-ink-secondary" : "text-ink-muted"
                }`}
              >
                {formatDuration(session.durationSec)}
              </span>
            </div>
          ) : (
            <>
              <div className={`flex justify-between gap-2 ${isSimple ? "items-center" : "items-start"}`}>
                <span className="line-clamp-1 text-xs font-medium text-ink-primary">
                  {session.sourceTitle}
                </span>
                <span
                  className={`shrink-0 font-mono text-[11px] tabular-nums ${
                    isSelected ? "text-ink-secondary" : "text-ink-muted"
                  }`}
                >
                  {formatDuration(session.durationSec)}
                </span>
              </div>
              {!isSimple && (
                <div
                  className={`mt-1 flex items-center gap-1.5 text-[11px] ${
                    isSelected ? "text-ink-secondary" : "text-ink-muted"
                  }`}
                >
                  <span className="font-mono font-medium tabular-nums text-accent-amber">
                    #{session.attemptNumber}
                  </span>
                  <span>·</span>
                  <span className="font-mono">{formatLanguageShort(session.language)}</span>
                  {isDetailed && (
                    <>
                      <span>·</span>
                      <span className="truncate">{metaSpeedLabel}</span>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </button>

        {!navLocked && !isConfirming && (
          <button
            ref={(el) => {
              trashTriggerRefs.current[session.id] = el;
            }}
            type="button"
            disabled={trashingId !== null}
            onClick={(event) => {
              event.stopPropagation();
              setTrashError(null);
              setConfirmTrashId(session.id);
            }}
            aria-label={t(messages.sidebar.trashAria, {
              title: session.sourceTitle,
              attempt: session.attemptNumber,
            })}
            title={messages.sidebar.trashTitle}
            className="studio-btn absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md text-ink-muted opacity-0 hover:bg-studio-crimson-soft hover:text-studio-crimson focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        {!navLocked && isConfirming && (
          <div
            role="group"
            aria-label={messages.sidebar.trashConfirmAria}
            className="flex flex-wrap items-center justify-between gap-1.5 border-t border-line-subtle px-2.5 py-2 text-[11px]"
          >
            <span className="font-medium text-ink-primary">{messages.sidebar.trashConfirmPrompt}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={isTrashing}
                onClick={() => void handleConfirmTrash(session.id)}
                className="studio-btn inline-flex items-center gap-1 rounded-md border border-studio-crimson-border bg-studio-crimson-fill px-2 py-0.5 text-[11px] font-semibold text-ink-on-crimson hover:bg-studio-crimson-fill-hover disabled:opacity-60"
              >
                {isTrashing && (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                )}
                {messages.sidebar.trashMove}
              </button>
              <button
                ref={cancelTrashButtonRef}
                type="button"
                disabled={isTrashing}
                onClick={() => cancelTrashConfirm(session.id)}
                className="studio-btn rounded-md border border-line-default bg-surface-card px-2 py-0.5 text-[11px] font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:opacity-50"
              >
                {messages.sidebar.trashCancel}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      aria-label={collapsed ? messages.sidebar.collapsedAsideAria : messages.sidebar.expandedAsideAria}
      className={`flex h-full shrink-0 flex-col overflow-hidden border-r border-line-subtle bg-surface-sidebar transition-[width] duration-[var(--dur-panel)] ease-[var(--ease-out)] ${
        collapsed ? "w-[56px]" : "w-[240px] xl:w-[252px]"
      }`}
    >
      {collapsed ? (
        <div
          key="collapsed"
          className="studio-sidebar-fade-in flex h-full w-full flex-col items-center justify-between py-3"
        >
          <div className="flex flex-col items-center gap-2">
            <div
              title={isRecording ? messages.sidebar.brandTitleRecording : messages.sidebar.brandTitleReady}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-accent-amber-border bg-accent-amber-soft text-accent-amber"
            >
              <Disc3 className="h-4 w-4" aria-hidden="true" />
            </div>

            {onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                aria-label={messages.sidebar.expandSidebar}
                title={messages.sidebar.expandSidebar}
                className="studio-btn flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
              >
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            <div className="my-1 h-px w-6 bg-line-subtle" />

            <nav
              ref={collapsedNavRef}
              aria-label={messages.sidebar.viewSelectAria}
              className="relative flex flex-col items-center gap-2"
            >
              <SlidingThumb
                containerRef={collapsedNavRef}
                activeKey={activeView}
                className="rounded-[10px] border border-line-subtle bg-surface-raised shadow-[var(--shadow-thumb)]"
              />

              <button
                type="button"
                data-segment-key="studio"
                disabled={navLocked}
                aria-current={activeView === "studio" ? "page" : undefined}
                title={lockedTitle ?? messages.sidebar.studio}
                aria-label={messages.sidebar.studio}
                onClick={() => onSelectView("studio")}
                className={`studio-btn relative z-10 flex h-9 w-9 items-center justify-center rounded-[10px] border border-transparent disabled:cursor-not-allowed disabled:opacity-45 ${
                  activeView === "studio"
                    ? "text-accent-amber"
                    : "text-ink-secondary hover:bg-surface-card hover:text-ink-primary"
                }`}
              >
                <Mic className="h-4 w-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-segment-key="archive"
                disabled={navLocked}
                aria-current={activeView === "archive" ? "page" : undefined}
                title={lockedTitle ?? t(messages.sidebar.archiveWithCount, { count: sessions.length })}
                aria-label={messages.sidebar.archive}
                onClick={() => onSelectView("archive")}
                className={`studio-btn relative z-10 flex h-9 w-9 items-center justify-center rounded-[10px] border border-transparent disabled:cursor-not-allowed disabled:opacity-45 ${
                  activeView === "archive"
                    ? "text-accent-amber"
                    : "text-ink-secondary hover:bg-surface-card hover:text-ink-primary"
                }`}
              >
                <Sliders className="h-4 w-4" aria-hidden="true" />
                {sessions.length > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 rounded-full bg-surface-card px-1 font-mono text-[9px] font-semibold tabular-nums text-ink-secondary ring-1 ring-line-subtle">
                    {sessions.length > 99 ? "99+" : sessions.length}
                  </span>
                )}
              </button>
            </nav>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              disabled={navLocked}
              title={lockedTitle ?? messages.sidebar.settings}
              aria-label={messages.sidebar.settings}
              onClick={onOpenSettings}
              className="studio-btn flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {!isSimple && (
              <button
                type="button"
                disabled={navLocked}
                title={lockedTitle ?? messages.sidebar.shortcuts}
                aria-label={messages.sidebar.shortcuts}
                onClick={onOpenShortcuts}
                className="studio-btn flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <div
          key="expanded"
          className="studio-sidebar-fade-in flex h-full min-h-0 w-full flex-col"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line-subtle px-3.5 py-3.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-accent-amber-border bg-accent-amber-soft text-accent-amber">
                <Disc3 className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span translate="no" className="text-sm font-semibold tracking-tight text-ink-primary">
                    Kabin
                  </span>
                  {!isSimple && (
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                        isRecording
                          ? "bg-studio-crimson-soft text-studio-crimson"
                          : "bg-studio-emerald-soft text-studio-emerald"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isRecording ? "bg-studio-crimson" : "bg-studio-emerald"
                        }`}
                      />
                      {isRecording ? messages.sidebar.statusRecording : messages.sidebar.statusReady}
                    </span>
                  )}
                </div>
                {!isSimple && (
                  <p className="truncate text-[11px] text-ink-muted">{messages.sidebar.subtitle}</p>
                )}
              </div>
            </div>

            {onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                aria-label={messages.sidebar.collapseSidebar}
                title={messages.sidebar.collapseSidebar}
                className="studio-btn flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink-primary"
              >
                <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <nav ref={expandedNavRef} aria-label={messages.sidebar.viewSelectAria} className="relative space-y-1 p-2.5">
            <SlidingThumb
              containerRef={expandedNavRef}
              activeKey={activeView}
              className="rounded-[10px] border border-line-subtle bg-surface-raised shadow-[var(--shadow-thumb)]"
            />

            <button
              type="button"
              data-segment-key="studio"
              disabled={navLocked}
              aria-current={activeView === "studio" ? "page" : undefined}
              title={lockedTitle}
              onClick={() => onSelectView("studio")}
              className={`studio-btn relative z-10 flex w-full items-center justify-between rounded-[10px] border border-transparent px-3 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
                activeView === "studio"
                  ? "text-ink-primary"
                  : "text-ink-secondary hover:bg-surface-card hover:text-ink-primary"
              }`}
            >
              <span className="flex items-center gap-2">
                <Mic
                  className={`h-3.5 w-3.5 ${activeView === "studio" ? "text-accent-amber" : "text-ink-muted"}`}
                  aria-hidden="true"
                />
                {messages.sidebar.studio}
              </span>
              {activeView === "studio" && (
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent-amber" />
              )}
            </button>

            <button
              ref={archiveNavButtonRef}
              type="button"
              data-segment-key="archive"
              disabled={navLocked}
              aria-current={activeView === "archive" ? "page" : undefined}
              title={lockedTitle}
              onClick={() => onSelectView("archive")}
              className={`studio-btn relative z-10 flex w-full items-center justify-between rounded-[10px] border border-transparent px-3 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
                activeView === "archive"
                  ? "text-ink-primary"
                  : "text-ink-secondary hover:bg-surface-card hover:text-ink-primary"
              }`}
            >
              <span className="flex items-center gap-2">
                <Sliders
                  className={`h-3.5 w-3.5 ${activeView === "archive" ? "text-accent-amber" : "text-ink-muted"}`}
                  aria-hidden="true"
                />
                {messages.sidebar.archive}
              </span>
              <span className="inline-flex items-center gap-1.5">
                {activeView === "archive" && (
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent-amber" />
                )}
                <span className="rounded bg-surface-card px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-secondary">
                  {sessions.length}
                </span>
              </span>
            </button>
          </nav>

          <div className="flex min-h-0 flex-1 flex-col border-t border-line-subtle">
            <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                {messages.sidebar.recentSessions}
              </span>
              {onTrashAllSessions && sessions.length > 0 && !navLocked && (
                <button
                  ref={clearAllTriggerRef}
                  type="button"
                  disabled={isClearingAll}
                  onClick={() => {
                    setConfirmTrashId(null);
                    setTrashError(null);
                    setIsConfirmClearAllOpen(true);
                  }}
                  title={messages.sidebar.clearAllSessionsTitle}
                  aria-label={messages.sidebar.clearAllSessionsAria}
                  className="studio-btn flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-studio-crimson-soft hover:text-studio-crimson disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {sessions.length > 0 && !isSimple && (
              <div className="space-y-2 px-2.5 pb-2.5">
                {isDetailed && (
                  <div className="space-y-1.5 rounded-lg bg-surface-input px-2.5 py-2 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-ink-muted">
                        <Clock className="h-3 w-3 text-accent-amber" aria-hidden="true" />
                        {messages.sidebar.last7Days}
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-ink-primary">
                        {t(messages.sidebar.weeklyPractice, {
                          duration: format.weeklyDuration(weeklySummary.weeklyDurationSec),
                        })}
                      </span>
                    </div>
                    {weeklySummary.totalCount > 0 && (
                      <div className="space-y-1">
                        <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-raised">
                          <span
                            style={{
                              width: `${weeklySummary.enTrPercent}%`,
                              backgroundColor: "var(--color-accent-amber)",
                            }}
                          />
                          <span
                            style={{
                              width: `${100 - weeklySummary.enTrPercent}%`,
                              backgroundColor: "var(--color-studio-emerald)",
                            }}
                          />
                        </div>
                        <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-ink-muted">
                          <span>
                            {messages.common.directions.enTr}: {weeklySummary.enTrCount}
                          </span>
                          {!weeklySummary.useWeeklyCounts && (
                            <span className="font-sans text-[9px] text-ink-muted">
                              {messages.sidebar.allTime}
                            </span>
                          )}
                          <span>
                            {messages.common.directions.trEn}: {weeklySummary.trEnCount}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="relative flex items-center">
                  <Search
                    className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-muted"
                    aria-hidden="true"
                  />
                  <label htmlFor="archive-search-input" className="sr-only">
                    {messages.sidebar.searchLabel}
                  </label>
                  <input
                    id="archive-search-input"
                    type="text"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder={messages.sidebar.searchPlaceholder}
                    className="studio-input w-full py-1.5 pl-8 pr-7 text-xs text-ink-primary placeholder:text-ink-muted"
                  />
                  {searchQuery.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      aria-label={messages.sidebar.clearSearch}
                      className="studio-btn absolute right-1 flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink-primary"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {isDetailed && (
                  <div
                    ref={langFilterRef}
                    role="group"
                    aria-label={messages.sidebar.langFilterAria}
                    className="relative grid grid-cols-3 gap-1 rounded-lg bg-surface-input p-0.5"
                  >
                    <SlidingThumb containerRef={langFilterRef} activeKey={langFilter} />
                    {(
                      [
                        { id: "all", label: messages.sidebar.filterAll },
                        { id: "en-tr", label: messages.common.directions.enTr },
                        { id: "tr-en", label: messages.common.directions.trEn },
                      ] as const
                    ).map((option) => {
                      const active = langFilter === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          data-segment-key={option.id}
                          aria-pressed={active}
                          onClick={() => setLangFilter(option.id)}
                          className={`studio-btn relative z-10 rounded-md px-1.5 py-1 text-[10px] font-medium ${
                            active
                              ? "text-ink-primary"
                              : "text-ink-muted hover:text-ink-primary"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {trashError && (
              <div
                role="alert"
                className="mx-2.5 mb-2 flex items-start justify-between gap-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-2.5 py-2 text-[11px] text-ink-primary"
              >
                <span className="leading-snug">{trashError}</span>
                <button
                  type="button"
                  onClick={() => setTrashError(null)}
                  aria-label={messages.sidebar.closeError}
                  className="studio-btn flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="studio-scrollbar flex-1 space-y-1.5 overflow-y-auto px-2.5 pb-3">
              {sessions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-line-subtle px-3 py-4 text-center">
                  <p className="text-xs leading-relaxed text-ink-muted">
                    {messages.sidebar.emptyArchive}
                  </p>
                </div>
              ) : isSimple ? (
                simpleSessions.map((session) => renderSessionCard(session, false))
              ) : groupedSessions.length === 0 ? (
                <div className="space-y-2 rounded-lg border border-dashed border-line-subtle px-3 py-4 text-center">
                  <p className="text-xs leading-relaxed text-ink-muted">
                    {messages.sidebar.emptySearch}
                  </p>
                  {hasActiveFilter && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery("");
                        setLangFilter("all");
                      }}
                      className="studio-btn rounded-lg border border-line-default bg-surface-raised px-2.5 py-1 text-[11px] font-medium text-ink-primary hover:border-line-strong"
                    >
                      {messages.sidebar.clearFilter}
                    </button>
                  )}
                </div>
              ) : (
                groupedSessions.map((group) => {
                  if (group.sessions.length === 1) {
                    return renderSessionCard(group.sessions[0], false);
                  }

                  const containsSelected =
                    activeView === "archive" &&
                    selectedSessionId !== null &&
                    group.sessions.some((item) => item.id === selectedSessionId);
                  const isSearchForcingOpen = effectiveSearchQuery.trim().length > 0;
                  const isExpanded = isSearchForcingOpen
                    ? true
                    : expandedGroups[group.key] !== undefined
                      ? expandedGroups[group.key]
                      : containsSelected;

                  return (
                    <div
                      key={group.key}
                      className={`rounded-[10px] border ${
                        containsSelected
                          ? "border-line-subtle border-l-2 border-l-accent-amber bg-surface-raised"
                          : "border-line-subtle bg-surface-card"
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isSearchForcingOpen}
                        onClick={() => {
                          if (!isSearchForcingOpen) {
                            toggleGroup(group.key, isExpanded);
                          }
                        }}
                        aria-expanded={isExpanded}
                        className="studio-btn flex w-full items-start gap-1.5 rounded-[10px] px-2.5 py-2 text-left hover:bg-surface-raised disabled:cursor-default disabled:hover:bg-transparent"
                      >
                        <span className="mt-0.5 shrink-0 text-ink-muted">
                          <ChevronRight
                            className={`studio-chevron h-3.5 w-3.5 ${isExpanded ? "rotate-90" : ""}`}
                            aria-hidden="true"
                          />
                        </span>
                        <div className="min-w-0 flex-1">
                          <span className="line-clamp-1 block text-xs font-medium text-ink-primary">
                            {group.title}
                          </span>
                          <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-ink-muted">
                            <span className="rounded bg-accent-amber-soft px-1.5 py-0.5 font-semibold tabular-nums text-accent-amber">
                              {tp(messages.sidebar.attemptsCount, group.sessions.length)}
                            </span>
                            <span>·</span>
                            <span>{formatLanguageShort(group.language)}</span>
                          </div>
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="space-y-1 rounded-b-[10px] border-t border-line-subtle bg-surface-card/50 p-1.5">
                          {group.sessions.map((session) => renderSessionCard(session, true))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="space-y-2 border-t border-line-subtle p-2.5">
            {isDetailed && cacheStats && (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-input px-2.5 py-1.5 text-[11px] text-ink-muted">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <HardDrive className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">{messages.sidebar.audioCache}</span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="font-mono tabular-nums text-ink-secondary">
                      {cacheStats.totalBytes === 0
                        ? "0 MB"
                        : format.bytes(cacheStats.totalBytes, true)}
                    </span>
                    {onClearCache && (
                      <button
                        type="button"
                        disabled={isClearingCache || navLocked || cacheStats.totalBytes === 0}
                        onClick={() => void handleSidebarClearCache()}
                        title={
                          isClearingCache
                            ? messages.sidebar.clearingCache
                            : messages.sidebar.clearCacheTitle
                        }
                        aria-label={messages.sidebar.clearCacheAria}
                        className="studio-btn flex h-5 w-5 items-center justify-center rounded text-ink-muted hover:bg-studio-crimson-soft hover:text-studio-crimson disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {isClearingCache ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
                {sidebarCacheError && (
                  <p
                    role="alert"
                    className="rounded-md border border-studio-crimson-border bg-studio-crimson-soft px-2 py-1 text-[10px] leading-snug text-ink-primary"
                  >
                    {sidebarCacheError}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-col gap-1">
              <button
                type="button"
                disabled={navLocked}
                title={lockedTitle}
                onClick={onOpenSettings}
                className="studio-btn flex w-full items-center justify-between gap-2 rounded-lg border border-transparent px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span className="flex items-center gap-2">
                  <Settings className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  {messages.sidebar.settings}
                </span>
                {isDetailed && (
                  <kbd className="studio-kbd shrink-0">{isApple ? "⌘," : "Ctrl+,"}</kbd>
                )}
              </button>

              {!isSimple && (
                <button
                  type="button"
                  disabled={navLocked}
                  title={lockedTitle}
                  onClick={onOpenShortcuts}
                  className="studio-btn flex w-full items-center justify-between gap-2 rounded-lg border border-transparent px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="flex items-center gap-2">
                    <Keyboard className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                    {messages.sidebar.shortcuts}
                  </span>
                  {isDetailed && <kbd className="studio-kbd shrink-0">?</kbd>}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {isConfirmClearAllOpen && (
        <div
          className="studio-backdrop-enter fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "var(--color-surface-overlay)" }}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="clear-all-sessions-dialog-title"
          aria-describedby="clear-all-sessions-dialog-desc"
          onClick={() => {
            if (!isClearingAll) {
              setIsConfirmClearAllOpen(false);
              clearAllTriggerRef.current?.focus();
            }
          }}
        >
          <div
            className="studio-modal-enter origin-center w-full max-w-sm space-y-4 border border-line-default bg-surface-card p-5"
            style={{ borderRadius: "var(--radius-panel)", boxShadow: "var(--shadow-modal)" }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h2
                id="clear-all-sessions-dialog-title"
                className="text-sm font-semibold text-ink-primary"
              >
                {messages.sidebar.clearAllConfirmTitle}
              </h2>
              <p
                id="clear-all-sessions-dialog-desc"
                className="text-xs leading-relaxed text-ink-secondary"
              >
                {t(messages.sidebar.clearAllConfirmDesc, { count: sessions.length })}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                ref={cancelClearAllButtonRef}
                type="button"
                disabled={isClearingAll}
                onClick={() => {
                  setIsConfirmClearAllOpen(false);
                  clearAllTriggerRef.current?.focus();
                }}
                className="studio-btn rounded-[10px] border border-line-default bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-strong disabled:opacity-45"
              >
                {messages.sidebar.trashCancel}
              </button>
              <button
                type="button"
                disabled={isClearingAll}
                onClick={() => void handleConfirmClearAll()}
                className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-studio-crimson-border bg-studio-crimson-fill px-3.5 py-2 text-xs font-semibold text-ink-on-crimson hover:bg-studio-crimson-fill-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isClearingAll ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {isClearingAll
                  ? messages.sidebar.clearAllClearing
                  : messages.sidebar.clearAllConfirmAction}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
