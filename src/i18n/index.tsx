import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";
import { localizeBackendMessage } from "./backendErrors";
import {
  formatApproxMinutes,
  formatBytes,
  formatDecimal,
  formatEstimatedSpeechDuration,
  formatPercent,
  formatPercentAria,
  formatPlural,
  formatSecondsShort,
  formatSessionDate,
  formatSignedMs,
  formatSignedMsAria,
  formatWeeklyDuration,
  formatWpm,
  getIntlLocale,
} from "./format";
import { en } from "./locales/en";
import { tr } from "./locales/tr";
import type { Messages } from "./locales/tr";
import {
  LANG_STORAGE_KEY,
  applyUiLanguage,
  getCatalog,
  getCurrentUiLanguage,
  getStoredUiLanguage,
  interpolate,
  isValidUiLanguage,
} from "./runtime";
import { UI_LANGUAGES } from "./types";
import type { PluralEntry, UiLanguage } from "./types";

export {
  LANG_STORAGE_KEY,
  UI_LANGUAGES,
  applyUiLanguage,
  formatApproxMinutes,
  formatBytes,
  formatDecimal,
  formatEstimatedSpeechDuration,
  formatPercent,
  formatPercentAria,
  formatPlural,
  formatSecondsShort,
  formatSessionDate,
  formatSignedMs,
  formatSignedMsAria,
  formatWeeklyDuration,
  formatWpm,
  getCatalog,
  getCurrentUiLanguage,
  getIntlLocale,
  getStoredUiLanguage,
  interpolate,
  isValidUiLanguage,
  localizeBackendMessage,
};
export type { Messages, PluralEntry, UiLanguage };

const CATALOGS: Readonly<Record<UiLanguage, Messages>> = {
  tr,
  en,
};

export type TonePresetId = keyof Messages["tones"];

const TONE_PRESET_IDS: readonly TonePresetId[] = [
  "diplomatic",
  "state-address",
  "executive",
  "broadcast-anchor",
  "academic",
  "conversational",
] as const;

const LEGACY_TONE_ALIASES: Readonly<Record<string, TonePresetId>> = {
  diplomatic: "diplomatic",
  "eu-parliament": "diplomatic",
  parliament: "diplomatic",
  "european parliament": "diplomatic",
  "diplomatik / parlamento": "diplomatic",
  "diplomatic / parliament": "diplomatic",
  "state-address": "state-address",
  president: "state-address",
  "resmi devlet konuşması": "state-address",
  "resmî devlet konuşması": "state-address",
  "state address": "state-address",
  executive: "executive",
  boss: "executive",
  "yönetici brifingi": "executive",
  "executive briefing": "executive",
  "broadcast-anchor": "broadcast-anchor",
  "haber spikeri": "broadcast-anchor",
  "news anchor": "broadcast-anchor",
  academic: "academic",
  "akademik konferans": "academic",
  "academic lecture": "academic",
  conversational: "conversational",
  "doğal söyleşi": "conversational",
  "natural conversation": "conversational",
};

export function resolveTonePresetId(
  storedTone: string | null | undefined,
): TonePresetId | null {
  if (!storedTone) {
    return null;
  }
  const normalized = storedTone.trim().toLocaleLowerCase("tr");
  if (!normalized) {
    return null;
  }
  const direct = LEGACY_TONE_ALIASES[normalized];
  if (direct) {
    return direct;
  }
  for (const id of TONE_PRESET_IDS) {
    if (
      tr.tones[id].label.toLocaleLowerCase("tr") === normalized ||
      en.tones[id].label.toLowerCase() === normalized
    ) {
      return id;
    }
  }
  return null;
}

export function resolveToneLabel(
  storedTone: string | null | undefined,
  lang: UiLanguage,
): string {
  const trimmed = storedTone?.trim() ?? "";
  if (!trimmed) {
    return CATALOGS[lang].common.standard;
  }
  const presetId = resolveTonePresetId(trimmed);
  if (presetId) {
    return CATALOGS[lang].tones[presetId].label;
  }
  return trimmed;
}

export interface BoundFormatters {
  readonly locale: "tr-TR" | "en-US";
  readonly date: (iso: string) => string;
  readonly percent: (percentInt: number) => string;
  readonly percentAria: (percentInt: number) => string;
  readonly decimal: (
    value: number,
    maxFractionDigits?: number,
    minFractionDigits?: number,
  ) => string;
  readonly bytes: (bytes: number, compact?: boolean) => string;
  readonly wpm: (targetWpm: number) => string;
  readonly approxMinutes: (minutes: number) => string;
  readonly estimatedDuration: (words: number, targetWpm: number) => string;
  readonly weeklyDuration: (seconds: number) => string;
  readonly secondsShort: (seconds: number) => string;
  readonly signedMs: (ms: number) => string;
  readonly signedMsAria: (ms: number) => string;
  readonly backendMessage: (raw: string) => string;
}

export interface I18nContextValue {
  readonly lang: UiLanguage;
  readonly setLang: (lang: UiLanguage) => void;
  readonly messages: Messages;
  readonly t: (template: string, params?: Record<string, string | number>) => string;
  readonly tp: (
    entry: PluralEntry,
    count: number,
    extra?: Record<string, string | number>,
  ) => string;
  readonly format: BoundFormatters;
}

function createBoundFormatters(lang: UiLanguage): BoundFormatters {
  return {
    locale: getIntlLocale(lang),
    date: (iso) => formatSessionDate(iso, lang),
    percent: (percentInt) => formatPercent(percentInt, lang),
    percentAria: (percentInt) => formatPercentAria(percentInt, lang),
    decimal: (value, maxFractionDigits = 1, minFractionDigits = 0) =>
      formatDecimal(value, lang, maxFractionDigits, minFractionDigits),
    bytes: (bytes, compact = false) => formatBytes(bytes, lang, compact),
    wpm: (targetWpm) => formatWpm(targetWpm, lang),
    approxMinutes: (minutes) => formatApproxMinutes(minutes, lang),
    estimatedDuration: (words, targetWpm) =>
      formatEstimatedSpeechDuration(words, targetWpm, lang),
    weeklyDuration: (seconds) => formatWeeklyDuration(seconds, lang),
    secondsShort: (seconds) => formatSecondsShort(seconds, lang),
    signedMs: (ms) => formatSignedMs(ms, lang),
    signedMsAria: (ms) => formatSignedMsAria(ms, lang),
    backendMessage: (raw) => localizeBackendMessage(raw, lang),
  };
}

const DEFAULT_CONTEXT: I18nContextValue = {
  lang: "tr",
  setLang: applyUiLanguage,
  messages: tr,
  t: interpolate,
  tp: (entry, count, extra) => formatPlural(entry, count, "tr", extra),
  format: createBoundFormatters("tr"),
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_CONTEXT);

export interface I18nProviderProps {
  children: ReactNode;
  initialLanguage?: UiLanguage;
}

export function I18nProvider({ children, initialLanguage }: I18nProviderProps) {
  const [lang, setLangState] = useState<UiLanguage>(() => {
    const resolved =
      initialLanguage && isValidUiLanguage(initialLanguage)
        ? initialLanguage
        : getStoredUiLanguage();
    applyUiLanguage(resolved);
    return resolved;
  });

  useLayoutEffect(() => {
    applyUiLanguage(lang);
  }, [lang]);

  const setLang = useCallback((next: UiLanguage) => {
    const safeLang: UiLanguage = isValidUiLanguage(next) ? next : "tr";
    applyUiLanguage(safeLang);
    setLangState(safeLang);
  }, []);

  const value = useMemo<I18nContextValue>(() => {
    const messages = CATALOGS[lang];
    const format = createBoundFormatters(lang);
    return {
      lang,
      setLang,
      messages,
      t: interpolate,
      tp: (entry, count, extra) => formatPlural(entry, count, lang, extra),
      format,
    };
  }, [lang, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
