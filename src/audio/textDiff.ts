export interface TextDiffChange {
  id: string;
  original: string;
  revised: string;
  start: number;
  end: number;
}

interface TextToken {
  text: string;
  start: number;
  end: number;
  isSpace: boolean;
}

interface DiffOp {
  type: "equal" | "delete" | "insert";
  origIdx: number;
  revIdx: number;
}

interface RawHunk {
  origStart: number;
  origEnd: number;
  revStart: number;
  revEnd: number;
}

interface SpanChange {
  original: string;
  revised: string;
  start: number;
  end: number;
}

const TOKEN_PATTERN = /([\p{L}\p{M}\p{N}_]+(?:['’][\p{L}\p{M}\p{N}_]+)*)|(\s+)|([^\p{L}\p{M}\p{N}_\s])/gu;
const MAX_MYERS_EDIT_DISTANCE = 1500;

function tokenizeText(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TOKEN_PATTERN.exec(text)) !== null) {
    const value = match[0];
    const start = match.index;
    tokens.push({
      text: value,
      start,
      end: start + value.length,
      isSpace: match[2] !== undefined,
    });
  }

  return tokens;
}

function diffTokensMyers(
  orig: TextToken[],
  rev: TextToken[],
  origOffset: number,
  revOffset: number
): DiffOp[] {
  const n = orig.length;
  const m = rev.length;

  if (n === 0 && m === 0) {
    return [];
  }

  if (n === 0) {
    return rev.map((_, idx) => ({
      type: "insert" as const,
      origIdx: origOffset,
      revIdx: revOffset + idx,
    }));
  }

  if (m === 0) {
    return orig.map((_, idx) => ({
      type: "delete" as const,
      origIdx: origOffset + idx,
      revIdx: revOffset,
    }));
  }

  const maxD = Math.min(n + m, MAX_MYERS_EDIT_DISTANCE);
  const vSize = 2 * maxD + 1;
  const v = new Int32Array(vSize);
  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= maxD; d++) {
    const snapshot = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[maxD + k - 1] < v[maxD + k + 1])) {
        x = v[maxD + k + 1];
      } else {
        x = v[maxD + k - 1] + 1;
      }

      let y = x - k;
      while (x < n && y < m && orig[x].text === rev[y].text) {
        x += 1;
        y += 1;
      }

      v[maxD + k] = x;
      snapshot[d + k] = x;

      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }

    trace.push(snapshot);
    if (foundD >= 0) {
      break;
    }
  }

  if (foundD < 0) {
    const fallback: DiffOp[] = [];
    for (let i = 0; i < n; i++) {
      fallback.push({ type: "delete", origIdx: origOffset + i, revIdx: revOffset });
    }
    for (let j = 0; j < m; j++) {
      fallback.push({ type: "insert", origIdx: origOffset + n, revIdx: revOffset + j });
    }
    return fallback;
  }

  const reversedOps: DiffOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d--) {
    const prev = trace[d - 1];
    const k = x - y;
    let prevK: number;

    if (k === -d || (k !== d && prev[d - 1 + (k - 1)] < prev[d - 1 + (k + 1)])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }

    const prevX = prev[d - 1 + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      reversedOps.push({ type: "equal", origIdx: origOffset + x, revIdx: revOffset + y });
    }

    if (x === prevX) {
      y -= 1;
      reversedOps.push({ type: "insert", origIdx: origOffset + x, revIdx: revOffset + y });
    } else {
      x -= 1;
      reversedOps.push({ type: "delete", origIdx: origOffset + x, revIdx: revOffset + y });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    reversedOps.push({ type: "equal", origIdx: origOffset + x, revIdx: revOffset + y });
  }

  reversedOps.reverse();
  return reversedOps;
}

function groupOpsIntoHunks(ops: DiffOp[]): RawHunk[] {
  const hunks: RawHunk[] = [];
  let i = 0;

  while (i < ops.length) {
    if (ops[i].type === "equal") {
      i += 1;
      continue;
    }

    let origStart = Number.POSITIVE_INFINITY;
    let origEnd = -1;
    let revStart = Number.POSITIVE_INFINITY;
    let revEnd = -1;
    let fallbackOrig = ops[i].origIdx;
    let fallbackRev = ops[i].revIdx;

    while (i < ops.length && ops[i].type !== "equal") {
      const op = ops[i];
      if (op.type === "delete") {
        origStart = Math.min(origStart, op.origIdx);
        origEnd = Math.max(origEnd, op.origIdx + 1);
      } else {
        revStart = Math.min(revStart, op.revIdx);
        revEnd = Math.max(revEnd, op.revIdx + 1);
      }
      i += 1;
    }

    if (origEnd < 0) {
      origStart = fallbackOrig;
      origEnd = fallbackOrig;
    }
    if (revEnd < 0) {
      revStart = fallbackRev;
      revEnd = fallbackRev;
    }

    hunks.push({ origStart, origEnd, revStart, revEnd });
  }

  return hunks;
}

function sliceTokens(text: string, tokens: TextToken[], startIdx: number, endIdx: number): string {
  if (startIdx >= endIdx || startIdx < 0 || endIdx > tokens.length) {
    return "";
  }
  return text.slice(tokens[startIdx].start, tokens[endIdx - 1].end);
}

function tokenBoundaryOffset(text: string, tokens: TextToken[], tokenIdx: number): number {
  if (tokens.length === 0) {
    return 0;
  }
  if (tokenIdx <= 0) {
    return tokens[0].start;
  }
  if (tokenIdx >= tokens.length) {
    return text.length;
  }
  return tokens[tokenIdx].start;
}

function isWhitespaceOnly(text: string): boolean {
  return text.trim().length === 0;
}

function trimCommonSpanEdges(span: SpanChange): SpanChange {
  let { original, revised, start, end } = span;

  let prefix = 0;
  const maxPrefix = Math.min(original.length, revised.length);
  while (
    prefix < maxPrefix &&
    revised.length - prefix > 1 &&
    original.charCodeAt(prefix) === revised.charCodeAt(prefix) &&
    /\s/.test(original[prefix])
  ) {
    prefix += 1;
  }

  if (prefix > 0) {
    original = original.slice(prefix);
    revised = revised.slice(prefix);
    start += prefix;
  }

  let suffix = 0;
  const maxSuffix = Math.min(original.length, revised.length);
  while (
    suffix < maxSuffix &&
    revised.length - suffix > 1 &&
    original.charCodeAt(original.length - 1 - suffix) ===
      revised.charCodeAt(revised.length - 1 - suffix) &&
    /\s/.test(original[original.length - 1 - suffix])
  ) {
    suffix += 1;
  }

  if (suffix > 0) {
    original = original.slice(0, original.length - suffix);
    revised = revised.slice(0, revised.length - suffix);
    end -= suffix;
  }

  return { original, revised, start, end };
}

function findRightAnchorToken(
  revTokens: TextToken[],
  fromIdx: number,
  maxExclusiveIdx: number
): number {
  for (let i = fromIdx; i < maxExclusiveIdx; i++) {
    if (!revTokens[i].isSpace) {
      return i;
    }
  }
  return -1;
}

function findLeftAnchorToken(
  revTokens: TextToken[],
  beforeIdx: number,
  minInclusiveIdx: number
): number {
  for (let i = beforeIdx - 1; i >= minInclusiveIdx; i--) {
    if (!revTokens[i].isSpace) {
      return i;
    }
  }
  return -1;
}

export function computeInlineTextChanges(
  originalText: string,
  revisedText: string
): TextDiffChange[] {
  if (
    originalText === revisedText ||
    revisedText.length === 0 ||
    originalText.trimEnd() === revisedText.trimEnd()
  ) {
    return [];
  }

  const origTokens = tokenizeText(originalText);
  const revTokens = tokenizeText(revisedText);

  let prefixLen = 0;
  const minTokens = Math.min(origTokens.length, revTokens.length);
  while (prefixLen < minTokens && origTokens[prefixLen].text === revTokens[prefixLen].text) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minTokens - prefixLen &&
    origTokens[origTokens.length - 1 - suffixLen].text ===
      revTokens[revTokens.length - 1 - suffixLen].text
  ) {
    suffixLen += 1;
  }

  const origMid = origTokens.slice(prefixLen, origTokens.length - suffixLen);
  const revMid = revTokens.slice(prefixLen, revTokens.length - suffixLen);
  const ops = diffTokensMyers(origMid, revMid, prefixLen, prefixLen);
  const rawHunks = groupOpsIntoHunks(ops);

  const filteredHunks = rawHunks.filter((hunk) => {
    const origSlice = sliceTokens(originalText, origTokens, hunk.origStart, hunk.origEnd);
    const revSlice = sliceTokens(revisedText, revTokens, hunk.revStart, hunk.revEnd);
    return !(isWhitespaceOnly(origSlice) && isWhitespaceOnly(revSlice));
  });

  if (filteredHunks.length === 0) {
    return [];
  }

  const resolvedSpans: SpanChange[] = [];
  let minAvailableRevToken = 0;

  for (let h = 0; h < filteredHunks.length; h++) {
    const hunk = filteredHunks[h];
    const origSlice = sliceTokens(originalText, origTokens, hunk.origStart, hunk.origEnd);

    if (hunk.revStart < hunk.revEnd) {
      const start = revTokens[hunk.revStart].start;
      const end = revTokens[hunk.revEnd - 1].end;
      const revSlice = revisedText.slice(start, end);
      if (!isWhitespaceOnly(revSlice)) {
        const trimmed = trimCommonSpanEdges({
          original: origSlice,
          revised: revSlice,
          start,
          end,
        });

        if (trimmed.end > trimmed.start && trimmed.original !== trimmed.revised) {
          resolvedSpans.push(trimmed);
        }
        minAvailableRevToken = Math.max(minAvailableRevToken, hunk.revEnd);
        continue;
      }
    }

    const revSpanStartOffset =
      hunk.revStart < hunk.revEnd
        ? revTokens[hunk.revStart].start
        : tokenBoundaryOffset(revisedText, revTokens, hunk.revStart);
    const revSpanEndOffset =
      hunk.revStart < hunk.revEnd ? revTokens[hunk.revEnd - 1].end : revSpanStartOffset;
    const nextHunkRevStart =
      h + 1 < filteredHunks.length ? filteredHunks[h + 1].revStart : revTokens.length;

    const rightAnchor = findRightAnchorToken(revTokens, hunk.revEnd, nextHunkRevStart);
    if (rightAnchor >= 0) {
      const anchorEnd = revTokens[rightAnchor].end;
      const rightBridge = revisedText.slice(revSpanEndOffset, anchorEnd);
      const revisedFull = revisedText.slice(revSpanStartOffset, anchorEnd);
      const trimmed = trimCommonSpanEdges({
        original: origSlice + rightBridge,
        revised: revisedFull,
        start: revSpanStartOffset,
        end: anchorEnd,
      });
      if (trimmed.end > trimmed.start && trimmed.original !== trimmed.revised) {
        resolvedSpans.push(trimmed);
        minAvailableRevToken = Math.max(minAvailableRevToken, rightAnchor + 1);
        continue;
      }
    }

    const leftAnchor = findLeftAnchorToken(revTokens, hunk.revStart, minAvailableRevToken);
    if (leftAnchor >= 0) {
      const anchorStart = revTokens[leftAnchor].start;
      const leftBridge = revisedText.slice(anchorStart, revSpanStartOffset);
      const revisedFull = revisedText.slice(anchorStart, revSpanEndOffset);
      const trimmed = trimCommonSpanEdges({
        original: leftBridge + origSlice,
        revised: revisedFull,
        start: anchorStart,
        end: revSpanEndOffset,
      });
      if (trimmed.end > trimmed.start && trimmed.original !== trimmed.revised) {
        resolvedSpans.push(trimmed);
        minAvailableRevToken = Math.max(minAvailableRevToken, hunk.revEnd);
        continue;
      }
    }

    if (resolvedSpans.length > 0) {
      const prev = resolvedSpans[resolvedSpans.length - 1];
      const bridge = revisedText.slice(prev.end, revSpanStartOffset);
      prev.original = prev.original + bridge + origSlice;
      prev.revised =
        prev.revised + bridge + revisedText.slice(revSpanStartOffset, revSpanEndOffset);
      prev.end = revSpanEndOffset;
      minAvailableRevToken = Math.max(minAvailableRevToken, hunk.revEnd);
      continue;
    }

    if (h + 1 < filteredHunks.length) {
      filteredHunks[h + 1] = {
        origStart: hunk.origStart,
        origEnd: filteredHunks[h + 1].origEnd,
        revStart: hunk.revStart,
        revEnd: filteredHunks[h + 1].revEnd,
      };
      continue;
    }

    if (revSpanEndOffset > revSpanStartOffset) {
      const trimmed = trimCommonSpanEdges({
        original: origSlice,
        revised: revisedText.slice(revSpanStartOffset, revSpanEndOffset),
        start: revSpanStartOffset,
        end: revSpanEndOffset,
      });
      if (trimmed.end > trimmed.start && trimmed.original !== trimmed.revised) {
        resolvedSpans.push(trimmed);
      }
    }
  }

  const merged: SpanChange[] = [];
  for (let i = 0; i < resolvedSpans.length; i++) {
    const curr = resolvedSpans[i];
    if (curr.end <= curr.start || curr.start < 0 || curr.end > revisedText.length) {
      continue;
    }
    if (
      revisedText.slice(curr.start, curr.end) !== curr.revised ||
      curr.original === curr.revised ||
      (isWhitespaceOnly(curr.original) && isWhitespaceOnly(curr.revised))
    ) {
      continue;
    }

    if (merged.length > 0 && curr.start < merged[merged.length - 1].end) {
      const prev = merged[merged.length - 1];
      if (curr.end > prev.end) {
        const extra = revisedText.slice(prev.end, curr.end);
        prev.original = prev.original + extra;
        prev.revised = prev.revised + extra;
        prev.end = curr.end;
      }
      continue;
    }

    merged.push(curr);
  }

  return merged.map((span, idx) => ({
    id: `change-${idx}-${span.start}`,
    original: span.original,
    revised: span.revised,
    start: span.start,
    end: span.end,
  }));
}

export function revertInlineTextChange(
  currentText: string,
  changes: TextDiffChange[],
  changeId: string
): { text: string; changes: TextDiffChange[] } {
  const targetIdx = changes.findIndex((c) => c.id === changeId);
  if (targetIdx < 0) {
    return { text: currentText, changes };
  }

  const target = changes[targetIdx];
  if (
    target.start < 0 ||
    target.end > currentText.length ||
    target.start > target.end ||
    currentText.slice(target.start, target.end) !== target.revised
  ) {
    return { text: currentText, changes };
  }

  const nextText =
    currentText.slice(0, target.start) + target.original + currentText.slice(target.end);
  const delta = target.original.length - (target.end - target.start);
  const nextChanges: TextDiffChange[] = [];

  for (let i = 0; i < changes.length; i++) {
    if (i === targetIdx) {
      continue;
    }
    const c = changes[i];
    const start = i > targetIdx ? c.start + delta : c.start;
    const end = i > targetIdx ? c.end + delta : c.end;
    if (
      start >= 0 &&
      end <= nextText.length &&
      end > start &&
      nextText.slice(start, end) === c.revised
    ) {
      nextChanges.push({
        ...c,
        start,
        end,
      });
    }
  }

  return { text: nextText, changes: nextChanges };
}

export function reconcileChangesAfterEdit(
  prevText: string,
  nextText: string,
  changes: TextDiffChange[]
): TextDiffChange[] {
  if (changes.length === 0) {
    return [];
  }

  if (prevText === nextText) {
    return changes.filter(
      (c) =>
        c.start >= 0 &&
        c.end <= nextText.length &&
        c.end > c.start &&
        nextText.slice(c.start, c.end) === c.revised
    );
  }

  const minLen = Math.min(prevText.length, nextText.length);
  let editStart = 0;
  while (editStart < minLen && prevText.charCodeAt(editStart) === nextText.charCodeAt(editStart)) {
    editStart += 1;
  }

  let editEndPrev = prevText.length;
  let editEndNext = nextText.length;
  while (
    editEndPrev > editStart &&
    editEndNext > editStart &&
    prevText.charCodeAt(editEndPrev - 1) === nextText.charCodeAt(editEndNext - 1)
  ) {
    editEndPrev -= 1;
    editEndNext -= 1;
  }

  const delta = nextText.length - prevText.length;
  const kept: TextDiffChange[] = [];

  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];

    if (c.end <= editStart) {
      if (
        c.start >= 0 &&
        c.end <= nextText.length &&
        c.end > c.start &&
        nextText.slice(c.start, c.end) === c.revised
      ) {
        kept.push({ ...c });
      }
      continue;
    }

    if (c.start >= editEndPrev) {
      const start = c.start + delta;
      const end = c.end + delta;
      if (
        start >= 0 &&
        end <= nextText.length &&
        end > start &&
        nextText.slice(start, end) === c.revised
      ) {
        kept.push({ ...c, start, end });
      }
    }
  }

  return kept;
}
