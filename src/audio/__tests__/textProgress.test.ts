import { describe, expect, it } from "vitest";
import type { TextChunkMeta } from "../../types/app";
import {
  buildTextTimeline,
  computeActiveParagraphIndex,
  computeTextSyncPosition,
  estimateSpokenWeight,
  resolveTextSyncPosition,
  splitParagraphs,
  splitSentences,
} from "../textProgress";

describe("splitSentences", () => {
  it("preserves exact characters and avoids splitting on decimals or abbreviations", () => {
    const paragraph =
      "Dr. Yılmaz reported 45.8% growth in the U.S. economy. Prof. Demir agreed! Did Sn. Kaya confirm? Yes, e.g. via IMF data.";
    const sentences = splitSentences(paragraph);

    expect(sentences.join("")).toBe(paragraph);
    expect(sentences.length).toBe(4);
    expect(sentences[0]).toContain("Dr. Yılmaz");
    expect(sentences[0]).toContain("45.8%");
    expect(sentences[0]).toContain("U.S. economy.");
    expect(sentences[1]).toContain("Prof. Demir agreed!");
    expect(sentences[2]).toContain("Did Sn. Kaya confirm?");
    expect(sentences[3]).toContain("Yes, e.g. via IMF data.");
  });

  it("handles quotes, ellipses, and single-sentence paragraphs cleanly", () => {
    const quoted = 'The delegate stated "We must act now." The assembly applauded… Everyone stood.';
    const parts = splitSentences(quoted);
    expect(parts.join("")).toBe(quoted);
    expect(parts.length).toBe(3);

    expect(splitSentences("Single sentence without trailing period")).toEqual([
      "Single sentence without trailing period",
    ]);
    expect(splitSentences("")).toEqual([]);
  });
});

describe("estimateSpokenWeight", () => {
  it("weights numbers, percentages, currencies, acronyms, and pauses realistically", () => {
    const plain = "Alpha beta gamma delta.";
    const numeric = "In 2030, 45.8% of $1,250 goes to EU & NATO.";

    expect(estimateSpokenWeight(numeric) / numeric.length).toBeGreaterThan(
      estimateSpokenWeight(plain) / plain.length
    );

    const noPause = "This policy aims to improve energy access across Europe";
    const manyPauses = "This policy, however, aims—quite clearly—to improve: first, access; second, stability.";
    expect(estimateSpokenWeight(manyPauses) / manyPauses.length).toBeGreaterThan(
      estimateSpokenWeight(noPause) / noPause.length
    );

    const base = estimateSpokenWeight("Madam President,");
    const withBreak = estimateSpokenWeight("Madam President,", { isParagraphBreak: true });
    expect(withBreak).toBeGreaterThan(base + 5);
  });

  it("preserves exact character proportions for synthetic punctuationless tokens", () => {
    const paragraphs = ["a".repeat(10), "b".repeat(70), "c".repeat(20)];
    expect(estimateSpokenWeight(paragraphs[0], { isParagraphBreak: true })).toBe(10);
    expect(estimateSpokenWeight(paragraphs[1], { isParagraphBreak: true })).toBe(70);
    expect(estimateSpokenWeight(paragraphs[2], { isParagraphBreak: false })).toBe(20);
  });
});

describe("word-timings synchronization (Edge TTS)", () => {
  it("locks paragraphs and sentences to exact WordBoundary timestamps despite wildly varying WPM", () => {
    const paragraphs = [
      "Sayın Başkan, hoş geldiniz. İklim krizi büyüyor.",
      "2030 hedefleri artık acil. Hepimiz sorumluyuz.",
    ];

    const chunks: TextChunkMeta[] = [
      {
        index: 0,
        text: paragraphs.join("\n\n"),
        startChar: 0,
        endChar: paragraphs.join("\n\n").length,
        weight: 1,
        startSec: 0,
        durationSec: 20,
        wordTimings: [
          { startSec: 0.4, endSec: 0.9, text: "Sayın" },
          { startSec: 1.0, endSec: 1.8, text: "Başkan" },
          { startSec: 2.5, endSec: 3.1, text: "hoş" },
          { startSec: 3.2, endSec: 4.5, text: "geldiniz" },
          { startSec: 6.0, endSec: 6.8, text: "İklim" },
          { startSec: 6.9, endSec: 7.5, text: "krizi" },
          { startSec: 7.6, endSec: 12.0, text: "büyüyor" },
          { startSec: 14.0, endSec: 15.0, text: "2030" },
          { startSec: 15.1, endSec: 15.8, text: "hedefleri" },
          { startSec: 15.9, endSec: 16.4, text: "artık" },
          { startSec: 16.5, endSec: 17.2, text: "acil" },
          { startSec: 17.8, endSec: 18.4, text: "Hepimiz" },
          { startSec: 18.5, endSec: 19.6, text: "sorumluyuz" },
        ],
      },
    ];

    const timeline = buildTextTimeline(paragraphs, chunks, 20);
    expect(timeline.mode).toBe("word-timings");

    expect(resolveTextSyncPosition(timeline, 0.2, 20)).toMatchObject({
      paragraphIndex: 0,
      sentenceIndex: 0,
    });
    expect(resolveTextSyncPosition(timeline, 5.5, 20)).toMatchObject({
      paragraphIndex: 0,
      sentenceIndex: 0,
    });
    expect(resolveTextSyncPosition(timeline, 6.1, 20)).toMatchObject({
      paragraphIndex: 0,
      sentenceIndex: 1,
    });
    expect(resolveTextSyncPosition(timeline, 13.5, 20)).toMatchObject({
      paragraphIndex: 0,
      sentenceIndex: 1,
    });
    expect(resolveTextSyncPosition(timeline, 14.1, 20)).toMatchObject({
      paragraphIndex: 1,
      sentenceIndex: 0,
    });
    expect(resolveTextSyncPosition(timeline, 18.0, 20)).toMatchObject({
      paragraphIndex: 1,
      sentenceIndex: 1,
    });
  });

  it("falls back cleanly to chunk-calibrated mode when word timings do not match source text", () => {
    const paragraphs = ["First paragraph text here.", "Second paragraph text here."];
    const chunks: TextChunkMeta[] = [
      {
        index: 0,
        text: paragraphs.join("\n\n"),
        startChar: 0,
        endChar: 53,
        weight: 1,
        startSec: 0,
        durationSec: 10,
        wordTimings: [
          { startSec: 0.1, endSec: 0.4, text: "unrelated" },
          { startSec: 0.5, endSec: 0.9, text: "tokens" },
        ],
      },
    ];

    const timeline = buildTextTimeline(paragraphs, chunks, 10);
    expect(timeline.mode).toBe("chunk-calibrated");
  });
});

describe("chunk-calibrated synchronization (Gemini TTS)", () => {
  it("eliminates cumulative drift across multi-chunk speeches with 350ms pauses and differing WPM", () => {
    const paragraphs = [
      "Chunk zero first paragraph spoken very slowly by the speaker.",
      "Chunk zero second paragraph also spoken slowly.",
      "Chunk one third paragraph spoken rapidly.",
      "Chunk one fourth paragraph spoken rapidly too.",
    ];

    const chunk0Text = `${paragraphs[0]}\n\n${paragraphs[1]}`;
    const chunk1Text = `${paragraphs[2]}\n\n${paragraphs[3]}`;

    const chunks: TextChunkMeta[] = [
      {
        index: 0,
        text: chunk0Text,
        startChar: 0,
        endChar: chunk0Text.length,
        weight: 0.75,
        startSec: 0,
        durationSec: 30,
        speechStartSec: 0.5,
        speechEndSec: 29.5,
      },
      {
        index: 1,
        text: chunk1Text,
        startChar: chunk0Text.length + 2,
        endChar: chunk0Text.length + 2 + chunk1Text.length,
        weight: 0.25,
        startSec: 30.35,
        durationSec: 10,
        speechStartSec: 30.6,
        speechEndSec: 40.0,
      },
    ];

    const timeline = buildTextTimeline(paragraphs, chunks, 40.35);
    expect(timeline.mode).toBe("chunk-calibrated");

    expect(resolveTextSyncPosition(timeline, 28.0, 40.35).paragraphIndex).toBe(1);
    expect(resolveTextSyncPosition(timeline, 30.2, 40.35).paragraphIndex).toBe(1);
    expect(resolveTextSyncPosition(timeline, 30.7, 40.35).paragraphIndex).toBe(2);
    expect(resolveTextSyncPosition(timeline, 39.5, 40.35).paragraphIndex).toBe(3);

    expect(
      computeActiveParagraphIndex(paragraphs, 28 / 40.35, {
        currentSec: 28,
        durationSec: 40.35,
        chunks,
      })
    ).toBe(1);
  });

  it("accounts for leading and trailing silence via speechStartSec and speechEndSec", () => {
    const paragraphs = ["First spoken line.", "Second spoken line."];
    const chunks: TextChunkMeta[] = [
      {
        index: 0,
        text: paragraphs.join("\n\n"),
        startChar: 0,
        endChar: 39,
        weight: 1,
        startSec: 0,
        durationSec: 20,
        speechStartSec: 4,
        speechEndSec: 16,
      },
    ];

    const timeline = buildTextTimeline(paragraphs, chunks, 20);
    expect(resolveTextSyncPosition(timeline, 3.5, 20).paragraphIndex).toBe(0);
    expect(resolveTextSyncPosition(timeline, 15.5, 20).paragraphIndex).toBe(1);
  });

  it("skips invalid zero-duration chunks and keeps sentence timestamps monotonic", () => {
    const paragraphs = [
      "First valid paragraph sentence one. First valid paragraph sentence two.",
      "Unmatched fallback paragraph text.",
      "Third valid paragraph sentence one.",
    ];
    const chunks: TextChunkMeta[] = [
      {
        index: 0,
        text: paragraphs[0],
        startChar: 0,
        endChar: paragraphs[0].length,
        weight: 0.5,
        startSec: 0,
        durationSec: 10,
      },
      {
        index: 1,
        text: "invalid chunk",
        startChar: 0,
        endChar: 13,
        weight: 0.1,
        startSec: 10,
        durationSec: 0,
      },
      {
        index: 2,
        text: paragraphs[2],
        startChar: paragraphs[0].length + 2,
        endChar: paragraphs[0].length + 2 + paragraphs[2].length,
        weight: 0.4,
        startSec: 10.5,
        durationSec: 8,
      },
    ];

    const timeline = buildTextTimeline(paragraphs, chunks, 18.5);
    expect(timeline.mode).toBe("chunk-calibrated");
    for (let i = 1; i < timeline.sentences.length; i++) {
      expect(timeline.sentences[i].startSec).toBeGreaterThanOrEqual(
        timeline.sentences[i - 1].startSec
      );
    }
  });
});

describe("speech-weighted fallback and single-paragraph tracking", () => {
  it("tracks sentences inside a single-paragraph speech smoothly", () => {
    const paragraphs = splitParagraphs(
      "First sentence introduces the topic. Second sentence adds critical context. Third sentence closes the speech."
    );
    expect(paragraphs.length).toBe(1);

    const startPos = computeTextSyncPosition({
      paragraphs,
      currentSec: 1,
      durationSec: 30,
    });
    const midPos = computeTextSyncPosition({
      paragraphs,
      currentSec: 15,
      durationSec: 30,
    });
    const endPos = computeTextSyncPosition({
      paragraphs,
      currentSec: 28,
      durationSec: 30,
    });

    expect(startPos).toMatchObject({ paragraphIndex: 0, sentenceIndex: 0, mode: "speech-weighted" });
    expect(midPos).toMatchObject({ paragraphIndex: 0, sentenceIndex: 1, mode: "speech-weighted" });
    expect(endPos).toMatchObject({ paragraphIndex: 0, sentenceIndex: 2, mode: "speech-weighted" });
  });

  it("handles empty inputs and out-of-range times safely", () => {
    expect(
      computeTextSyncPosition({ paragraphs: [], currentSec: 5, durationSec: 10 })
    ).toMatchObject({ paragraphIndex: 0, sentenceIndex: 0 });

    const paragraphs = ["One.", "Two."];
    expect(
      computeTextSyncPosition({ paragraphs, currentSec: -5, durationSec: 10 }).paragraphIndex
    ).toBe(0);
    expect(
      computeTextSyncPosition({ paragraphs, currentSec: 99, durationSec: 10 }).paragraphIndex
    ).toBe(1);
    expect(computeActiveParagraphIndex(paragraphs, Number.NaN)).toBe(0);
  });
});

describe("NFD combining marks and alignment invariants", () => {
  it("handles NFD Turkish abbreviations and word-timing matching without splitting on combining marks", () => {
    const nfdParagraph = "Şükrü Dr. Yılmaz bugün İ.B. ile görüştü. Yeni karar açıklandı.".normalize("NFD");
    const sentences = splitSentences(nfdParagraph);
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toContain("İ.B.".normalize("NFD"));

    const paragraphs = ["İstanbul'da büyük gelişmeler oldu.".normalize("NFD")];
    const chunks: TextChunkMeta[] = [
      {
        index: 0,
        text: paragraphs[0],
        startChar: 0,
        endChar: paragraphs[0].length,
        weight: 1,
        startSec: 0,
        durationSec: 4,
        wordTimings: [
          { startSec: 0.1, endSec: 0.8, text: "İstanbul'da" },
          { startSec: 0.9, endSec: 1.5, text: "büyük" },
          { startSec: 1.6, endSec: 2.8, text: "gelişmeler" },
          { startSec: 2.9, endSec: 3.8, text: "oldu" },
        ],
      },
    ];
    const timeline = buildTextTimeline(paragraphs, chunks, 4);
    expect(timeline.mode).toBe("word-timings");
  });

  it("prevents far-ahead duplicate short sentence matches from pinning remaining sentences to the final chunk", () => {
    const fillerA = "Alpha policy framework covers extensive technical commitments across all participating regions and institutions today.";
    const fillerB = "Beta implementation roadmap establishes transparent milestones for energy transition and industrial modernization now.";
    const fillerC = "Gamma regional cooperation guarantees resilient infrastructure investment and sustainable agricultural growth ahead.";
    const paragraphs = [
      `Intro opening statement. Thank you. ${fillerA}`,
      `${fillerB}`,
      `${fillerC} Thank you.`,
    ];

    const chunk0Text = `Intro opening statement. ${fillerA}`;
    const chunk1Text = fillerB;
    const chunk2Text = `${fillerC} Thank you.`;

    const chunks: TextChunkMeta[] = [
      {
        index: 0,
        text: chunk0Text,
        startChar: 0,
        endChar: chunk0Text.length,
        weight: 0.34,
        startSec: 0,
        durationSec: 10,
      },
      {
        index: 1,
        text: chunk1Text,
        startChar: chunk0Text.length + 1,
        endChar: chunk0Text.length + 1 + chunk1Text.length,
        weight: 0.33,
        startSec: 10,
        durationSec: 10,
      },
      {
        index: 2,
        text: chunk2Text,
        startChar: chunk0Text.length + chunk1Text.length + 2,
        endChar: chunk0Text.length + chunk1Text.length + 2 + chunk2Text.length,
        weight: 0.33,
        startSec: 20,
        durationSec: 10,
      },
    ];

    const timeline = buildTextTimeline(paragraphs, chunks, 30);
    expect(timeline.mode).toBe("chunk-calibrated");
    expect(resolveTextSyncPosition(timeline, 5, 30).paragraphIndex).toBe(0);
    expect(resolveTextSyncPosition(timeline, 15, 30).paragraphIndex).toBe(1);
    expect(resolveTextSyncPosition(timeline, 25, 30).paragraphIndex).toBe(2);
  });

  it("enforces monotonic endSec and endRatio in word-timings alignment for overlapping timings", () => {
    const paragraphs = ["First sentence here. Second sentence here. Third sentence here."];
    const chunks: TextChunkMeta[] = [
      {
        index: 0,
        text: paragraphs[0],
        startChar: 0,
        endChar: paragraphs[0].length,
        weight: 1,
        startSec: 0,
        durationSec: 10,
        wordTimings: [
          { startSec: 0.5, endSec: 6.0, text: "First" },
          { startSec: 1.0, endSec: 1.5, text: "sentence" },
          { startSec: 1.6, endSec: 2.0, text: "here" },
          { startSec: 2.5, endSec: 3.0, text: "Second" },
          { startSec: 3.1, endSec: 3.5, text: "sentence" },
          { startSec: 3.6, endSec: 4.0, text: "here" },
          { startSec: 7.0, endSec: 7.5, text: "Third" },
          { startSec: 7.6, endSec: 8.0, text: "sentence" },
          { startSec: 8.1, endSec: 9.0, text: "here" },
        ],
      },
    ];

    const timeline = buildTextTimeline(paragraphs, chunks, 10);
    expect(timeline.mode).toBe("word-timings");
    for (let i = 1; i < timeline.sentences.length; i++) {
      expect(timeline.sentences[i].endSec).toBeGreaterThanOrEqual(
        timeline.sentences[i - 1].endSec
      );
      expect(timeline.sentences[i].endRatio).toBeGreaterThanOrEqual(
        timeline.sentences[i - 1].endRatio
      );
    }
  });
});
