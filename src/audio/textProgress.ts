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

export function computeActiveParagraphIndex(paragraphs: string[], progressRatio: number): number {
  if (paragraphs.length <= 1) {
    return 0;
  }

  const clampedRatio = Number.isFinite(progressRatio)
    ? Math.max(0, Math.min(1, progressRatio))
    : 0;

  if (clampedRatio <= 0) {
    return 0;
  }

  if (clampedRatio >= 1) {
    return paragraphs.length - 1;
  }

  const weights = new Array<number>(paragraphs.length);
  let totalWeight = 0;

  for (let i = 0; i < paragraphs.length; i++) {
    const w = Math.max(1, paragraphs[i].trim().length);
    weights[i] = w;
    totalWeight += w;
  }

  const target = clampedRatio * totalWeight;
  let cumulative = 0;

  for (let i = 0; i < paragraphs.length; i++) {
    cumulative += weights[i];
    if (target < cumulative) {
      return i;
    }
  }

  return paragraphs.length - 1;
}

export function generateFallbackTitle(text: string, now?: Date): string {
  const date = now ?? new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const datePart = `${year}-${month}-${day}`;

  const words = sanitizeToAsciiSlugWords(text).slice(0, 4);
  const slug = words.length > 0 ? words.join("-") : "metin";

  return `${datePart}_${slug}`;
}
