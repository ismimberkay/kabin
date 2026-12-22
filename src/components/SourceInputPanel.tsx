import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, MutableRefObject, ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpenText,
  CheckCircle2,
  ChevronDown,
  Clock,
  Database,
  Eye,
  EyeOff,
  FileAudio,
  FileText,
  Loader2,
  Play,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import type { TextDiffChange } from "../audio/textDiff";
import { interpolate, useI18n } from "../i18n";
import type { PluralEntry } from "../i18n";
import { isTauriRuntime, pickSourceFile, readSourceFile } from "../lib/tauriApi";
import { SAMPLE_SPEECHES, SPEED_PRESETS } from "../types/app";
import type {
  LanguageDirection,
  SampleSpeech,
  SpeedLevel,
  TtsEngine,
  TtsProgressEvent,
  UiMode,
} from "../types/app";

export interface PreparedSummary {
  fromCache: boolean;
  engineUsed: string;
  durationSec: number;
  fallbackNotice: string | null;
}

export interface PolishFeedback {
  mode: "gemini" | "local";
  notice: string | null;
  unchanged?: boolean;
}

interface ActiveChangePopover {
  changeId: string;
  left: number;
  top: number;
  placement: "above" | "below";
}

interface ClearedTextSnapshot {
  title: string;
  text: string;
}

export interface SourceInputPanelProps {
  title: string;
  text: string;
  language?: LanguageDirection;
  speed: SpeedLevel;
  hasGeminiApiKey: boolean;
  onTitleChange: (title: string) => void;
  onTextChange: (text: string) => void;
  onFileTextLoaded?: (text: string, title: string) => void;
  onLoadSampleSpeech: () => void;
  onPolishSpeech: () => void;
  isPolishing: boolean;
  canUndoPolish: boolean;
  onUndoPolish: () => void;
  inlineChanges: TextDiffChange[];
  onRevertSingleChange: (changeId: string) => void;
  polishFeedback: PolishFeedback | null;
  polishError: string | null;
  onPrepareSpeech: () => void;
  onStartPractice: () => void;
  onOpenApiTutorial: () => void;
  isPreparingTts: boolean;
  isStartingPractice?: boolean;
  engine?: TtsEngine;
  ttsProgress?: TtsProgressEvent | null;
  isLoadingFile?: boolean;
  isLoadingExternalAudio?: boolean;
  onLoadFile?: () => Promise<boolean>;
  isModalOpen?: boolean;
  prepareError: string | null;
  preparedSummary: PreparedSummary | null;
  filePickerTriggerRef?: MutableRefObject<(() => void) | null>;
  disabled?: boolean;
  onPickExternalAudio?: () => void;
  externalAudioName?: string | null;
  onClearExternalAudio?: () => void;
  onExternalAudioFileSelected?: (file: File) => void;
  blindMode?: boolean;
  onToggleBlindMode?: (next: boolean) => void;
  onSelectSampleSpeech?: (sample: { title: string; text: string; language: LanguageDirection }) => void;
  uiMode?: UiMode;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

function countParagraphs(text: string): number {
  return text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean).length;
}

function formatDurationClock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function SourceInputPanel({
  title,
  text,
  language = "en-tr",
  speed,
  hasGeminiApiKey,
  onTitleChange,
  onTextChange,
  onFileTextLoaded,
  onLoadSampleSpeech,
  onPolishSpeech,
  isPolishing,
  canUndoPolish,
  onUndoPolish,
  inlineChanges,
  onRevertSingleChange,
  polishFeedback,
  polishError,
  onPrepareSpeech,
  onStartPractice,
  onOpenApiTutorial,
  isPreparingTts,
  isStartingPractice = false,
  engine,
  ttsProgress = null,
  isLoadingFile: isLoadingFileProp,
  isLoadingExternalAudio = false,
  onLoadFile,
  isModalOpen = false,
  prepareError,
  preparedSummary,
  filePickerTriggerRef,
  disabled = false,
  onPickExternalAudio,
  externalAudioName,
  onClearExternalAudio,
  onExternalAudioFileSelected,
  blindMode,
  onToggleBlindMode,
  onSelectSampleSpeech,
  uiMode = "detailed",
}: SourceInputPanelProps) {
  const { messages, tp, format } = useI18n();
  const isSimple = uiMode === "simple";
  const isDetailed = uiMode === "detailed";
  const [localIsLoadingFile, setLocalIsLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [prepareElapsedSec, setPrepareElapsedSec] = useState(0);
  const isSynthesizing = isPreparingTts || isStartingPractice;

  useEffect(() => {
    if (!isSynthesizing) {
      setPrepareElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setPrepareElapsedSec(0);
    const timer = window.setInterval(() => {
      setPrepareElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isSynthesizing]);

  const preparingLabel = useMemo(() => {
    if (ttsProgress && ttsProgress.totalChunks > 1) {
      const current = Math.min(ttsProgress.completedChunks + 1, ttsProgress.totalChunks);
      if (prepareElapsedSec >= 1) {
        return interpolate(messages.source.preparingChunkElapsed, {
          current,
          total: ttsProgress.totalChunks,
          seconds: prepareElapsedSec,
        });
      }
      return interpolate(messages.source.preparingChunk, {
        current,
        total: ttsProgress.totalChunks,
      });
    }
    if (prepareElapsedSec >= 1) {
      return interpolate(messages.source.preparingAudioElapsed, { seconds: prepareElapsedSec });
    }
    return messages.source.preparingAudio;
  }, [
    messages.source.preparingAudio,
    messages.source.preparingAudioElapsed,
    messages.source.preparingChunk,
    messages.source.preparingChunkElapsed,
    prepareElapsedSec,
    ttsProgress,
  ]);

  const showEdgeSlowHint =
    isSynthesizing &&
    prepareElapsedSec >= 3 &&
    (engine === "edge" || ttsProgress?.engine === "edge");
  const [activePopover, setActivePopover] = useState<ActiveChangePopover | null>(null);
  const [localBlindMode, setLocalBlindMode] = useState(false);
  const [localExternalAudioName, setLocalExternalAudioName] = useState<string | null>(null);
  const [clearedSnapshot, setClearedSnapshot] = useState<ClearedTextSnapshot | null>(null);
  const [isSampleMenuOpen, setIsSampleMenuOpen] = useState(false);

  const editorWrapperRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const sampleMenuRef = useRef<HTMLDivElement | null>(null);
  const sampleMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const sampleMenuContentRef = useRef<HTMLDivElement | null>(null);
  const sampleMenuOpenFocusEdgeRef = useRef<"first" | "last">("first");
  const externalAudioInputRef = useRef<HTMLInputElement | null>(null);
  const clearUndoTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const blindDropReqIdRef = useRef(0);

  const isLoadingFile = isLoadingFileProp ?? localIsLoadingFile;
  const disabledRef = useRef(disabled || isPolishing || isLoadingExternalAudio);
  disabledRef.current = disabled || isPolishing || isLoadingExternalAudio;

  const effectiveBlindMode = isSimple
    ? false
    : blindMode !== undefined
      ? blindMode
      : localBlindMode;
  const activeExternalAudioName =
    externalAudioName !== undefined ? externalAudioName : localExternalAudioName;

  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const openShortcut = isApple ? "⌘O" : "Ctrl+O";
  const prepareShortcut = isApple ? "⌘Enter" : "Ctrl+Enter";
  const startShortcut = isApple ? "⌘⇧Enter" : "Ctrl+Shift+Enter";

  const preset = SPEED_PRESETS.find((item) => item.id === speed) ?? SPEED_PRESETS[1];
  const wordCount = countWords(text);
  const paragraphCount = countParagraphs(text);

  const formatEngineLabel = (engineId: string): string => {
    const normalized = engineId.trim().toLowerCase();
    if (normalized === "external") {
      return messages.common.engines.external;
    }
    if (normalized === "gemini-lite" || normalized.includes("flash-lite")) {
      return messages.common.engines.geminiLite;
    }
    if (normalized === "gemini-flash" || normalized.includes("gemini")) {
      return messages.common.engines.geminiFlash;
    }
    if (normalized === "edge" || normalized.includes("edge")) {
      return messages.common.engines.edge;
    }
    return engineId;
  };

  const getLocalizedSampleTitle = (sample: SampleSpeech): string => {
    if (sample.id && Object.prototype.hasOwnProperty.call(messages.samples.byId, sample.id)) {
      return messages.samples.byId[sample.id as keyof typeof messages.samples.byId].title;
    }
    return sample.title;
  };

  const splitPluralCount = (entry: PluralEntry, count: number) => {
    const full = tp(entry, count);
    const token = String(count);
    const index = full.indexOf(token);
    if (index < 0) {
      return { before: "", after: full };
    }
    return {
      before: full.slice(0, index),
      after: full.slice(index + token.length),
    };
  };

  const wordCountParts = splitPluralCount(messages.source.wordCount, wordCount);
  const paragraphCountParts = splitPluralCount(messages.source.paragraphCount, paragraphCount);
  const hasText = text.trim().length > 0;
  const hasExternalAudio = Boolean(activeExternalAudioName && activeExternalAudioName.trim().length > 0);
  const canPrepare =
    hasText &&
    !isPreparingTts &&
    !isPolishing &&
    !isLoadingFile &&
    !isLoadingExternalAudio &&
    !disabled;
  const canStartPractice =
    (hasText || hasExternalAudio) &&
    !isPreparingTts &&
    !isPolishing &&
    !isLoadingFile &&
    !isLoadingExternalAudio &&
    !disabled;
  const canPolish =
    hasText &&
    !isPolishing &&
    !isPreparingTts &&
    !isLoadingFile &&
    !isLoadingExternalAudio &&
    !disabled;
  const hasInlineUndoBar = Boolean(polishFeedback && !polishFeedback.unchanged && canUndoPolish);

  const sortedSamples = useMemo(() => {
    return [...SAMPLE_SPEECHES].sort((a, b) => {
      if (a.language === language && b.language !== language) {
        return -1;
      }
      if (b.language === language && a.language !== language) {
        return 1;
      }
      return 0;
    });
  }, [language]);

  const activeChange = useMemo(
    () =>
      activePopover
        ? inlineChanges.find((item) => item.id === activePopover.changeId) ?? null
        : null,
    [activePopover, inlineChanges],
  );

  useEffect(() => {
    if (activePopover && !activeChange) {
      setActivePopover(null);
    }
  }, [activeChange, activePopover]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (clearUndoTimerRef.current !== null) {
        window.clearTimeout(clearUndoTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (disabled || isModalOpen) {
      setIsSampleMenuOpen(false);
      setActivePopover(null);
    }
    if (disabled) {
      blindDropReqIdRef.current += 1;
    }
  }, [disabled, isModalOpen]);

  useEffect(() => {
    if (!isSampleMenuOpen || isModalOpen) {
      return;
    }

    const focusEdge = sampleMenuOpenFocusEdgeRef.current;
    sampleMenuOpenFocusEdgeRef.current = "first";
    const rafId = window.requestAnimationFrame(() => {
      const items = Array.from(
        sampleMenuContentRef.current?.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not([disabled])',
        ) ?? [],
      );
      const targetItem = focusEdge === "last" ? items[items.length - 1] : items[0];
      targetItem?.focus();
    });

    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setIsSampleMenuOpen(false);
        window.requestAnimationFrame(() => {
          sampleMenuTriggerRef.current?.focus();
        });
      }
    };

    const handleOutsideMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (sampleMenuRef.current?.contains(target)) {
        return;
      }
      setIsSampleMenuOpen(false);
    };

    window.addEventListener("keydown", handleWindowKeyDown, true);
    window.addEventListener("mousedown", handleOutsideMouseDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", handleWindowKeyDown, true);
      window.removeEventListener("mousedown", handleOutsideMouseDown);
    };
  }, [isModalOpen, isSampleMenuOpen]);

  useEffect(() => {
    if (!activePopover || isModalOpen) {
      return;
    }

    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setActivePopover(null);
        window.requestAnimationFrame(() => {
          textareaRef.current?.focus();
        });
      }
    };

    const handleOutsideMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        popoverRef.current?.contains(target) ||
        editorWrapperRef.current?.contains(target)
      ) {
        return;
      }
      setActivePopover(null);
    };

    window.addEventListener("keydown", handleWindowKeyDown, true);
    window.addEventListener("mousedown", handleOutsideMouseDown);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown, true);
      window.removeEventListener("mousedown", handleOutsideMouseDown);
    };
  }, [activePopover, isModalOpen]);

  const dismissClearedUndo = useCallback(() => {
    if (clearUndoTimerRef.current !== null) {
      window.clearTimeout(clearUndoTimerRef.current);
      clearUndoTimerRef.current = null;
    }
    setClearedSnapshot(null);
  }, []);

  const syncBackdropScroll = useCallback(() => {
    const textarea = textareaRef.current;
    const backdrop = backdropRef.current;
    if (textarea && backdrop) {
      backdrop.scrollTop = textarea.scrollTop;
      backdrop.scrollLeft = textarea.scrollLeft;
    }
  }, []);

  useLayoutEffect(() => {
    if (inlineChanges.length > 0) {
      syncBackdropScroll();
    }
  }, [inlineChanges, syncBackdropScroll]);

  useEffect(() => {
    if (isSimple) {
      setActivePopover(null);
    }
  }, [isSimple]);

  const inspectCaretForChange = useCallback(() => {
    const textarea = textareaRef.current;
    const wrapper = editorWrapperRef.current;
    const backdrop = backdropRef.current;
    if (isSimple || !textarea || !wrapper || !backdrop || inlineChanges.length === 0) {
      setActivePopover(null);
      return;
    }

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start !== end) {
      setActivePopover(null);
      return;
    }

    const matched = inlineChanges.find((item) => start >= item.start && start <= item.end);
    if (!matched) {
      setActivePopover(null);
      return;
    }

    syncBackdropScroll();

    const mark = Array.from(backdrop.querySelectorAll<HTMLElement>("mark[data-change-id]")).find(
      (node) => node.dataset.changeId === matched.id,
    );
    if (!mark) {
      setActivePopover(null);
      return;
    }

    const wrapperRect = wrapper.getBoundingClientRect();
    const markRect = mark.getBoundingClientRect();
    const popoverWidth = 264;
    const rawLeft = markRect.left - wrapperRect.left + markRect.width / 2 - popoverWidth / 2;
    const maxLeft = Math.max(8, wrapperRect.width - popoverWidth - 8);
    const clampedLeft = Math.max(8, Math.min(maxLeft, rawLeft));

    const relativeTop = markRect.top - wrapperRect.top;
    const relativeBottom = markRect.bottom - wrapperRect.top;
    const placement: "above" | "below" = relativeTop >= 112 ? "above" : "below";

    setActivePopover({
      changeId: matched.id,
      left: clampedLeft,
      top: placement === "above" ? relativeTop - 8 : relativeBottom + 8,
      placement,
    });
  }, [inlineChanges, isSimple, syncBackdropScroll]);

  const backdropNodes = useMemo<ReactNode[]>(() => {
    if (inlineChanges.length === 0) {
      return [];
    }

    const nodes: ReactNode[] = [];
    let cursor = 0;

    for (const change of inlineChanges) {
      if (change.start < cursor || change.end > text.length || change.end <= change.start) {
        continue;
      }
      if (change.start > cursor) {
        nodes.push(
          <span key={`plain-${cursor}`} className="text-transparent">
            {text.slice(cursor, change.start)}
          </span>,
        );
      }
      const isSelected = activePopover?.changeId === change.id;
      nodes.push(
        <mark
          key={change.id}
          data-change-id={change.id}
          className={isSelected ? "studio-diff-mark-active" : "studio-diff-mark"}
        >
          {text.slice(change.start, change.end)}
        </mark>,
      );
      cursor = change.end;
    }

    if (cursor < text.length) {
      nodes.push(
        <span key={`plain-tail-${cursor}`} className="text-transparent">
          {text.slice(cursor)}
        </span>,
      );
    }

    if (text.endsWith("\n")) {
      nodes.push(
        <span key="trailing-newline-spacer" className="text-transparent">
          {" "}
        </span>,
      );
    }

    return nodes;
  }, [activePopover?.changeId, inlineChanges, text]);

  const handleLoadFile = useCallback(async () => {
    if (disabled || isLoadingFile || isLoadingExternalAudio) {
      return;
    }
    setFileError(null);
    blindDropReqIdRef.current += 1;
    if (onLoadFile) {
      try {
        const loaded = await onLoadFile();
        if (loaded && isMountedRef.current) {
          setActivePopover(null);
          dismissClearedUndo();
        }
      } catch (err) {
        if (isMountedRef.current) {
          setFileError(
            err instanceof Error
              ? format.backendMessage(err.message)
              : messages.source.errors.fileReadFailed,
          );
        }
      }
      return;
    }
    setLocalIsLoadingFile(true);
    try {
      const path = await pickSourceFile();
      if (!path || !isMountedRef.current) {
        return;
      }
      const doc = await readSourceFile(path);
      if (!isMountedRef.current) {
        return;
      }
      setActivePopover(null);
      dismissClearedUndo();
      if (onFileTextLoaded) {
        onFileTextLoaded(doc.text, doc.title.trim());
      } else {
        onTextChange(doc.text);
        if (doc.title.trim()) {
          onTitleChange(doc.title.trim());
        }
      }
    } catch (err) {
      if (isMountedRef.current) {
        setFileError(
          err instanceof Error
            ? format.backendMessage(err.message)
            : messages.source.errors.fileReadFailed,
        );
      }
    } finally {
      if (isMountedRef.current) {
        setLocalIsLoadingFile(false);
      }
    }
  }, [
    disabled,
    dismissClearedUndo,
    format,
    isLoadingExternalAudio,
    isLoadingFile,
    messages.source.errors.fileReadFailed,
    onFileTextLoaded,
    onLoadFile,
    onTextChange,
    onTitleChange,
  ]);

  useEffect(() => {
    if (!filePickerTriggerRef) {
      return;
    }
    filePickerTriggerRef.current = () => {
      void handleLoadFile();
    };
    return () => {
      filePickerTriggerRef.current = null;
    };
  }, [filePickerTriggerRef, handleLoadFile]);

  const handleToggleBlindMode = () => {
    const next = !effectiveBlindMode;
    if (blindMode === undefined) {
      setLocalBlindMode(next);
    }
    setActivePopover(null);
    onToggleBlindMode?.(next);
  };

  const handleTriggerExternalAudio = () => {
    if (disabled || isPolishing || isLoadingExternalAudio || isLoadingFile) {
      return;
    }
    blindDropReqIdRef.current += 1;
    if (onPickExternalAudio) {
      onPickExternalAudio();
      return;
    }
    externalAudioInputRef.current?.click();
  };

  const handleLocalAudioFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || disabled || isPolishing || isLoadingExternalAudio) {
      return;
    }
    setFileError(null);
    if (!onExternalAudioFileSelected) {
      setLocalExternalAudioName(file.name);
    }
    onExternalAudioFileSelected?.(file);
  };

  const handleClearAudio = () => {
    if (disabled || isLoadingExternalAudio) {
      return;
    }
    setLocalExternalAudioName(null);
    onClearExternalAudio?.();
  };

  const handleClearTextWithUndo = () => {
    blindDropReqIdRef.current += 1;
    setActivePopover(null);
    setFileError(null);
    setClearedSnapshot({ title, text });
    onTextChange("");
    onTitleChange("");
    if (clearUndoTimerRef.current !== null) {
      window.clearTimeout(clearUndoTimerRef.current);
    }
    clearUndoTimerRef.current = window.setTimeout(() => {
      setClearedSnapshot(null);
      clearUndoTimerRef.current = null;
    }, 8000);
  };

  const handleRestoreClearedText = () => {
    if (!clearedSnapshot) {
      return;
    }
    const snapshot = clearedSnapshot;
    dismissClearedUndo();
    if (onFileTextLoaded) {
      onFileTextLoaded(snapshot.text, snapshot.title);
    } else {
      onTitleChange(snapshot.title);
      onTextChange(snapshot.text);
    }
  };

  const handlePickExtendedSample = (sample: SampleSpeech) => {
    blindDropReqIdRef.current += 1;
    setIsSampleMenuOpen(false);
    setFileError(null);
    setActivePopover(null);
    dismissClearedUndo();
    const localizedTitle = getLocalizedSampleTitle(sample);
    if (onSelectSampleSpeech) {
      onSelectSampleSpeech({
        title: localizedTitle,
        text: sample.text,
        language: sample.language,
      });
    } else if (onFileTextLoaded) {
      onFileTextLoaded(sample.text, localizedTitle);
    } else {
      onTitleChange(localizedTitle);
      onTextChange(sample.text);
    }
  };

  const handleSampleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    const items = Array.from(
      sampleMenuContentRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not([disabled])',
      ) ?? [],
    );
    if (items.length === 0) {
      return;
    }
    const currentIndex = items.indexOf(event.target as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[currentIndex < 0 ? 0 : (currentIndex + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[currentIndex <= 0 ? items.length - 1 : currentIndex - 1]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Tab") {
      setIsSampleMenuOpen(false);
    }
  };

  const handleBlindPasteFromClipboard = async () => {
    if (disabled || isPolishing) {
      return;
    }
    setFileError(null);
    try {
      const clipText = await navigator.clipboard?.readText();
      if (clipText && clipText.trim().length > 0) {
        if (clearedSnapshot) {
          dismissClearedUndo();
        }
        onTextChange(clipText);
      } else {
        setFileError(messages.source.errors.clipboardEmpty);
      }
    } catch {
      setFileError(messages.source.errors.clipboardDenied);
    }
  };

  return (
    <section className="studio-card flex h-full flex-col overflow-visible" aria-labelledby="source-panel-heading">
      <input
        ref={externalAudioInputRef}
        type="file"
        accept=".mp3,.wav,.m4a,.ogg,.flac,audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/flac"
        onChange={handleLocalAudioFileChange}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
            <FileText className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 id="source-panel-heading" className="text-sm font-semibold text-ink-primary">
              {messages.source.heading}
            </h2>
            {isDetailed && (
              <p className="text-[11px] text-ink-muted">{messages.source.formatsHint}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleLoadFile()}
            disabled={disabled || isLoadingFile || isLoadingExternalAudio || isPolishing}
            className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-line-subtle bg-surface-raised/60 px-2.5 py-1.5 text-xs font-medium text-ink-primary hover:border-line-default hover:bg-surface-raised disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            <span>{isLoadingFile ? messages.source.uploadingFile : messages.source.uploadFile}</span>
            {!isSimple && <kbd className="studio-kbd hidden xl:inline-flex">{openShortcut}</kbd>}
          </button>

          {!isSimple && (
            <button
              type="button"
              onClick={handleTriggerExternalAudio}
              disabled={disabled || isPolishing || isLoadingExternalAudio || isLoadingFile}
              title={messages.source.audioFileTitle}
              className={`studio-btn inline-flex items-center gap-1.5 rounded-[10px] border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 ${
                hasExternalAudio
                  ? "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald"
                  : "border-line-subtle bg-surface-raised/60 text-ink-primary hover:border-line-default hover:bg-surface-raised"
              }`}
            >
              {isLoadingExternalAudio ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-amber" aria-hidden="true" />
              ) : (
                <FileAudio className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {isLoadingExternalAudio ? messages.source.loadingAudioFile : messages.source.audioFile}
              </span>
            </button>
          )}

          {!isSimple && (
            <button
              type="button"
              onClick={handleToggleBlindMode}
              disabled={disabled}
              aria-pressed={effectiveBlindMode}
              title={messages.source.blindModeTitle}
              className={`studio-btn inline-flex items-center gap-1.5 rounded-[10px] border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 ${
                effectiveBlindMode
                  ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                  : "border-line-subtle bg-surface-raised/60 text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary"
              }`}
            >
              {effectiveBlindMode ? (
                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{messages.source.blindMode}</span>
            </button>
          )}

          {!isSimple && (
            <button
              type="button"
              onClick={() => {
                setActivePopover(null);
                onPolishSpeech();
              }}
              disabled={!canPolish}
              title={messages.source.polishTitle}
              className="studio-btn inline-flex items-center gap-1.5 rounded-[10px] border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1.5 text-xs font-medium text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isPolishing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isPolishing ? messages.source.polishing : messages.source.polish}</span>
            </button>
          )}

          {!isSimple && canUndoPolish && !hasInlineUndoBar && (
            <button
              type="button"
              onClick={() => {
                setActivePopover(null);
                onUndoPolish();
              }}
              disabled={disabled || isPolishing}
              className="studio-btn inline-flex items-center gap-1 rounded-[10px] border border-line-subtle bg-surface-raised/60 px-2.5 py-1.5 text-xs font-medium text-ink-primary hover:border-line-default hover:bg-surface-raised disabled:opacity-50"
            >
              <Undo2 className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
              <span>{messages.source.undo}</span>
            </button>
          )}

          {hasText && (
            <button
              type="button"
              onClick={handleClearTextWithUndo}
              disabled={disabled || isPolishing}
              aria-label={messages.source.deleteTextAria}
              title={messages.source.deleteTextTitle}
              className="studio-btn inline-flex h-[30px] w-[30px] items-center justify-center rounded-[10px] border border-line-subtle text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-4">
        {isLoadingExternalAudio && !hasExternalAudio && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
          >
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent-amber" aria-hidden="true" />
            <span className="font-medium">{messages.source.preparingExternalAudio}</span>
          </div>
        )}

        {hasExternalAudio && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-studio-emerald-border bg-studio-emerald-soft px-3 py-2 text-xs text-ink-primary"
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <FileAudio className="h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
              <span className="truncate font-medium">
                {messages.source.externalAudioLoaded}{" "}
                <strong className="font-mono">{activeExternalAudioName}</strong>
              </span>
            </span>
            <button
              type="button"
              onClick={handleClearAudio}
              disabled={disabled || isLoadingExternalAudio}
              aria-label={messages.source.removeExternalAudioAria}
              className="studio-btn inline-flex items-center gap-1 rounded-md border border-studio-emerald-border bg-surface-card px-2 py-0.5 text-[11px] font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              {messages.common.remove}
            </button>
          </div>
        )}

        {clearedSnapshot && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
          >
            <span>{messages.source.textClearedToast}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleRestoreClearedText}
                disabled={disabled || isPolishing}
                className="studio-btn inline-flex items-center gap-1 rounded-md bg-accent-amber px-2.5 py-1 text-[11px] font-semibold text-ink-on-accent hover:bg-accent-amber-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Undo2 className="h-3 w-3" aria-hidden="true" />
                {messages.source.undo}
              </button>
              <button
                type="button"
                onClick={dismissClearedUndo}
                aria-label={messages.source.dismissNoticeAria}
                className="studio-btn flex h-6 w-6 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {fileError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
            <span>{format.backendMessage(fileError)}</span>
          </div>
        )}

        {!isSimple && polishError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
            <span>{format.backendMessage(polishError)}</span>
          </div>
        )}

        {!isSimple && polishFeedback?.unchanged && (
          <div
            role="status"
            className="flex items-center gap-1.5 rounded-lg border border-line-subtle bg-surface-input px-3 py-2 text-xs text-ink-secondary"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
            <span>{messages.source.polishUnchanged}</span>
          </div>
        )}

        {!isSimple && polishFeedback && !polishFeedback.unchanged && polishFeedback.mode === "gemini" && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-studio-emerald-border bg-studio-emerald-soft px-3 py-2 text-xs text-ink-primary"
          >
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
              <span>
                {inlineChanges.length > 0
                  ? tp(messages.source.polishChangesHighlighted, inlineChanges.length)
                  : messages.source.polishFormatCleaned}
              </span>
            </span>
            {canUndoPolish && (
              <button
                type="button"
                disabled={disabled || isPolishing}
                onClick={() => {
                  setActivePopover(null);
                  onUndoPolish();
                }}
                className="studio-btn inline-flex items-center gap-1 rounded border border-studio-emerald-border bg-studio-emerald-soft px-2 py-0.5 text-[11px] font-semibold text-studio-emerald hover:bg-studio-emerald-soft-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Undo2 className="h-3 w-3" aria-hidden="true" />
                {messages.source.undoAll}
              </button>
            )}
          </div>
        )}

        {!isSimple && polishFeedback && !polishFeedback.unchanged && polishFeedback.mode === "local" && (
          <div
            role="status"
            className="space-y-1.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
              <div className="space-y-1 leading-relaxed">
                {inlineChanges.length === 0 ? (
                  <p className="font-medium text-ink-primary">
                    {messages.source.polishFormatCleaned}
                  </p>
                ) : null}
                <p className={inlineChanges.length === 0 ? "text-[11px] text-ink-secondary" : ""}>
                  {polishFeedback.notice
                    ? format.backendMessage(polishFeedback.notice)
                    : messages.app.keylessPolishNotice}
                  {inlineChanges.length > 0
                    ? tp(messages.source.polishLocalChangesSuffix, inlineChanges.length)
                    : ""}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pl-5">
              <button
                type="button"
                onClick={onOpenApiTutorial}
                className="studio-btn inline-flex items-center gap-1 text-[11px] font-semibold text-accent-amber underline-offset-2 hover:underline"
              >
                <span>{messages.source.addGeminiKeyCta}</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
              {canUndoPolish && (
                <button
                  type="button"
                  disabled={disabled || isPolishing}
                  onClick={() => {
                    setActivePopover(null);
                    onUndoPolish();
                  }}
                  className="studio-btn inline-flex items-center gap-1 rounded border border-accent-amber-border bg-accent-amber-soft px-2 py-0.5 text-[11px] font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Undo2 className="h-3 w-3" aria-hidden="true" />
                  {messages.source.undoAll}
                </button>
              )}
            </div>
          </div>
        )}

        <div
          className={`flex flex-wrap items-center gap-2 ${isSimple ? "justify-end" : ""}`}
        >
          {!isSimple && (
            <>
              <label htmlFor="source-title-input" className="sr-only">
                {messages.source.titleLabel}
              </label>
              <input
                id="source-title-input"
                type="text"
                value={title}
                onChange={(event) => onTitleChange(event.target.value)}
                disabled={disabled}
                placeholder={messages.source.titlePlaceholder}
                className="studio-input min-w-0 flex-1 px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted disabled:opacity-60"
              />
            </>
          )}

          <div
            ref={sampleMenuRef}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setIsSampleMenuOpen(false);
              }
            }}
            className="relative shrink-0"
          >
            <button
              ref={sampleMenuTriggerRef}
              type="button"
              onClick={() => {
                sampleMenuOpenFocusEdgeRef.current = "first";
                setIsSampleMenuOpen((prev) => !prev);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) {
                  return;
                }
                if (disabled || isPolishing) {
                  return;
                }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  sampleMenuOpenFocusEdgeRef.current = event.key === "ArrowUp" ? "last" : "first";
                  setIsSampleMenuOpen(true);
                }
              }}
              disabled={disabled || isPolishing}
              aria-haspopup="menu"
              aria-expanded={isSampleMenuOpen}
              aria-controls="sample-speech-menu"
              className="studio-btn inline-flex shrink-0 items-center gap-1.5 rounded-[10px] border border-line-subtle bg-surface-input px-2.5 py-2 text-xs font-medium text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:opacity-50"
            >
              <BookOpenText className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
              <span>{messages.source.sampleSpeeches}</span>
              <ChevronDown
                className={`studio-chevron h-3.5 w-3.5 ${isSampleMenuOpen ? "rotate-180" : ""}`}
                aria-hidden="true"
              />
            </button>

            {isSampleMenuOpen && (
              <div
                ref={sampleMenuContentRef}
                id="sample-speech-menu"
                role="menu"
                aria-label={messages.source.sampleMenuAria}
                onKeyDown={handleSampleMenuKeyDown}
                className="studio-tooltip-panel studio-popover-enter studio-scrollbar origin-top-right absolute right-0 top-full z-40 mt-1.5 max-h-[60dvh] w-[min(310px,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-line-default bg-surface-card p-1.5 text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    blindDropReqIdRef.current += 1;
                    setIsSampleMenuOpen(false);
                    setFileError(null);
                    setActivePopover(null);
                    dismissClearedUndo();
                    onLoadSampleSpeech();
                  }}
                  className="studio-btn flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-surface-raised"
                >
                  <div className="min-w-0">
                    <span className="block font-semibold text-ink-primary">
                      {messages.source.warmupTitle}
                    </span>
                    <span className="block text-[11px] text-ink-muted">
                      {language === "tr-en"
                        ? messages.source.warmupSubtitleTr
                        : messages.source.warmupSubtitleEn}
                    </span>
                  </div>
                  <span className="shrink-0 rounded bg-accent-amber-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent-amber">
                    {format.approxMinutes(1)}
                  </span>
                </button>

                <div className="my-1 border-t border-line-subtle" />

                <p className="px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                  {messages.source.conferenceSamplesHeading}
                </p>

                <div className="space-y-0.5">
                  {sortedSamples.map((sample) => (
                    <button
                      key={sample.id ?? sample.title}
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      onClick={() => handlePickExtendedSample(sample)}
                      className="studio-btn flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-surface-raised"
                    >
                      <div className="min-w-0">
                        <span className="line-clamp-1 block font-medium text-ink-primary">
                          {getLocalizedSampleTitle(sample)}
                        </span>
                        <span className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-[10px] text-ink-muted">
                          <span>
                            {sample.language === "tr-en"
                              ? messages.common.directions.trEn
                              : messages.common.directions.enTr}
                          </span>
                          <span>·</span>
                          <span>{tp(messages.source.wordCount, countWords(sample.text))}</span>
                        </span>
                      </div>
                      <span className="shrink-0 rounded bg-surface-raised/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-secondary">
                        {format.approxMinutes(sample.estimatedMinutes ?? 4)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {effectiveBlindMode && !hasText ? (
          <div
            tabIndex={0}
            role="region"
            aria-label={messages.source.blindEmptyRegionAria}
            onPaste={(event) => {
              if (disabled || isPolishing) {
                return;
              }
              const pasted = event.clipboardData.getData("text");
              if (pasted.trim().length > 0) {
                event.preventDefault();
                setFileError(null);
                if (clearedSnapshot) {
                  dismissClearedUndo();
                }
                onTextChange(pasted);
              }
            }}
            onDragOver={(event) => {
              event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (disabled || isPolishing || isLoadingExternalAudio) {
                return;
              }
              const droppedText = event.dataTransfer.getData("text/plain");
              if (droppedText.trim().length > 0) {
                setFileError(null);
                if (clearedSnapshot) {
                  dismissClearedUndo();
                }
                onTextChange(droppedText);
                return;
              }
              const file = event.dataTransfer.files?.[0];
              if (!file) {
                return;
              }
              if (/\.(mp3|wav|m4a|ogg|flac)$/i.test(file.name)) {
                if (isTauriRuntime()) {
                  setFileError(messages.source.errors.dropAudioDesktop);
                  return;
                }
                setFileError(null);
                if (!onExternalAudioFileSelected) {
                  setLocalExternalAudioName(file.name);
                }
                onExternalAudioFileSelected?.(file);
              } else if (/\.txt$/i.test(file.name)) {
                const dropReqId = ++blindDropReqIdRef.current;
                void file
                  .text()
                  .then((content) => {
                    if (
                      !isMountedRef.current ||
                      blindDropReqIdRef.current !== dropReqId ||
                      disabledRef.current
                    ) {
                      return;
                    }
                    if (content.trim().length > 0) {
                      setFileError(null);
                      dismissClearedUndo();
                      if (onFileTextLoaded) {
                        onFileTextLoaded(content, file.name.replace(/\.[^.]+$/, ""));
                      } else {
                        onTextChange(content);
                      }
                    }
                  })
                  .catch(() => {
                    if (!isMountedRef.current || blindDropReqIdRef.current !== dropReqId) {
                      return;
                    }
                    setFileError(messages.source.errors.fileReadFailed);
                  });
              } else if (/\.(docx|pdf)$/i.test(file.name)) {
                setFileError(messages.source.errors.dropDocxPdf);
              } else {
                setFileError(messages.source.errors.dropUnsupported);
              }
            }}
            className="flex min-h-[220px] flex-1 flex-col items-center justify-center gap-3 rounded-[var(--radius-control)] border border-dashed border-accent-amber-border bg-surface-input px-6 py-8 text-center outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)]"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-accent-amber-border bg-accent-amber-soft text-accent-amber">
              <EyeOff className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="max-w-md space-y-1">
              <p className="text-sm font-semibold text-ink-primary">
                {messages.source.blindEmptyTitle}
              </p>
              <p className="text-xs leading-relaxed text-ink-muted">
                {messages.source.blindEmptyDescBeforeKey}
                <kbd className="studio-kbd">{isApple ? "⌘V" : "Ctrl+V"}</kbd>
                {messages.source.blindEmptyDescAfterKey}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                disabled={disabled || isPolishing}
                onClick={() => void handleBlindPasteFromClipboard()}
                className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-1.5 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:opacity-50"
              >
                {messages.source.pasteFromClipboard}
              </button>
              <button
                type="button"
                disabled={disabled || isLoadingFile || isLoadingExternalAudio || isPolishing}
                onClick={() => void handleLoadFile()}
                className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-subtle bg-surface-raised/60 px-3 py-1.5 text-xs font-medium text-ink-primary hover:border-line-default hover:bg-surface-raised disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                {messages.source.uploadFile}
              </button>
              <button
                type="button"
                disabled={disabled || isPolishing || isLoadingExternalAudio || isLoadingFile}
                onClick={handleTriggerExternalAudio}
                className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-line-subtle bg-surface-raised/60 px-3 py-1.5 text-xs font-medium text-ink-primary hover:border-line-default hover:bg-surface-raised disabled:opacity-50"
              >
                {isLoadingExternalAudio ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-amber" aria-hidden="true" />
                ) : (
                  <FileAudio className="h-3.5 w-3.5 text-studio-emerald" aria-hidden="true" />
                )}
                {isLoadingExternalAudio ? messages.source.loadingAudioFile : messages.source.audioFile}
              </button>
            </div>
          </div>
        ) : effectiveBlindMode && hasText ? (
          <div className="flex min-h-[220px] flex-1 flex-col items-center justify-center gap-3 rounded-[var(--radius-control)] border border-accent-amber-border bg-surface-input px-6 py-8 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-accent-amber-border bg-accent-amber-soft text-accent-amber">
              <EyeOff className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="max-w-md space-y-1">
              <p className="text-sm font-semibold text-ink-primary">
                {messages.source.blindActiveTitle}
              </p>
              <p className="text-xs leading-relaxed text-ink-muted">
                {messages.source.blindActiveDesc}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 font-mono text-[11px] tabular-nums text-ink-secondary">
              <span className="rounded-md bg-surface-raised/70 px-2 py-0.5">
                {tp(messages.source.wordCount, wordCount)}
              </span>
              <span className="rounded-md bg-surface-raised/70 px-2 py-0.5">
                {tp(messages.source.paragraphCount, paragraphCount)}
              </span>
              <span className="rounded-md bg-surface-raised/70 px-2 py-0.5">
                {format.estimatedDuration(wordCount, preset.targetWpm)}
              </span>
            </div>
            <button
              type="button"
              disabled={disabled}
              onClick={handleToggleBlindMode}
              className="studio-btn mt-1 inline-flex items-center gap-1.5 rounded-lg border border-line-subtle bg-surface-raised/60 px-3 py-1.5 text-xs font-medium text-ink-secondary hover:border-line-default hover:bg-surface-raised hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.source.showTextDisableBlind}
            </button>
          </div>
        ) : (
          <div ref={editorWrapperRef} className="studio-diff-editor relative flex min-h-[220px] flex-1 flex-col">
            <label htmlFor="source-text-input" className="sr-only">
              {messages.source.textareaLabel}
            </label>

            {!isSimple && inlineChanges.length > 0 && (
              <div
                ref={backdropRef}
                aria-hidden="true"
                className="studio-diff-layer studio-scrollbar pointer-events-none absolute inset-0 overflow-y-auto overflow-x-hidden select-none"
              >
                {backdropNodes}
              </div>
            )}

            <textarea
              ref={textareaRef}
              id="source-text-input"
              value={text}
              spellCheck={isSimple || inlineChanges.length === 0}
              onChange={(event) => {
                blindDropReqIdRef.current += 1;
                setActivePopover(null);
                if (clearedSnapshot) {
                  dismissClearedUndo();
                }
                onTextChange(event.target.value);
              }}
              onScroll={() => {
                syncBackdropScroll();
                if (activePopover) {
                  setActivePopover(null);
                }
              }}
              onClick={inspectCaretForChange}
              onKeyUp={(event) => {
                if (
                  event.key === "ArrowLeft" ||
                  event.key === "ArrowRight" ||
                  event.key === "ArrowUp" ||
                  event.key === "ArrowDown"
                ) {
                  inspectCaretForChange();
                }
              }}
              disabled={disabled}
              rows={8}
              placeholder={
                effectiveBlindMode
                  ? messages.source.textareaPlaceholderBlind
                  : messages.source.textareaPlaceholder
              }
              className="studio-diff-layer studio-scrollbar relative z-10 block min-h-[220px] w-full flex-1 resize-y border-0 bg-transparent text-ink-primary outline-none placeholder:font-sans placeholder:text-sm placeholder:text-ink-muted disabled:opacity-60 lg:resize-none"
            />

            {!isSimple && activePopover && activeChange && (
              <div
                ref={popoverRef}
                role="dialog"
                aria-label={messages.source.diffPopoverAria}
                className="absolute z-30 w-[264px]"
                style={{
                  left: `${activePopover.left}px`,
                  top: `${activePopover.top}px`,
                  transform: activePopover.placement === "above" ? "translateY(-100%)" : "none",
                }}
              >
                <div className="studio-tooltip-panel studio-popover-enter origin-top rounded-lg border border-accent-amber-border bg-surface-card p-3 text-xs">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-accent-amber">
                      {messages.source.diffPreviewHeading}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setActivePopover(null);
                        window.requestAnimationFrame(() => {
                          textareaRef.current?.focus();
                        });
                      }}
                      aria-label={messages.source.closePreviewAria}
                      className="studio-btn flex h-5 w-5 items-center justify-center rounded text-ink-muted hover:bg-surface-raised hover:text-ink-primary"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="space-y-1.5 rounded-md bg-surface-input p-2">
                    <div className="flex items-start gap-1.5">
                      <span className="shrink-0 font-medium text-ink-muted">
                        {messages.source.diffOld}
                      </span>
                      <span className="break-words font-serif text-[13px] text-ink-secondary line-through">
                        {activeChange.original || messages.source.diffNone}
                      </span>
                    </div>
                    <div className="flex items-start gap-1.5">
                      <span className="shrink-0 font-medium text-ink-muted">
                        {messages.source.diffNew}
                      </span>
                      <span className="break-words font-serif text-[13px] font-medium text-ink-primary">
                        {activeChange.revised || messages.source.diffRemoved}
                      </span>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-end">
                    <button
                      type="button"
                      disabled={disabled || isPolishing}
                      onClick={() => {
                        onRevertSingleChange(activeChange.id);
                        setActivePopover(null);
                        window.requestAnimationFrame(() => {
                          textareaRef.current?.focus();
                        });
                      }}
                      className="studio-btn inline-flex items-center gap-1.5 rounded-md border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-[11px] font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Undo2 className="h-3 w-3" aria-hidden="true" />
                      <span>{messages.source.undo}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <div
          className={`flex flex-wrap items-center gap-2 text-xs text-ink-muted ${
            isSimple ? "justify-end" : "justify-between"
          }`}
        >
          {!isSimple && (
            <div className="flex items-center gap-2.5 font-mono tabular-nums">
              <span>
                {wordCountParts.before}
                <strong className="font-semibold text-ink-secondary">{wordCount}</strong>
                {wordCountParts.after}
              </span>
              {isDetailed && (
                <>
                  <span>·</span>
                  <span>
                    {paragraphCountParts.before}
                    <strong className="font-semibold text-ink-secondary">{paragraphCount}</strong>
                    {paragraphCountParts.after}
                  </span>
                </>
              )}
            </div>
          )}

          <div className="flex items-center gap-1.5 font-mono tabular-nums text-ink-secondary">
            <Clock className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            <span>
              {messages.source.estimatedPrefix} {format.estimatedDuration(wordCount, preset.targetWpm)}
              {isDetailed ? ` (${format.wpm(preset.targetWpm)})` : ""}
            </span>
          </div>
        </div>
      </div>

      <div
        className="space-y-2.5 rounded-b-[var(--radius-panel)] border-t border-line-subtle bg-surface-input px-4 py-3"
        aria-label={messages.source.actionsAreaAria}
      >
        {prepareError && (
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2.5 text-xs text-ink-primary"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
              <span>{format.backendMessage(prepareError)}</span>
            </div>
            {!hasGeminiApiKey && (
              <button
                type="button"
                onClick={onOpenApiTutorial}
                className="studio-btn inline-flex items-center gap-1 text-[11px] font-medium text-accent-amber underline-offset-2 hover:underline"
              >
                <span>{messages.source.apiErrorPromoCta}</span>
                <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {preparedSummary?.fallbackNotice && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
            <span>{format.backendMessage(preparedSummary.fallbackNotice)}</span>
          </div>
        )}

        {preparedSummary && preparedSummary.engineUsed.trim().toLowerCase() !== "external" && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {isSimple ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-studio-emerald-border bg-studio-emerald-soft px-2 py-0.5 font-medium text-studio-emerald">
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                <span>{messages.source.audioReady}</span>
                <span>·</span>
                <span className="font-mono text-[11px] tabular-nums">
                  {formatDurationClock(preparedSummary.durationSec)}
                </span>
              </span>
            ) : (
              <>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-medium ${
                    preparedSummary.fromCache
                      ? "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald"
                      : "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                  }`}
                >
                  {preparedSummary.fromCache ? (
                    <Database className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  )}
                  {preparedSummary.fromCache
                    ? messages.source.loadedFromCache
                    : messages.source.audioReady}
                </span>

                <span className="inline-flex items-center gap-1 rounded-md bg-surface-raised/70 px-2 py-0.5 font-mono text-[11px] text-ink-secondary">
                  <Volume2 className="h-3 w-3 text-ink-muted" aria-hidden="true" />
                  {formatEngineLabel(preparedSummary.engineUsed)}
                </span>

                <span className="rounded-md bg-surface-raised/70 px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-secondary">
                  {formatDurationClock(preparedSummary.durationSec)}
                </span>
              </>
            )}
          </div>
        )}

        <div
          className={`flex flex-wrap items-center gap-2 ${
            isSimple ? "justify-end" : "justify-between"
          }`}
        >
          {!isSimple && (
            <button
              type="button"
              onClick={onPrepareSpeech}
              disabled={!canPrepare}
              title={!hasText ? messages.source.prepareDisabledTitle : undefined}
              className="studio-btn inline-flex items-center gap-2 rounded-[10px] border border-line-default bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isPreparingTts && !isStartingPractice ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-amber" aria-hidden="true" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
              )}
              <span>
                {isPreparingTts && !isStartingPractice
                  ? preparingLabel
                  : preparedSummary
                    ? messages.source.reprepareAudio
                    : messages.source.prepareAudio}
              </span>
              <kbd className="studio-kbd hidden sm:inline-flex">{prepareShortcut}</kbd>
            </button>
          )}

          <button
            type="button"
            onClick={onStartPractice}
            disabled={!canStartPractice}
            title={!hasText && !hasExternalAudio ? messages.source.startDisabledTitle : undefined}
            className="studio-btn inline-flex items-center gap-2 rounded-[10px] bg-accent-amber px-4 py-2 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isStartingPractice ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            )}
            <span>
              {isStartingPractice ? preparingLabel : messages.source.startPractice}
            </span>
            {!isSimple && (
              <kbd className="studio-kbd-on-accent hidden sm:inline-flex">{startShortcut}</kbd>
            )}
          </button>
        </div>

        {showEdgeSlowHint && (
          <p
            role="status"
            aria-live="polite"
            className="flex items-start gap-1.5 rounded-lg border border-line-subtle bg-surface-raised/60 px-2.5 py-2 text-[11px] leading-snug text-ink-secondary"
          >
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
            <span>{messages.source.edgeSlowSynthesisHint}</span>
          </p>
        )}

        {isDetailed && !preparedSummary && !hasExternalAudio && !showEdgeSlowHint && (
          <p className="flex items-start gap-1.5 text-[11px] leading-snug text-ink-muted">
            <Zap className="mt-0.5 h-3 w-3 shrink-0 text-accent-amber" aria-hidden="true" />
            <span>{messages.source.prePrepareHint}</span>
          </p>
        )}
      </div>
    </section>
  );
}
