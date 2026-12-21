import type { PluralEntry, UiLanguage } from "./types";

const pluralRulesCache: Partial<Record<UiLanguage, Intl.PluralRules>> = {};

export function getIntlLocale(lang: UiLanguage): "tr-TR" | "en-US" {
  return lang === "en" ? "en-US" : "tr-TR";
}

function getPluralRules(lang: UiLanguage): Intl.PluralRules {
  const existing = pluralRulesCache[lang];
  if (existing) {
    return existing;
  }
  const rules = new Intl.PluralRules(getIntlLocale(lang));
  pluralRulesCache[lang] = rules;
  return rules;
}

export function interpolateTemplate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

export function formatSessionDate(iso: string, lang: UiLanguage): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(getIntlLocale(lang), {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function formatPercent(percentInt: number, lang: UiLanguage): string {
  const safe = Number.isFinite(percentInt) ? Math.round(percentInt) : 0;
  return new Intl.NumberFormat(getIntlLocale(lang), {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(safe / 100);
}

export function formatPercentAria(percentInt: number, lang: UiLanguage): string {
  const safe = Number.isFinite(percentInt) ? Math.round(percentInt) : 0;
  return lang === "en" ? `${safe} percent` : `Yüzde ${safe}`;
}

export function formatDecimal(
  value: number,
  lang: UiLanguage,
  maxFractionDigits = 1,
  minFractionDigits = 0,
): string {
  const safe = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat(getIntlLocale(lang), {
    minimumFractionDigits: minFractionDigits,
    maximumFractionDigits: maxFractionDigits,
  }).format(safe);
}

export function formatBytes(bytes: number, lang: UiLanguage, compact = false): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) {
    return `${Math.round(safe)} B`;
  }
  if (safe < 1024 * 1024) {
    const kb = safe / 1024;
    const digits = compact ? 0 : 1;
    return `${formatDecimal(kb, lang, digits, digits)} KB`;
  }
  const mb = safe / (1024 * 1024);
  const digits = compact ? 1 : 2;
  return `${formatDecimal(mb, lang, digits, digits)} MB`;
}

export function formatWpm(targetWpm: number, lang: UiLanguage): string {
  const safe = Number.isFinite(targetWpm) ? Math.round(targetWpm) : 0;
  return lang === "en" ? `~${safe} wpm` : `~${safe} kelime/dk`;
}

export function formatApproxMinutes(minutes: number, lang: UiLanguage): string {
  const formatted = formatDecimal(minutes, lang, 1, 0);
  return lang === "en" ? `~${formatted} min` : `~${formatted} dk`;
}

export function formatEstimatedSpeechDuration(
  words: number,
  targetWpm: number,
  lang: UiLanguage,
): string {
  if (!Number.isFinite(words) || words <= 0 || !Number.isFinite(targetWpm) || targetWpm <= 0) {
    return lang === "en" ? "0s" : "0 sn";
  }
  const totalSeconds = Math.max(1, Math.round((words / targetWpm) * 60));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins === 0) {
    return lang === "en" ? `~${secs}s` : `~${secs} sn`;
  }
  return lang === "en" ? `~${mins}m ${secs}s` : `~${mins} dk ${secs} sn`;
}

export function formatWeeklyDuration(seconds: number, lang: UiLanguage): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return lang === "en" ? "0 min" : "0 dk";
  }
  if (seconds < 60) {
    return lang === "en" ? "<1 min" : "<1 dk";
  }
  const mins = Math.round(seconds / 60);
  return lang === "en" ? `${mins} min` : `${mins} dk`;
}

export function formatSecondsShort(seconds: number, lang: UiLanguage): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  return lang === "en" ? `${safe}s` : `${safe} sn`;
}

export function formatSignedMs(ms: number, _lang?: UiLanguage): string {
  const safe = Number.isFinite(ms) ? Math.round(ms) : 0;
  return safe > 0 ? `+${safe} ms` : `${safe} ms`;
}

export function formatSignedMsAria(ms: number, lang: UiLanguage): string {
  const safe = Number.isFinite(ms) ? Math.round(ms) : 0;
  const signed = safe > 0 ? `+${safe}` : `${safe}`;
  return lang === "en" ? `${signed} milliseconds` : `${signed} milisaniye`;
}

export function formatPlural(
  entry: PluralEntry,
  count: number,
  lang: UiLanguage,
  extra?: Record<string, string | number>,
): string {
  const category = getPluralRules(lang).select(count);
  const template = category === "one" ? entry.one : entry.other;
  return interpolateTemplate(template, { ...extra, count });
}
