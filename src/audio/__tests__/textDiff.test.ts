import { describe, expect, it } from "vitest";
import {
  computeInlineTextChanges,
  reconcileChangesAfterEdit,
  revertInlineTextChange,
  type TextDiffChange,
} from "../textDiff";

function assertInvariants(text: string, changes: TextDiffChange[]): void {
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    expect(c.start).toBeGreaterThanOrEqual(0);
    expect(c.end).toBeLessThanOrEqual(text.length);
    expect(c.end).toBeGreaterThan(c.start);
    expect(text.slice(c.start, c.end)).toBe(c.revised);
    expect(c.original).not.toBe(c.revised);
    expect(c.original.trim().length > 0 || c.revised.trim().length > 0).toBe(true);
    if (i > 0) {
      expect(c.start).toBeGreaterThanOrEqual(changes[i - 1].end);
    }
  }
}

describe("computeInlineTextChanges", () => {
  it("highlights a single word replacement with exact offsets and reverts cleanly", () => {
    const original = "you is my love";
    const revised = "you are my love";
    const changes = computeInlineTextChanges(original, revised);

    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      original: "is",
      revised: "are",
      start: 4,
      end: 7,
    });
    assertInvariants(revised, changes);

    const reverted = revertInlineTextChange(revised, changes, changes[0].id);
    expect(reverted.text).toBe(original);
    expect(reverted.changes).toEqual([]);
  });

  it("returns empty array for identical text or trivial trailing whitespace differences", () => {
    expect(computeInlineTextChanges("Exact same text.", "Exact same text.")).toEqual([]);
    expect(computeInlineTextChanges("Trailing spaces   \n\n", "Trailing spaces")).toEqual([]);
    expect(computeInlineTextChanges("No trailing", "No trailing   ")).toEqual([]);
    expect(computeInlineTextChanges("Something", "")).toEqual([]);
  });

  it("captures capitalization and punctuation fixes with exact non-overlapping spans", () => {
    const original = "hello world";
    const revised = "Hello, world.";
    const changes = computeInlineTextChanges(original, revised);

    expect(changes.length).toBeGreaterThanOrEqual(2);
    assertInvariants(revised, changes);

    let text = revised;
    let remaining = changes;
    while (remaining.length > 0) {
      const next = revertInlineTextChange(text, remaining, remaining[0].id);
      text = next.text;
      remaining = next.changes;
      assertInvariants(text, remaining);
    }
    expect(text).toBe(original);
  });

  it("handles pure insertions (added comma or missing word) cleanly", () => {
    const original = "Madam President we gather today";
    const revised = "Madam President, we gather here today";
    const changes = computeInlineTextChanges(original, revised);

    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({
      original: "",
      revised: ",",
      start: 15,
      end: 16,
    });
    assertInvariants(revised, changes);

    const afterFirstRevert = revertInlineTextChange(revised, changes, changes[0].id);
    expect(afterFirstRevert.text).toBe("Madam President we gather here today");
    expect(afterFirstRevert.changes).toHaveLength(1);
    assertInvariants(afterFirstRevert.text, afterFirstRevert.changes);

    const afterSecondRevert = revertInlineTextChange(
      afterFirstRevert.text,
      afterFirstRevert.changes,
      afterFirstRevert.changes[0].id
    );
    expect(afterSecondRevert.text).toBe(original);
    expect(afterSecondRevert.changes).toEqual([]);
  });

  it("anchors pure deletions to an adjacent token so every change is visible and clickable", () => {
    const originalDup = "I really really love interpreting";
    const revisedDup = "I really love interpreting";
    const dupChanges = computeInlineTextChanges(originalDup, revisedDup);

    expect(dupChanges).toHaveLength(1);
    assertInvariants(revisedDup, dupChanges);
    expect(revertInlineTextChange(revisedDup, dupChanges, dupChanges[0].id).text).toBe(originalDup);

    const originalEnd = "Clean final sentence.\nPage 4";
    const revisedEnd = "Clean final sentence.";
    const endChanges = computeInlineTextChanges(originalEnd, revisedEnd);

    expect(endChanges).toHaveLength(1);
    assertInvariants(revisedEnd, endChanges);
    expect(revertInlineTextChange(revisedEnd, endChanges, endChanges[0].id).text).toBe(originalEnd);

    const originalStart = "12\nSayın Başkan, hoş geldiniz.";
    const revisedStart = "Sayın Başkan, hoş geldiniz.";
    const startChanges = computeInlineTextChanges(originalStart, revisedStart);

    expect(startChanges).toHaveLength(1);
    assertInvariants(revisedStart, startChanges);
    expect(revertInlineTextChange(revisedStart, startChanges, startChanges[0].id).text).toBe(
      originalStart
    );
  });

  it("shifts offsets accurately when reverting a middle change among multiple changes", () => {
    const original = "she go to school and he eat lunch while they was happy";
    const revised = "she goes to school and he eats lunch while they were happy";
    const changes = computeInlineTextChanges(original, revised);

    expect(changes).toHaveLength(3);
    assertInvariants(revised, changes);

    const middleId = changes[1].id;
    const afterMiddle = revertInlineTextChange(revised, changes, middleId);
    expect(afterMiddle.text).toBe("she goes to school and he eat lunch while they were happy");
    expect(afterMiddle.changes).toHaveLength(2);
    assertInvariants(afterMiddle.text, afterMiddle.changes);

    const afterLast = revertInlineTextChange(
      afterMiddle.text,
      afterMiddle.changes,
      afterMiddle.changes[1].id
    );
    expect(afterLast.text).toBe("she goes to school and he eat lunch while they was happy");
    expect(afterLast.changes).toHaveLength(1);
    assertInvariants(afterLast.text, afterLast.changes);

    const afterFirst = revertInlineTextChange(
      afterLast.text,
      afterLast.changes,
      afterLast.changes[0].id
    );
    expect(afterFirst.text).toBe(original);
    expect(afterFirst.changes).toEqual([]);
  });

  it("handles Turkish unicode tokens and apostrophe suffixes cleanly", () => {
    const original = "Türkiye'nin 2030 hedefi buyuk bir onem tasiyor.";
    const revised = "Türkiye'nin 2030 hedefi büyük bir önem taşıyor.";
    const changes = computeInlineTextChanges(original, revised);

    expect(changes).toHaveLength(3);
    expect(changes.map((c) => [c.original, c.revised])).toEqual([
      ["buyuk", "büyük"],
      ["onem", "önem"],
      ["tasiyor", "taşıyor"],
    ]);
    assertInvariants(revised, changes);
  });

  it("emits zero hunks when only collapsing extra spaces, tabs, or line breaks", () => {
    expect(
      computeInlineTextChanges(
        "Sayın   Başkan,\n\n\nbugün    burada   toplandık.",
        "Sayın Başkan,\n\nbugün burada toplandık."
      )
    ).toEqual([]);
    expect(
      computeInlineTextChanges(
        "First line\nwrapped mid-sentence   with   spaces.\t\tNext sentence.",
        "First line wrapped mid-sentence with spaces. Next sentence."
      )
    ).toEqual([]);
    expect(
      computeInlineTextChanges(
        "Space before comma , and missing space,after comma.",
        "Space before comma, and missing space, after comma."
      )
    ).toEqual([]);
  });

  it("skips whitespace slivers while emitting crisp clickable hunks for real edits and deleted page numbers", () => {
    const original =
      "Delegates   gathered   today.\n\nPage 12\n\nThey   discuss   policy   and  makes  progress";
    const revised =
      "Delegates gathered today.\n\nThey discuss policy and make progress.";
    const changes = computeInlineTextChanges(original, revised);

    expect(changes).toHaveLength(3);
    assertInvariants(revised, changes);

    for (const c of changes) {
      expect(c.revised.trim().length).toBeGreaterThan(0);
    }

    expect(changes[0].original).toContain("Page 12");
    expect(changes[1]).toMatchObject({ original: " makes ", revised: "make" });
    expect(changes[2]).toMatchObject({ original: "", revised: "." });

    const revertedPage = revertInlineTextChange(revised, changes, changes[0].id);
    expect(revertedPage.text).toContain("Page 12");
    expect(revertedPage.changes).toHaveLength(2);
    assertInvariants(revertedPage.text, revertedPage.changes);

    const revertedWord = revertInlineTextChange(
      revertedPage.text,
      revertedPage.changes,
      revertedPage.changes[0].id
    );
    expect(revertedWord.text).toContain("and  makes  progress");
    expect(revertedWord.changes).toHaveLength(1);
    assertInvariants(revertedWord.text, revertedWord.changes);

    const revertedPunct = revertInlineTextChange(
      revertedWord.text,
      revertedWord.changes,
      revertedWord.changes[0].id
    );
    expect(revertedPunct.text.endsWith("progress")).toBe(true);
    expect(revertedPunct.changes).toEqual([]);
  });

  it("anchors deleted page numbers between differing whitespace to a visible adjacent token", () => {
    const original = "First paragraph.\nPage 4\nSecond paragraph.";
    const revised = "First paragraph.\n\nSecond paragraph.";
    const changes = computeInlineTextChanges(original, revised);

    expect(changes).toHaveLength(1);
    assertInvariants(revised, changes);
    expect(changes[0].revised.trim()).toBe("Second");
    expect(revertInlineTextChange(revised, changes, changes[0].id).text).toBe(original);
  });
});

describe("reconcileChangesAfterEdit", () => {
  it("keeps untouched changes before and shifts untouched changes after a manual edit", () => {
    const original = "she go home and they was late";
    const revised = "she goes home and they were late";
    const changes = computeInlineTextChanges(original, revised);
    expect(changes).toHaveLength(2);

    const edited = "she goes swiftly home and they were late";
    const reconciled = reconcileChangesAfterEdit(revised, edited, changes);

    expect(reconciled).toHaveLength(2);
    expect(reconciled[0]).toMatchObject({ revised: "goes", start: 4, end: 8 });
    expect(reconciled[1]).toMatchObject({
      revised: "were",
      start: edited.indexOf("were"),
      end: edited.indexOf("were") + 4,
    });
    assertInvariants(edited, reconciled);
  });

  it("drops only the change overlapped by manual typing while preserving others", () => {
    const original = "she go home and they was late";
    const revised = "she goes home and they were late";
    const changes = computeInlineTextChanges(original, revised);
    expect(changes).toHaveLength(2);

    const edited = "she walks home and they were late";
    const reconciled = reconcileChangesAfterEdit(revised, edited, changes);

    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]).toMatchObject({
      revised: "were",
      start: edited.indexOf("were"),
      end: edited.indexOf("were") + 4,
    });
    assertInvariants(edited, reconciled);
  });

  it("returns unchanged valid items when text is identical and handles unknown revert IDs safely", () => {
    const revised = "you are my love";
    const changes = computeInlineTextChanges("you is my love", revised);

    expect(reconcileChangesAfterEdit(revised, revised, changes)).toEqual(changes);
    expect(revertInlineTextChange(revised, changes, "missing-id")).toEqual({
      text: revised,
      changes,
    });
  });

  it("handles messy PDF spacing/line wraps and long speeches with scattered fixes accurately", () => {
    const messy = "hello   world\nthis is  broken";
    const cleaned = "Hello world, this is broken.";
    const messyChanges = computeInlineTextChanges(messy, cleaned);
    expect(messyChanges).toHaveLength(3);
    assertInvariants(cleaned, messyChanges);

    let text = cleaned;
    let remaining = messyChanges;
    while (remaining.length > 0) {
      const next = revertInlineTextChange(text, remaining, remaining[remaining.length - 1].id);
      text = next.text;
      remaining = next.changes;
      assertInvariants(text, remaining);
    }
    expect(text).toBe("hello   world\nthis is broken");

    const filler = Array.from({ length: 120 }, (_, i) => `sentence${i} stays unchanged here.`).join(" ");
    const longOriginal = `you is first. ${filler} they was last.`;
    const longRevised = `you are first. ${filler} they were last.`;
    const longChanges = computeInlineTextChanges(longOriginal, longRevised);
    expect(longChanges).toHaveLength(2);
    expect(longChanges[0]).toMatchObject({ original: "is", revised: "are" });
    expect(longChanges[1]).toMatchObject({ original: "was", revised: "were" });
    assertInvariants(longRevised, longChanges);
  });

  it("handles large edit distances exceeding Myers cap via clean revertible fallback", () => {
    const origWords = Array.from({ length: 900 }, (_, i) => `eski${i}`).join(" ");
    const revWords = Array.from({ length: 900 }, (_, i) => `yeni${i}`).join(" ");
    const original = `Giriş cümlesi. ${origWords} Kapanış cümlesi.`;
    const revised = `Giriş cümlesi. ${revWords} Kapanış cümlesi.`;

    const changes = computeInlineTextChanges(original, revised);
    expect(changes.length).toBeGreaterThanOrEqual(1);
    assertInvariants(revised, changes);

    let text = revised;
    let remaining = changes;
    while (remaining.length > 0) {
      const next = revertInlineTextChange(text, remaining, remaining[0].id);
      text = next.text;
      remaining = next.changes;
      assertInvariants(text, remaining);
    }
    expect(text).toBe(original);
  });

  it("handles Turkish dotted/dotless I, curly apostrophes, and Unicode punctuation accurately", () => {
    const original = "İstanbul’un çağdaş dönüşümü için ışıklı öğretim ve şüpheli ölçütler incelendi.";
    const revised = "İstanbul’un çağdaş dönüşümü için güçlü öğretim ve şeffaf ölçütler incelendi.";
    const changes = computeInlineTextChanges(original, revised);

    expect(changes).toHaveLength(2);
    expect(changes.map((c) => [c.original, c.revised])).toEqual([
      ["ışıklı", "güçlü"],
      ["şüpheli", "şeffaf"],
    ]);
    assertInvariants(revised, changes);

    let text = revised;
    let remaining = changes;
    while (remaining.length > 0) {
      const next = revertInlineTextChange(text, remaining, remaining[0].id);
      text = next.text;
      remaining = next.changes;
    }
    expect(text).toBe(original);
  });

  it("keeps Turkish NFD combining marks attached to their base letters as single word tokens", () => {
    const original = "Türkiye büyük bir önem taşıyor.".normalize("NFD");
    const revised = "Türkiye güçlü bir önem taşıyor.".normalize("NFD");
    const changes = computeInlineTextChanges(original, revised);

    expect(changes).toHaveLength(1);
    expect(changes[0].original).toBe("büyük".normalize("NFD"));
    expect(changes[0].revised).toBe("güçlü".normalize("NFD"));
    assertInvariants(revised, changes);

    const reverted = revertInlineTextChange(revised, changes, changes[0].id);
    expect(reverted.text).toBe(original);
    expect(reverted.changes).toEqual([]);
  });
});
