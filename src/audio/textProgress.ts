import { getCatalog } from "../i18n";
import type { TextChunkMeta, WordTiming } from "../types/app";

const TURKISH_CHAR_MAP: Readonly<Record<string, string>> = {
  "ç": "c",
  "Ç": "c",
  "ğ": "g",
  "Ğ": "g",
  "ı": "i",
  "İ": "i",
  "I": "i",
  "ö": "o",
  "Ö": "o",
  "ş": "s",
  "Ş": "s",
  "ü": "u",
  "Ü": "u",
};

const ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "eg",
  "ie",
  "fig",
  "no",
  "vol",
  "sn",
  "vb",
  "vd",
  "av",
  "alb",
  "org",
  "yrb",
  "yb",
  "bn",
  "yzb",
  "tgm",
  "ast",
  "bkz",
  "yy",
  "md",
  "sh",
  "tel",
]);

export interface SentenceSpan {
  paragraphIndex: number;
  sentenceIndex: number;
  text: string;
  weight: number;
  startSec: number;
  endSec: number;
  startRatio: number;
  endRatio: number;
}

export interface ParagraphSpan {
  paragraphIndex: number;
  sentences: string[];
  weight: number;
  startSec: number;
  endSec: number;
  startRatio: number;
  endRatio: number;
}

export type TextSyncMode = "word-timings" | "chunk-calibrated" | "speech-weighted";

export interface TextTimeline {
  mode: TextSyncMode;
  totalDurationSec: number;
  paragraphs: ParagraphSpan[];
  sentences: SentenceSpan[];
}

export interface TextSyncPosition {
  paragraphIndex: number;
  sentenceIndex: number;
  paragraphProgress: number;
  mode: TextSyncMode;
}

export interface TextSyncInput {
  paragraphs: string[];
  currentSec?: number;
  durationSec?: number;
  progressRatio?: number;
  chunks?: TextChunkMeta[];
}

function sanitizeToAsciiSlugWords(text: string): string[] {
  let mapped = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    mapped += TURKISH_CHAR_MAP[ch] ?? ch;
  }

  const normalized = mapped
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

  if (normalized.length === 0) {
    return [];
  }

  return normalized.split(/\s+/);
}

function normalizeTokenForAlignment(raw: string): string {
  let mapped = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    mapped += TURKISH_CHAR_MAP[ch] ?? ch;
  }

  return mapped
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function isAbbreviationBeforeDot(text: string, dotIndex: number): boolean {
  let start = dotIndex - 1;
  while (start >= 0 && /[\p{L}\p{M}.]/u.test(text[start])) {
    start -= 1;
  }
  const token = text.slice(start + 1, dotIndex);
  if (token.length === 0) {
    return false;
  }

  const cleaned = normalizeTokenForAlignment(token);
  if (ABBREVIATIONS.has(cleaned)) {
    return true;
  }

  if (/^[\p{L}]\p{M}*$/u.test(token)) {
    return true;
  }

  if (/^([\p{L}]\p{M}*\.)+[\p{L}]\p{M}*$/u.test(token)) {
    return true;
  }

  return false;
}

export function splitParagraphs(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (normalized.length === 0) {
    return [];
  }

  const byBlankLines = normalized
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (byBlankLines.length > 1) {
    return byBlankLines;
  }

  return normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

export function splitSentences(paragraph: string): string[] {
  if (paragraph.length === 0) {
    return [];
  }

  const sentences: string[] = [];
  let start = 0;
  let i = 0;

  while (i < paragraph.length) {
    const ch = paragraph[i];

    if (ch === "." || ch === "!" || ch === "?" || ch === "…") {
      if (ch === ".") {
        const prev = i > 0 ? paragraph[i - 1] : "";
        const next = i + 1 < paragraph.length ? paragraph[i + 1] : "";
        if (/\d/.test(prev) && /\d/.test(next)) {
          i += 1;
          continue;
        }
        if (isAbbreviationBeforeDot(paragraph, i)) {
          i += 1;
          continue;
        }
      }

      let end = i + 1;
      while (end < paragraph.length && (paragraph[end] === "." || paragraph[end] === "!" || paragraph[end] === "?" || paragraph[end] === "…")) {
        end += 1;
      }
      while (end < paragraph.length && /["'”’)\]]/.test(paragraph[end])) {
        end += 1;
      }

      if (end < paragraph.length && /\s/.test(paragraph[end])) {
        let wsEnd = end;
        while (wsEnd < paragraph.length && /\s/.test(paragraph[wsEnd])) {
          wsEnd += 1;
        }
        if (wsEnd < paragraph.length) {
          const segment = paragraph.slice(start, wsEnd);
          if (segment.trim().length > 0) {
            sentences.push(segment);
          }
          start = wsEnd;
          i = wsEnd;
          continue;
        }
      }

      i = end;
      continue;
    }

    i += 1;
  }

  if (start < paragraph.length) {
    const tail = paragraph.slice(start);
    if (tail.trim().length > 0) {
      sentences.push(tail);
    } else if (sentences.length > 0) {
      sentences[sentences.length - 1] += tail;
    }
  }

  return sentences.length > 0 ? sentences : [paragraph];
}

function hasProseStructure(text: string): boolean {
  return /[\s.,!?;:…—–\-()0-9%$€£₺¥&/+]/.test(text);
}

function isMostlyUppercase(text: string): boolean {
  let upper = 0;
  let lower = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\p{Lu}/u.test(ch)) {
      upper += 1;
    } else if (/\p{Ll}/u.test(ch)) {
      lower += 1;
    }
  }
  return upper >= 8 && upper > lower * 2;
}

export function estimateSpokenWeight(
  text: string,
  options?: { isParagraphBreak?: boolean }
): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 1;
  }

  if (!hasProseStructure(trimmed)) {
    return Math.max(1, trimmed.length);
  }

  const allCapsParagraph = isMostlyUppercase(trimmed);
  const tokens = trimmed.split(/\s+/).filter((t) => t.length > 0);
  let weight = 0;

  if (tokens.length > 1) {
    weight += (tokens.length - 1) * 1.8;
  }

  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t];
    const cleanAlpha = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    const isAcronym =
      !allCapsParagraph &&
      cleanAlpha.length >= 2 &&
      cleanAlpha.length <= 5 &&
      /^[\p{Lu}]+$/u.test(cleanAlpha);

    let i = 0;
    while (i < token.length) {
      const ch = token[i];

      if (/\d/.test(ch)) {
        weight += 3.2;
        i += 1;
        continue;
      }

      if ((ch === "." || ch === ",") && i > 0 && i + 1 < token.length && /\d/.test(token[i - 1]) && /\d/.test(token[i + 1])) {
        weight += 2.5;
        i += 1;
        continue;
      }

      if (ch === "%") {
        weight += 7.0;
        i += 1;
        continue;
      }

      if (ch === "$" || ch === "€" || ch === "£" || ch === "₺" || ch === "¥") {
        weight += 6.5;
        i += 1;
        continue;
      }

      if (ch === "&" || ch === "+" || ch === "=" || ch === "/") {
        weight += 4.5;
        i += 1;
        continue;
      }

      if (ch === "." || ch === "!" || ch === "?" || ch === "…") {
        let j = i;
        while (j < token.length && (token[j] === "." || token[j] === "!" || token[j] === "?" || token[j] === "…")) {
          j += 1;
        }
        const isDot = ch === "." && j === i + 1;
        const isAbbrev = isDot && isAbbreviationBeforeDot(token, i);
        if (!isAbbrev) {
          weight += 6.5;
        }
        i = j;
        continue;
      }

      if (ch === ";" || ch === ":" || ch === "—" || ch === "–") {
        weight += 4.5;
        i += 1;
        continue;
      }

      if (ch === "," || ch === "(" || ch === ")") {
        weight += 3.0;
        i += 1;
        continue;
      }

      if (ch === "-" && token === "-") {
        weight += 4.0;
        i += 1;
        continue;
      }

      if (/\p{L}/u.test(ch)) {
        weight += isAcronym ? 2.6 : 1.0;
        i += 1;
        continue;
      }

      i += 1;
    }
  }

  if (options?.isParagraphBreak) {
    weight += 7.5;
  }

  return Math.max(1, weight);
}

interface TextWordRef {
  globalSentenceIdx: number;
  norm: string;
}

function extractNormalizedWords(text: string): string[] {
  const rawMatches = text.match(/[\p{L}\p{M}\p{N}]+/gu);
  if (!rawMatches) {
    return [];
  }
  const out: string[] = [];
  for (let i = 0; i < rawMatches.length; i++) {
    const norm = normalizeTokenForAlignment(rawMatches[i]);
    if (norm.length > 0) {
      out.push(norm);
    }
  }
  return out;
}

function flattenWordTimings(chunks?: TextChunkMeta[]): WordTiming[] {
  if (!chunks || chunks.length === 0) {
    return [];
  }
  const out: WordTiming[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const list = chunks[i].wordTimings;
    if (!list || list.length === 0) {
      continue;
    }
    for (let j = 0; j < list.length; j++) {
      const item = list[j];
      if (
        Number.isFinite(item.startSec) &&
        Number.isFinite(item.endSec) &&
        item.startSec >= 0 &&
        item.endSec >= item.startSec
      ) {
        out.push(item);
      }
    }
  }
  out.sort((a, b) => a.startSec - b.startSec);
  return out;
}

function alignSentencesWithWordTimings(
  sentences: SentenceSpan[],
  wordTimings: WordTiming[],
  totalDurationSec: number
): boolean {
  if (sentences.length === 0 || wordTimings.length === 0) {
    return false;
  }

  const textWords: TextWordRef[] = [];
  for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
    const words = extractNormalizedWords(sentences[sIdx].text);
    for (let w = 0; w < words.length; w++) {
      textWords.push({ globalSentenceIdx: sIdx, norm: words[w] });
    }
  }

  if (textWords.length === 0) {
    return false;
  }

  const normTimings: Array<{ norm: string; startSec: number; endSec: number }> = [];
  for (let i = 0; i < wordTimings.length; i++) {
    const parts = extractNormalizedWords(wordTimings[i].text);
    if (parts.length === 0) {
      continue;
    }
    if (parts.length === 1) {
      normTimings.push({
        norm: parts[0],
        startSec: wordTimings[i].startSec,
        endSec: wordTimings[i].endSec,
      });
    } else {
      const span = Math.max(0, wordTimings[i].endSec - wordTimings[i].startSec);
      const step = span / parts.length;
      for (let p = 0; p < parts.length; p++) {
        normTimings.push({
          norm: parts[p],
          startSec: wordTimings[i].startSec + p * step,
          endSec: wordTimings[i].startSec + (p + 1) * step,
        });
      }
    }
  }

  if (normTimings.length === 0) {
    return false;
  }

  const sentenceStarts = new Array<number | null>(sentences.length).fill(null);
  const sentenceEnds = new Array<number | null>(sentences.length).fill(null);

  let twIdx = 0;
  let wtIdx = 0;
  let matchedCount = 0;
  const maxLookaheadText = 6;
  const maxLookaheadTiming = 5;

  while (twIdx < textWords.length && wtIdx < normTimings.length) {
    if (textWords[twIdx].norm === normTimings[wtIdx].norm) {
      const sIdx = textWords[twIdx].globalSentenceIdx;
      const tStart = normTimings[wtIdx].startSec;
      const tEnd = normTimings[wtIdx].endSec;
      if (sentenceStarts[sIdx] === null || tStart < sentenceStarts[sIdx]!) {
        sentenceStarts[sIdx] = tStart;
      }
      if (sentenceEnds[sIdx] === null || tEnd > sentenceEnds[sIdx]!) {
        sentenceEnds[sIdx] = tEnd;
      }
      matchedCount += 1;
      twIdx += 1;
      wtIdx += 1;
      continue;
    }

    let bestDt = -1;
    let bestDw = -1;
    let bestCost = Number.POSITIVE_INFINITY;

    for (let dt = 0; dt <= maxLookaheadText && twIdx + dt < textWords.length; dt++) {
      for (let dw = 0; dw <= maxLookaheadTiming && wtIdx + dw < normTimings.length; dw++) {
        if (dt === 0 && dw === 0) {
          continue;
        }
        if (textWords[twIdx + dt].norm === normTimings[wtIdx + dw].norm) {
          const cost = dt + dw;
          if (cost < bestCost) {
            bestCost = cost;
            bestDt = dt;
            bestDw = dw;
          }
        }
      }
    }

    if (bestDt >= 0 && bestDw >= 0) {
      twIdx += bestDt;
      wtIdx += bestDw;
    } else {
      twIdx += 1;
      wtIdx += 1;
    }
  }

  const minRequired = textWords.length <= 4 ? 1 : Math.ceil(textWords.length * 0.25);
  if (matchedCount < minRequired) {
    return false;
  }

  const lastWordEnd = normTimings[normTimings.length - 1].endSec;
  const effectiveEnd = Math.max(totalDurationSec, lastWordEnd, 0.001);

  let idx = 0;
  while (idx < sentences.length) {
    if (sentenceStarts[idx] !== null && sentenceEnds[idx] !== null) {
      idx += 1;
      continue;
    }

    const gapStart = idx;
    while (idx < sentences.length && (sentenceStarts[idx] === null || sentenceEnds[idx] === null)) {
      idx += 1;
    }
    const gapEnd = idx;

    const prevEnd =
      gapStart > 0 && sentenceEnds[gapStart - 1] !== null
        ? sentenceEnds[gapStart - 1]!
        : 0;
    const nextStart =
      gapEnd < sentences.length && sentenceStarts[gapEnd] !== null
        ? sentenceStarts[gapEnd]!
        : effectiveEnd;
    const available = Math.max(0, nextStart - prevEnd);

    let gapWeight = 0;
    for (let k = gapStart; k < gapEnd; k++) {
      gapWeight += sentences[k].weight;
    }
    gapWeight = Math.max(1, gapWeight);

    let cursor = prevEnd;
    for (let k = gapStart; k < gapEnd; k++) {
      const slice = (sentences[k].weight / gapWeight) * available;
      sentenceStarts[k] = cursor;
      sentenceEnds[k] = cursor + slice;
      cursor += slice;
    }
  }

  let prevStart = 0;
  let prevEnd = 0;
  for (let i = 0; i < sentences.length; i++) {
    const rawStart = Math.max(prevStart, sentenceStarts[i] ?? prevStart);
    const rawEnd = Math.max(rawStart, prevEnd, sentenceEnds[i] ?? rawStart);
    sentences[i].startSec = rawStart;
    sentences[i].endSec = rawEnd;
    sentences[i].startRatio = rawStart / effectiveEnd;
    sentences[i].endRatio = rawEnd / effectiveEnd;
    prevStart = rawStart;
    prevEnd = rawEnd;
  }

  return true;
}

interface CalibratedChunk {
  index: number;
  normText: string;
  normStart: number;
  normEnd: number;
  startSec: number;
  durationSec: number;
  activeStartSec: number;
  activeEndSec: number;
}

function extractCalibratedChunks(chunks?: TextChunkMeta[]): CalibratedChunk[] {
  if (!chunks || chunks.length === 0) {
    return [];
  }

  const out: CalibratedChunk[] = [];
  let cursor = 0;

  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (
      typeof c.startSec !== "number" ||
      typeof c.durationSec !== "number" ||
      !Number.isFinite(c.startSec) ||
      !Number.isFinite(c.durationSec) ||
      c.durationSec <= 0
    ) {
      continue;
    }

    const normText = c.text.replace(/\s+/g, " ").trim();
    const normStart = cursor;
    const normEnd = normStart + normText.length;
    cursor = normEnd + 1;

    const chunkEnd = c.startSec + c.durationSec;
    const rawActiveStart =
      typeof c.speechStartSec === "number" && Number.isFinite(c.speechStartSec)
        ? Math.max(c.startSec, Math.min(chunkEnd, c.speechStartSec))
        : c.startSec;
    const rawActiveEnd =
      typeof c.speechEndSec === "number" && Number.isFinite(c.speechEndSec)
        ? Math.max(rawActiveStart, Math.min(chunkEnd, c.speechEndSec))
        : chunkEnd;
    const hasMeaningfulWindow = rawActiveEnd - rawActiveStart >= Math.min(0.15, c.durationSec * 0.2);

    out.push({
      index: c.index,
      normText,
      normStart,
      normEnd,
      startSec: c.startSec,
      durationSec: c.durationSec,
      activeStartSec: hasMeaningfulWindow ? rawActiveStart : c.startSec,
      activeEndSec: hasMeaningfulWindow ? rawActiveEnd : chunkEnd,
    });
  }

  return out;
}

function assignSentencesToChunks(
  sentences: SentenceSpan[],
  calibrated: CalibratedChunk[]
): number[] {
  if (calibrated.length <= 1) {
    return new Array<number>(sentences.length).fill(0);
  }

  const combined = calibrated.map((c) => c.normText).join(" ");
  const totalLen = Math.max(1, combined.length);
  const assignments = new Array<number>(sentences.length).fill(0);

  let searchCursor = 0;
  let totalSentenceChars = 0;
  for (let i = 0; i < sentences.length; i++) {
    totalSentenceChars += sentences[i].text.trim().length;
  }
  totalSentenceChars = Math.max(1, totalSentenceChars);

  let consumedChars = 0;
  let prevOwner = 0;

  for (let i = 0; i < sentences.length; i++) {
    const normSent = sentences[i].text.replace(/\s+/g, " ").trim();
    const probe = normSent.slice(0, 40);
    let matchPos = -1;

    if (probe.length > 0) {
      matchPos = combined.indexOf(probe, searchCursor);
      if (matchPos < 0 && probe.length > 16) {
        matchPos = combined.indexOf(probe.slice(0, 16), searchCursor);
      }
    }

    const expectedPos = Math.floor(
      ((consumedChars + normSent.length / 2) / totalSentenceChars) * totalLen
    );
    const maxLead = Math.max(240, Math.floor(totalLen * 0.25));
    if (matchPos >= 0 && matchPos > expectedPos + maxLead) {
      matchPos = -1;
    }

    let anchorPos: number;
    if (matchPos >= 0) {
      anchorPos = matchPos + Math.floor(normSent.length / 2);
      searchCursor = matchPos + Math.max(1, Math.min(normSent.length, probe.length));
    } else {
      anchorPos = expectedPos;
    }

    consumedChars += normSent.length;

    let owner = calibrated.length - 1;
    for (let c = 0; c < calibrated.length; c++) {
      if (anchorPos <= calibrated[c].normEnd) {
        owner = c;
        break;
      }
    }
    owner = Math.max(prevOwner, owner);
    prevOwner = owner;
    assignments[i] = owner;
  }

  return assignments;
}

export function buildTextTimeline(
  paragraphs: string[],
  chunks?: TextChunkMeta[],
  durationSec?: number
): TextTimeline {
  if (paragraphs.length === 0) {
    return {
      mode: "speech-weighted",
      totalDurationSec: durationSec && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
      paragraphs: [],
      sentences: [],
    };
  }

  const sentences: SentenceSpan[] = [];
  const paragraphSentenceLists: string[][] = [];
  const paragraphSentenceRanges: Array<{ start: number; end: number }> = [];

  for (let p = 0; p < paragraphs.length; p++) {
    const pSentences = splitSentences(paragraphs[p]);
    paragraphSentenceLists.push(pSentences);
    const rangeStart = sentences.length;
    const isBreak = p < paragraphs.length - 1;

    for (let s = 0; s < pSentences.length; s++) {
      const isLastInPara = s === pSentences.length - 1;
      const weight = estimateSpokenWeight(pSentences[s], {
        isParagraphBreak: isBreak && isLastInPara,
      });
      sentences.push({
        paragraphIndex: p,
        sentenceIndex: s,
        text: pSentences[s],
        weight,
        startSec: 0,
        endSec: 0,
        startRatio: 0,
        endRatio: 0,
      });
    }

    paragraphSentenceRanges.push({ start: rangeStart, end: sentences.length });
  }

  const calibrated = extractCalibratedChunks(chunks);
  const wordTimings = flattenWordTimings(chunks);

  const calibratedEndSec =
    calibrated.length > 0
      ? calibrated[calibrated.length - 1].startSec + calibrated[calibrated.length - 1].durationSec
      : 0;
  const wordEndSec = wordTimings.length > 0 ? wordTimings[wordTimings.length - 1].endSec : 0;
  const safeDurationSec =
    typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : 0;

  let mode: TextSyncMode = "speech-weighted";
  let totalDurationSec = safeDurationSec > 0 ? safeDurationSec : Math.max(calibratedEndSec, wordEndSec);

  if (wordTimings.length > 0) {
    const refDuration = calibratedEndSec > 0 ? calibratedEndSec : Math.max(safeDurationSec, wordEndSec);
    if (alignSentencesWithWordTimings(sentences, wordTimings, refDuration)) {
      mode = "word-timings";
      totalDurationSec = Math.max(refDuration, sentences[sentences.length - 1].endSec);
    }
  }

  if (mode === "speech-weighted" && calibrated.length > 0) {
    mode = "chunk-calibrated";
    totalDurationSec = calibratedEndSec;
    const owners = assignSentencesToChunks(sentences, calibrated);

    for (let c = 0; c < calibrated.length; c++) {
      const chunk = calibrated[c];
      const memberIndices: number[] = [];
      let chunkWeight = 0;

      for (let s = 0; s < sentences.length; s++) {
        if (owners[s] === c) {
          memberIndices.push(s);
          chunkWeight += sentences[s].weight;
        }
      }

      if (memberIndices.length === 0) {
        continue;
      }

      const safeWeight = Math.max(1, chunkWeight);
      const windowDur = Math.max(0.001, chunk.activeEndSec - chunk.activeStartSec);
      let cursor = chunk.activeStartSec;

      for (let m = 0; m < memberIndices.length; m++) {
        const sIdx = memberIndices[m];
        const span = (sentences[sIdx].weight / safeWeight) * windowDur;
        sentences[sIdx].startSec = cursor;
        sentences[sIdx].endSec = cursor + span;
        sentences[sIdx].startRatio = totalDurationSec > 0 ? cursor / totalDurationSec : 0;
        sentences[sIdx].endRatio = totalDurationSec > 0 ? (cursor + span) / totalDurationSec : 0;
        cursor += span;
      }
    }
  }

  if (mode === "speech-weighted") {
    let totalWeight = 0;
    for (let s = 0; s < sentences.length; s++) {
      totalWeight += sentences[s].weight;
    }
    const safeTotalWeight = Math.max(1, totalWeight);
    const effectiveDur = totalDurationSec > 0 ? totalDurationSec : 1;

    let cumWeight = 0;
    for (let s = 0; s < sentences.length; s++) {
      const startRatio = cumWeight / safeTotalWeight;
      cumWeight += sentences[s].weight;
      const endRatio = cumWeight / safeTotalWeight;
      sentences[s].startRatio = startRatio;
      sentences[s].endRatio = endRatio;
      sentences[s].startSec = startRatio * effectiveDur;
      sentences[s].endSec = endRatio * effectiveDur;
    }
  }

  const paragraphSpans: ParagraphSpan[] = [];
  for (let p = 0; p < paragraphs.length; p++) {
    const range = paragraphSentenceRanges[p];
    const first = sentences[range.start];
    const last = sentences[range.end - 1];
    let pWeight = 0;
    for (let s = range.start; s < range.end; s++) {
      pWeight += sentences[s].weight;
    }
    paragraphSpans.push({
      paragraphIndex: p,
      sentences: paragraphSentenceLists[p],
      weight: pWeight,
      startSec: first ? first.startSec : 0,
      endSec: last ? last.endSec : 0,
      startRatio: first ? first.startRatio : 0,
      endRatio: last ? last.endRatio : 1,
    });
  }

  return {
    mode,
    totalDurationSec,
    paragraphs: paragraphSpans,
    sentences,
  };
}

export function resolveTextSyncPosition(
  timeline: TextTimeline,
  currentSec?: number,
  durationSec?: number,
  progressRatio?: number
): TextSyncPosition {
  const { sentences, paragraphs, mode, totalDurationSec } = timeline;
  if (sentences.length === 0 || paragraphs.length === 0) {
    return {
      paragraphIndex: 0,
      sentenceIndex: 0,
      paragraphProgress: 0,
      mode,
    };
  }

  const hasTime =
    typeof currentSec === "number" &&
    Number.isFinite(currentSec) &&
    ((typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0) ||
      totalDurationSec > 0);

  if (mode !== "speech-weighted" && hasTime) {
    const safeDur =
      typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
        ? durationSec
        : totalDurationSec;
    const clampedSec = Math.max(0, Math.min(safeDur, currentSec!));

    let effectiveSec = clampedSec;
    if (
      totalDurationSec > 0 &&
      safeDur > 0 &&
      Math.abs(totalDurationSec - safeDur) / safeDur > 0.05
    ) {
      effectiveSec = clampedSec * (totalDurationSec / safeDur);
    }

    if (effectiveSec <= sentences[0].startSec) {
      return {
        paragraphIndex: 0,
        sentenceIndex: 0,
        paragraphProgress: 0,
        mode,
      };
    }

    const last = sentences[sentences.length - 1];
    if (effectiveSec >= last.endSec || (safeDur > 0 && clampedSec >= safeDur)) {
      return {
        paragraphIndex: last.paragraphIndex,
        sentenceIndex: last.sentenceIndex,
        paragraphProgress: 1,
        mode,
      };
    }

    let low = 0;
    let high = sentences.length - 1;
    let best = 0;

    while (low <= high) {
      const mid = (low + high) >> 1;
      if (sentences[mid].startSec <= effectiveSec) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    const active = sentences[best];
    const pSpan = paragraphs[active.paragraphIndex];
    const pDur = Math.max(0.001, pSpan.endSec - pSpan.startSec);
    const paragraphProgress = Math.max(0, Math.min(1, (effectiveSec - pSpan.startSec) / pDur));

    return {
      paragraphIndex: active.paragraphIndex,
      sentenceIndex: active.sentenceIndex,
      paragraphProgress,
      mode,
    };
  }

  let ratio: number;
  if (typeof progressRatio === "number" && Number.isFinite(progressRatio)) {
    ratio = progressRatio;
  } else if (
    typeof currentSec === "number" &&
    Number.isFinite(currentSec) &&
    typeof durationSec === "number" &&
    Number.isFinite(durationSec) &&
    durationSec > 0
  ) {
    ratio = currentSec / durationSec;
  } else {
    ratio = 0;
  }

  const clampedRatio = Math.max(0, Math.min(1, ratio));
  if (clampedRatio <= 0) {
    return {
      paragraphIndex: 0,
      sentenceIndex: 0,
      paragraphProgress: 0,
      mode,
    };
  }

  if (clampedRatio >= 1) {
    const last = sentences[sentences.length - 1];
    return {
      paragraphIndex: last.paragraphIndex,
      sentenceIndex: last.sentenceIndex,
      paragraphProgress: 1,
      mode,
    };
  }

  let low = 0;
  let high = sentences.length - 1;
  let activeIdx = sentences.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (clampedRatio < sentences[mid].endRatio) {
      activeIdx = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  const active = sentences[activeIdx];
  const pSpan = paragraphs[active.paragraphIndex];
  const pSpanRatio = Math.max(1e-9, pSpan.endRatio - pSpan.startRatio);
  const paragraphProgress = Math.max(0, Math.min(1, (clampedRatio - pSpan.startRatio) / pSpanRatio));

  return {
    paragraphIndex: active.paragraphIndex,
    sentenceIndex: active.sentenceIndex,
    paragraphProgress,
    mode,
  };
}

export function computeTextSyncPosition(input: TextSyncInput): TextSyncPosition {
  const timeline = buildTextTimeline(input.paragraphs, input.chunks, input.durationSec);
  return resolveTextSyncPosition(
    timeline,
    input.currentSec,
    input.durationSec,
    input.progressRatio
  );
}

export function computeActiveParagraphIndex(
  paragraphs: string[],
  progressRatio: number,
  options?: {
    currentSec?: number;
    durationSec?: number;
    chunks?: TextChunkMeta[];
  }
): number {
  if (paragraphs.length <= 1) {
    return 0;
  }

  const pos = computeTextSyncPosition({
    paragraphs,
    progressRatio,
    currentSec: options?.currentSec,
    durationSec: options?.durationSec,
    chunks: options?.chunks,
  });

  return pos.paragraphIndex;
}

export function generateFallbackTitle(text: string, now?: Date): string {
  const date = now ?? new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const datePart = `${year}-${month}-${day}`;

  const words = sanitizeToAsciiSlugWords(text).slice(0, 4);
  const slug = words.length > 0 ? words.join("-") : getCatalog().audio.fallbackTitleSlug;

  return `${datePart}_${slug}`;
}
