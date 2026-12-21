import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  Eraser,
  Eye,
  EyeOff,
  Lock,
  NotebookPen,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { buildTextTimeline, resolveTextSyncPosition } from "../audio/textProgress";
import { useI18n } from "../i18n";
import type { TextChunkMeta, UiMode } from "../types/app";
import { SlidingThumb } from "./SlidingIndicator";

export interface BoothGlossaryItem {
  id: string;
  source: string;
  target: string;
}

export interface HiddenTextPanelProps {
  paragraphs: string[];
  activeParagraphIndex?: number;
  isVisible: boolean;
  isPlaying: boolean;
  onToggle: () => void;
  currentSec?: number;
  durationSec?: number;
  chunks?: TextChunkMeta[];
  sourceTitle?: string;
  sourceText?: string;
  examLocked?: boolean;
  blindMode?: boolean;
  peekCount?: number;
  peekDurationSec?: number;
  boothNotes?: string;
  onBoothNotesChange?: (notes: string) => void;
  glossaryItems?: BoothGlossaryItem[];
  onGlossaryChange?: (items: BoothGlossaryItem[]) => void;
  onVisibilityChange?: (visible: boolean) => void;
  uiMode?: UiMode;
}

type HiddenBoothTab = "notes" | "glossary";
type ExtractNoticeKind = "empty" | "success" | null;

interface CheatSheetPrefixes {
  readonly numbers: string;
  readonly acronyms: string;
  readonly properNouns: string;
}

function hashSpeechKey(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function buildSpeechStorageKey(prefix: string, title?: string, text?: string): string {
  const trimmedText = (text ?? "").trim();
  const normalizedTitle = (title ?? "").trim().toLocaleLowerCase("tr").replace(/\s+/g, " ");
  const basis =
    trimmedText.length > 0
      ? `x:${trimmedText.slice(0, 240).toLocaleLowerCase("tr")}`
      : normalizedTitle.length > 0
        ? `t:${normalizedTitle}`
        : "default";
  return `${prefix}.${hashSpeechKey(basis)}`;
}

function readStoredGlossary(storageKey: string): BoothGlossaryItem[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is BoothGlossaryItem =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as BoothGlossaryItem).id === "string" &&
        typeof (item as BoothGlossaryItem).source === "string" &&
        typeof (item as BoothGlossaryItem).target === "string",
    );
  } catch {
    return [];
  }
}

function writeStoredGlossary(storageKey: string, items: BoothGlossaryItem[]): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (items.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(items));
    }
  } catch {
  }
}

function readStoredNotes(storageKey: string): string {
  if (typeof window === "undefined") {
    return "";
  }
  try {
    return window.localStorage.getItem(storageKey) ?? "";
  } catch {
    return "";
  }
}

function writeStoredNotes(storageKey: string, notes: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (notes.trim().length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, notes);
    }
  } catch {
  }
}

const COMMON_SENTENCE_STARTERS = new Set([
  "The",
  "This",
  "That",
  "These",
  "Those",
  "When",
  "Where",
  "While",
  "Therefore",
  "However",
  "Moreover",
  "Furthermore",
  "Meanwhile",
  "Today",
  "Across",
  "Without",
  "Although",
  "Because",
  "Since",
  "After",
  "Before",
  "During",
  "Within",
  "Between",
  "Over",
  "Under",
  "First",
  "Second",
  "Third",
  "Finally",
  "Let",
  "Madam",
  "Mr",
  "Mrs",
  "Ms",
  "Dr",
  "Distinguished",
  "Honorable",
  "Sayın",
  "Bugün",
  "Ancak",
  "Ayrıca",
  "Bunun",
  "Buna",
  "Bu",
  "Şu",
  "Bir",
  "Her",
  "Tüm",
  "Bütün",
  "Eğer",
  "Çünkü",
  "Dolayısıyla",
  "Öte",
  "Özellikle",
  "Sonuç",
  "Temiz",
  "Küresel",
  "Yenilenebilir",
]);

function extractPrepCheatSheet(rawText: string, prefixes: CheatSheetPrefixes): string {
  const text = rawText.trim();
  if (!text) {
    return "";
  }

  const numberMatches =
    text.match(
      /(?:[€$£₺%]\s?\d+(?:[.,]\d+)*|\b\d+(?:[.,]\d+)*(?:\s?(?:%|milyon|milyar|trilyon|bin|million|billion|trillion|thousand|USD|EUR|TRY|TL|GW|MW|km|ton|°C|kg))?)/gi,
    ) ?? [];
  const numbers = Array.from(
    new Set(numberMatches.map((item) => item.trim()).filter((item) => item.length > 0)),
  ).slice(0, 18);

  const acronymMatches = text.match(/\b[A-ZÇĞİÖŞÜ]{2,6}(?:\d{1,2})?\b/g) ?? [];
  const acronyms = Array.from(
    new Set(
      acronymMatches.filter(
        (token) => token !== "II" && token !== "III" && token !== "IV" && token.length <= 7,
      ),
    ),
  ).slice(0, 14);

  const properNouns: string[] = [];
  const seenProper = new Set<string>();
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/);
  for (const sentence of sentences) {
    const multiWord = sentence.match(
      /\b[A-ZÇĞİÖŞÜ][a-zçğıöşü]+(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+){1,3}\b/g,
    );
    if (multiWord) {
      for (const phrase of multiWord) {
        const cleaned = phrase.trim();
        const firstWord = cleaned.split(/\s+/)[0] ?? "";
        if (!COMMON_SENTENCE_STARTERS.has(firstWord) && !seenProper.has(cleaned)) {
          seenProper.add(cleaned);
          properNouns.push(cleaned);
        }
      }
    }

    const words = sentence.split(/\s+/);
    for (let i = 1; i < words.length; i += 1) {
      const cleaned = words[i].replace(/^[^\p{L}]+|[^\p{L}’']+$/gu, "");
      if (
        cleaned.length >= 3 &&
        /^[A-ZÇĞİÖŞÜ][a-zçğıöşü’']+$/.test(cleaned) &&
        !COMMON_SENTENCE_STARTERS.has(cleaned) &&
        !seenProper.has(cleaned)
      ) {
        seenProper.add(cleaned);
        properNouns.push(cleaned);
      }
    }
  }

  const lines: string[] = [];
  if (numbers.length > 0) {
    lines.push(`${prefixes.numbers} ${numbers.join(" · ")}`);
  }
  if (acronyms.length > 0) {
    lines.push(`${prefixes.acronyms} ${acronyms.join(" · ")}`);
  }
  if (properNouns.length > 0) {
    lines.push(`${prefixes.properNouns} ${properNouns.slice(0, 16).join(" · ")}`);
  }

  return lines.join("\n");
}

export function HiddenTextPanel({
  paragraphs,
  activeParagraphIndex = 0,
  isVisible,
  isPlaying,
  onToggle,
  currentSec,
  durationSec,
  chunks,
  sourceTitle,
  sourceText,
  examLocked = false,
  blindMode = false,
  boothNotes,
  onBoothNotesChange,
  glossaryItems,
  onGlossaryChange,
  onVisibilityChange,
  uiMode = "detailed",
}: HiddenTextPanelProps) {
  const { messages, t, format } = useI18n();
  const isSimple = uiMode === "simple";
  const isDetailed = uiMode === "detailed";
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const paragraphRefs = useRef<Array<HTMLParagraphElement | null>>([]);
  const activeSentenceRef = useRef<HTMLSpanElement | null>(null);
  const wasVisibleRef = useRef<boolean>(false);
  const notesTabRef = useRef<HTMLButtonElement | null>(null);
  const glossaryTabRef = useRef<HTMLButtonElement | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);

  const combinedText = useMemo(
    () => (sourceText && sourceText.trim().length > 0 ? sourceText : paragraphs.join("\n\n")),
    [paragraphs, sourceText],
  );

  const glossaryStorageKey = useMemo(
    () => buildSpeechStorageKey("kabin.glossary.v1", sourceTitle, combinedText),
    [sourceTitle, combinedText],
  );
  const notesStorageKey = useMemo(
    () => buildSpeechStorageKey("kabin.notes.v1", sourceTitle, combinedText),
    [sourceTitle, combinedText],
  );

  const [activeTab, setActiveTab] = useState<HiddenBoothTab>("notes");

  useEffect(() => {
    if (!isDetailed && activeTab === "glossary") {
      setActiveTab("notes");
    }
  }, [activeTab, isDetailed]);
  const [localNotes, setLocalNotes] = useState<string>(() =>
    blindMode ? "" : readStoredNotes(notesStorageKey),
  );
  const [localGlossary, setLocalGlossary] = useState<BoothGlossaryItem[]>(() =>
    blindMode ? [] : readStoredGlossary(glossaryStorageKey),
  );
  const [termSource, setTermSource] = useState("");
  const [termTarget, setTermTarget] = useState("");
  const [glossarySearch, setGlossarySearch] = useState("");
  const [extractNotice, setExtractNotice] = useState<ExtractNoticeKind>(null);
  const resolvedNotes = boothNotes !== undefined ? boothNotes : localNotes;
  const resolvedGlossary = glossaryItems !== undefined ? glossaryItems : localGlossary;
  const resolvedNotesRef = useRef<string>(resolvedNotes);
  resolvedNotesRef.current = resolvedNotes;
  const resolvedGlossaryRef = useRef<BoothGlossaryItem[]>(resolvedGlossary);
  resolvedGlossaryRef.current = resolvedGlossary;
  const boothNotesControlledRef = useRef<boolean>(boothNotes !== undefined);
  boothNotesControlledRef.current = boothNotes !== undefined;
  const glossaryControlledRef = useRef<boolean>(glossaryItems !== undefined);
  glossaryControlledRef.current = glossaryItems !== undefined;
  const onBoothNotesChangeRef = useRef(onBoothNotesChange);
  onBoothNotesChangeRef.current = onBoothNotesChange;
  const onGlossaryChangeRef = useRef(onGlossaryChange);
  onGlossaryChangeRef.current = onGlossaryChange;
  const normalizedText = combinedText.trim();
  const prevNotesKeyRef = useRef<string>(notesStorageKey);
  const prevNotesBlindModeRef = useRef<boolean>(blindMode);
  const prevNotesTextRef = useRef<string>(normalizedText);
  const prevGlossaryKeyRef = useRef<string>(glossaryStorageKey);
  const prevGlossaryBlindModeRef = useRef<boolean>(blindMode);
  const prevGlossaryTextRef = useRef<string>(normalizedText);

  useEffect(() => {
    const prevKey = prevNotesKeyRef.current;
    const prevBlindMode = prevNotesBlindModeRef.current;
    const prevText = prevNotesTextRef.current;

    const keyChanged = prevKey !== notesStorageKey;
    const exitedBlindMode = prevBlindMode && !blindMode;

    prevNotesKeyRef.current = notesStorageKey;
    prevNotesBlindModeRef.current = blindMode;
    prevNotesTextRef.current = normalizedText;

    if (!keyChanged && !exitedBlindMode) {
      return;
    }

    if (blindMode) {
      if (!boothNotesControlledRef.current) {
        setLocalNotes("");
      }
      return;
    }

    const untitledNotesKey = buildSpeechStorageKey("kabin.notes.v1", "", "");
    const isUntitledToTitledSameText =
      keyChanged &&
      !exitedBlindMode &&
      prevKey === untitledNotesKey &&
      prevText === normalizedText;

    const storedForTarget = readStoredNotes(notesStorageKey);
    if (
      isUntitledToTitledSameText &&
      storedForTarget.length === 0 &&
      resolvedNotesRef.current.trim().length > 0
    ) {
      writeStoredNotes(notesStorageKey, resolvedNotesRef.current);
      return;
    }

    if (!boothNotesControlledRef.current) {
      setLocalNotes(storedForTarget);
    } else {
      onBoothNotesChangeRef.current?.(storedForTarget);
    }
  }, [blindMode, notesStorageKey, normalizedText]);

  useEffect(() => {
    const prevKey = prevGlossaryKeyRef.current;
    const prevBlindMode = prevGlossaryBlindModeRef.current;
    const prevText = prevGlossaryTextRef.current;

    const keyChanged = prevKey !== glossaryStorageKey;
    const exitedBlindMode = prevBlindMode && !blindMode;

    prevGlossaryKeyRef.current = glossaryStorageKey;
    prevGlossaryBlindModeRef.current = blindMode;
    prevGlossaryTextRef.current = normalizedText;

    if (!keyChanged && !exitedBlindMode) {
      return;
    }

    if (blindMode) {
      if (!glossaryControlledRef.current) {
        setLocalGlossary([]);
      }
      return;
    }

    const untitledGlossaryKey = buildSpeechStorageKey("kabin.glossary.v1", "", "");
    const isUntitledToTitledSameText =
      keyChanged &&
      !exitedBlindMode &&
      prevKey === untitledGlossaryKey &&
      prevText === normalizedText;

    const storedForTarget = readStoredGlossary(glossaryStorageKey);
    if (
      isUntitledToTitledSameText &&
      storedForTarget.length === 0 &&
      resolvedGlossaryRef.current.length > 0
    ) {
      writeStoredGlossary(glossaryStorageKey, resolvedGlossaryRef.current);
      return;
    }

    if (!glossaryControlledRef.current) {
      setLocalGlossary(storedForTarget);
    } else {
      onGlossaryChangeRef.current?.(storedForTarget);
    }
  }, [blindMode, glossaryStorageKey, normalizedText]);

  const hasParagraphs = paragraphs.length > 0;
  const effectiveVisible = isVisible && !examLocked && hasParagraphs;

  const updateNotes = (next: string) => {
    if (boothNotes === undefined) {
      setLocalNotes(next);
    }
    if (!blindMode) {
      writeStoredNotes(notesStorageKey, next);
    }
    onBoothNotesChange?.(next);
  };

  const updateGlossary = (next: BoothGlossaryItem[]) => {
    if (glossaryItems === undefined) {
      setLocalGlossary(next);
    }
    if (!blindMode) {
      writeStoredGlossary(glossaryStorageKey, next);
    }
    onGlossaryChange?.(next);
  };

  const hasTimeContext =
    typeof currentSec === "number" &&
    Number.isFinite(currentSec) &&
    typeof durationSec === "number" &&
    Number.isFinite(durationSec) &&
    durationSec > 0;

  const timeline = useMemo(
    () => buildTextTimeline(paragraphs, chunks, durationSec),
    [paragraphs, chunks, durationSec],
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
      syncPosition ? syncPosition.paragraphIndex : activeParagraphIndex,
    ),
  );
  const resolvedSentenceIndex = syncPosition ? syncPosition.sentenceIndex : -1;

  paragraphRefs.current.length = paragraphs.length;

  useEffect(() => {
    if (!effectiveVisible) {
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
  }, [effectiveVisible, resolvedParagraphIndex, resolvedSentenceIndex]);

  const handleToggleClick = () => {
    if (examLocked || !hasParagraphs) {
      return;
    }
    onVisibilityChange?.(!effectiveVisible);
    onToggle();
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key === "ArrowRight" ||
      event.key === "ArrowLeft" ||
      event.key === "Home" ||
      event.key === "End"
    ) {
      event.preventDefault();
      let nextTab: HiddenBoothTab;
      if (event.key === "Home") {
        nextTab = "notes";
      } else if (event.key === "End") {
        nextTab = "glossary";
      } else {
        nextTab = activeTab === "notes" ? "glossary" : "notes";
      }
      setActiveTab(nextTab);
      if (nextTab === "notes") {
        notesTabRef.current?.focus();
      } else {
        glossaryTabRef.current?.focus();
      }
    }
  };

  const handleAutoExtract = () => {
    if (blindMode || examLocked) {
      return;
    }
    const extracted = extractPrepCheatSheet(combinedText, {
      numbers: messages.hiddenText.extractNumbersPrefix,
      acronyms: messages.hiddenText.extractAcronymsPrefix,
      properNouns: messages.hiddenText.extractProperNounsPrefix,
    });
    if (!extracted) {
      setExtractNotice("empty");
      return;
    }
    const nextNotes =
      resolvedNotes.trim().length > 0
        ? `${resolvedNotes.trim()}\n\n${extracted}`
        : extracted;
    updateNotes(nextNotes);
    setExtractNotice("success");
  };

  const handleAddTerm = () => {
    const src = termSource.trim();
    const tgt = termTarget.trim();
    if (!src || !tgt) {
      return;
    }
    const nextItem: BoothGlossaryItem = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      source: src,
      target: tgt,
    };
    updateGlossary([nextItem, ...resolvedGlossary]);
    setTermSource("");
    setTermTarget("");
  };

  const handleRemoveTerm = (id: string) => {
    updateGlossary(resolvedGlossary.filter((item) => item.id !== id));
  };

  const filteredGlossary = useMemo(() => {
    const q = glossarySearch.trim().toLocaleLowerCase(format.locale);
    if (!q) {
      return resolvedGlossary;
    }
    return resolvedGlossary.filter(
      (item) =>
        item.source.toLocaleLowerCase(format.locale).includes(q) ||
        item.target.toLocaleLowerCase(format.locale).includes(q),
    );
  }, [format.locale, glossarySearch, resolvedGlossary]);

  return (
    <section
      className="studio-card flex flex-col overflow-hidden"
      aria-labelledby="booth-text-heading"
    >
      <div
        className={`flex flex-wrap items-center justify-between gap-2.5 px-5 py-3.5 ${
          !effectiveVisible && isSimple ? "" : "border-b border-line-subtle"
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="booth-text-heading" className="text-sm font-semibold text-ink-primary">
            {effectiveVisible
              ? messages.hiddenText.sourceScript
              : isSimple
                ? messages.hiddenText.textHidden
                : isDetailed
                  ? messages.hiddenText.boothTools
                  : messages.hiddenText.notesHeading}
          </h3>

          {!effectiveVisible && isSimple && !examLocked && hasParagraphs && (
            <span className="text-xs text-ink-muted">
              {messages.hiddenText.simpleHiddenHint}
            </span>
          )}

          {!isSimple && effectiveVisible && paragraphs.length > 0 && (
            <span className="rounded-md bg-surface-raised px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-secondary">
              {t(messages.hiddenText.paragraphCounter, {
                current: Math.min(resolvedParagraphIndex + 1, paragraphs.length),
                total: paragraphs.length,
              })}
            </span>
          )}

          {examLocked && (
            <span className="inline-flex items-center gap-1 rounded-md border border-studio-crimson-border bg-studio-crimson-soft px-2 py-0.5 font-mono text-[11px] font-medium text-studio-crimson">
              <Lock className="h-3 w-3" aria-hidden="true" />
              {messages.hiddenText.examLockBadge}
            </span>
          )}
        </div>

        {hasParagraphs && (
          <button
            type="button"
            onClick={handleToggleClick}
            disabled={examLocked}
            title={examLocked ? messages.hiddenText.examLockToggleTitle : undefined}
            className="studio-btn inline-flex items-center gap-2 rounded-lg border border-line-default bg-surface-raised px-3 py-1.5 text-xs font-medium text-ink-primary hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-45"
          >
            {examLocked ? (
              <>
                <Lock className="h-3.5 w-3.5 text-studio-crimson" aria-hidden="true" />
                {messages.hiddenText.textLocked}
              </>
            ) : effectiveVisible ? (
              <>
                <EyeOff className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
                {messages.hiddenText.hideText}
                <kbd className="studio-kbd">T</kbd>
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                {messages.hiddenText.showText}
                <kbd className="studio-kbd">T</kbd>
              </>
            )}
          </button>
        )}
      </div>

      {!effectiveVisible ? (
        isSimple ? null : (
          <div className="flex flex-col">
            {isDetailed && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-surface-input/60 px-5 py-2.5">
                <div
                  ref={tabListRef}
                  role="tablist"
                  aria-label={messages.hiddenText.tabsAria}
                  className="relative inline-flex items-center gap-1 rounded-lg bg-surface-input p-0.5"
                >
                  <SlidingThumb containerRef={tabListRef} activeKey={activeTab} />
                  <button
                    ref={notesTabRef}
                    type="button"
                    role="tab"
                    id="booth-tab-notes"
                    data-segment-key="notes"
                    aria-selected={activeTab === "notes"}
                    aria-controls="booth-panel-notes"
                    tabIndex={activeTab === "notes" ? 0 : -1}
                    onClick={() => setActiveTab("notes")}
                    onKeyDown={handleTabKeyDown}
                    className={`studio-btn relative z-10 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium ${
                      activeTab === "notes"
                        ? "text-ink-primary"
                        : "text-ink-muted hover:text-ink-secondary"
                    }`}
                  >
                    <NotebookPen className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                    {messages.hiddenText.notesTab}
                  </button>
                  <button
                    ref={glossaryTabRef}
                    type="button"
                    role="tab"
                    id="booth-tab-glossary"
                    data-segment-key="glossary"
                    aria-selected={activeTab === "glossary"}
                    aria-controls="booth-panel-glossary"
                    tabIndex={activeTab === "glossary" ? 0 : -1}
                    onClick={() => setActiveTab("glossary")}
                    onKeyDown={handleTabKeyDown}
                    className={`studio-btn relative z-10 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium ${
                      activeTab === "glossary"
                        ? "text-ink-primary"
                        : "text-ink-muted hover:text-ink-secondary"
                    }`}
                  >
                    <BookMarked className="h-3.5 w-3.5 text-studio-emerald" aria-hidden="true" />
                    {messages.hiddenText.glossaryTab}
                    {resolvedGlossary.length > 0 && (
                      <span className="rounded bg-surface-card px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-secondary">
                        {resolvedGlossary.length}
                      </span>
                    )}
                  </button>
                </div>

                {hasParagraphs && (
                  <span className="text-[11px] text-ink-muted">
                    {examLocked ? (
                      messages.hiddenText.examLockedHint
                    ) : (
                      <>
                        {messages.hiddenText.peekHintBeforeKey}{" "}
                        <kbd className="studio-kbd mx-0.5">T</kbd>{" "}
                        {messages.hiddenText.peekHintAfterKey}
                      </>
                    )}
                  </span>
                )}
              </div>
            )}

            {(!isDetailed || activeTab === "notes") && (
              <div
                role={isDetailed ? "tabpanel" : undefined}
                id={isDetailed ? "booth-panel-notes" : undefined}
                aria-labelledby={isDetailed ? "booth-tab-notes" : undefined}
                className="space-y-3 p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-ink-secondary">
                    {messages.hiddenText.notesPrompt}
                  </p>
                  <div className="flex items-center gap-1.5">
                    {isDetailed && !blindMode && !examLocked && combinedText.trim().length > 0 && (
                      <button
                        type="button"
                        onClick={handleAutoExtract}
                        className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-[11px] font-semibold text-accent-amber hover:bg-accent-amber-soft-hover"
                      >
                        <Sparkles className="h-3 w-3" aria-hidden="true" />
                        {messages.hiddenText.extractKeyInfo}
                      </button>
                    )}
                    {resolvedNotes.trim().length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          updateNotes("");
                          setExtractNotice(null);
                        }}
                        className="studio-btn inline-flex items-center gap-1 rounded-lg border border-line-subtle bg-surface-raised px-2 py-1 text-[11px] font-medium text-ink-secondary hover:border-line-default hover:text-ink-primary"
                      >
                        <Eraser className="h-3 w-3" aria-hidden="true" />
                        {messages.common.clear}
                      </button>
                    )}
                  </div>
                </div>

                {isDetailed && extractNotice && (
                  <p role="status" className="text-[11px] text-accent-amber">
                    {extractNotice === "empty"
                      ? messages.hiddenText.extractEmpty
                      : messages.hiddenText.extractSuccess}
                  </p>
                )}

                <label htmlFor="booth-scratchpad-input" className="sr-only">
                  {messages.hiddenText.notesTextareaLabel}
                </label>
                <textarea
                  id="booth-scratchpad-input"
                  value={resolvedNotes}
                  onChange={(event) => updateNotes(event.target.value)}
                  rows={5}
                  placeholder={messages.hiddenText.notesPlaceholder}
                  className="studio-input studio-scrollbar block min-h-[132px] w-full resize-y px-3.5 py-2.5 font-mono text-sm leading-relaxed text-ink-primary placeholder:font-sans placeholder:text-xs placeholder:text-ink-muted"
                />
              </div>
            )}

            {isDetailed && activeTab === "glossary" && (
              <div
                role="tabpanel"
                id="booth-panel-glossary"
                aria-labelledby="booth-tab-glossary"
                className="space-y-3 p-5"
              >
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleAddTerm();
                  }}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]"
                >
                  <div>
                    <label htmlFor="glossary-source-input" className="sr-only">
                      {messages.hiddenText.sourceTermLabel}
                    </label>
                    <input
                      id="glossary-source-input"
                      type="text"
                      value={termSource}
                      onChange={(event) => setTermSource(event.target.value)}
                      placeholder={messages.hiddenText.sourceTermPlaceholder}
                      className="studio-input w-full px-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted"
                    />
                  </div>
                  <div>
                    <label htmlFor="glossary-target-input" className="sr-only">
                      {messages.hiddenText.targetTermLabel}
                    </label>
                    <input
                      id="glossary-target-input"
                      type="text"
                      value={termTarget}
                      onChange={(event) => setTermTarget(event.target.value)}
                      placeholder={messages.hiddenText.targetTermPlaceholder}
                      className="studio-input w-full px-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={termSource.trim().length === 0 || termTarget.trim().length === 0}
                    className="studio-btn inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-accent-amber-border bg-accent-amber-soft px-3 py-1.5 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    {messages.common.add}
                  </button>
                </form>

                {resolvedGlossary.length > 0 && (
                  <div className="relative flex items-center">
                    <Search
                      className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-muted"
                      aria-hidden="true"
                    />
                    <label htmlFor="glossary-search-input" className="sr-only">
                      {messages.hiddenText.glossarySearchLabel}
                    </label>
                    <input
                      id="glossary-search-input"
                      type="text"
                      value={glossarySearch}
                      onChange={(event) => setGlossarySearch(event.target.value)}
                      placeholder={messages.hiddenText.glossarySearchPlaceholder}
                      className="studio-input w-full py-1.5 pl-8 pr-3 text-xs text-ink-primary placeholder:text-ink-muted"
                    />
                  </div>
                )}

                {resolvedGlossary.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-line-subtle px-4 py-6 text-center text-xs text-ink-muted">
                    {messages.hiddenText.glossaryEmpty}
                  </div>
                ) : filteredGlossary.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-line-subtle px-4 py-5 text-center text-xs text-ink-muted">
                    {messages.hiddenText.glossaryEmptySearch}
                  </div>
                ) : (
                  <ul className="studio-scrollbar max-h-[196px] divide-y divide-line-subtle overflow-y-auto rounded-lg border border-line-subtle bg-surface-input">
                    {filteredGlossary.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs"
                      >
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="font-medium text-ink-primary">{item.source}</span>
                          <span className="text-ink-muted" aria-hidden="true">
                            →
                          </span>
                          <span className="font-medium text-studio-emerald">{item.target}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveTerm(item.id)}
                          aria-label={t(messages.hiddenText.removeTermAria, { term: item.source })}
                          className="studio-btn flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-studio-crimson-soft hover:text-studio-crimson"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )
      ) : (
        <div
          ref={scrollContainerRef}
          className="studio-scrollbar max-h-[340px] overflow-y-auto px-6 py-5"
        >
          <div className="mx-auto max-w-[65ch] space-y-3">
            {paragraphs.length === 0 ? (
              <p className="text-sm text-ink-muted">{messages.hiddenText.noTextAvailable}</p>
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
                        ? "border-accent-amber bg-surface-raised/60 text-ink-primary"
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
                                  ? "rounded bg-accent-amber-soft px-0.5 text-ink-primary"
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
