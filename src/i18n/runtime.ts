import { interpolateTemplate } from "./format";
import { en } from "./locales/en";
import { tr } from "./locales/tr";
import type { Messages } from "./locales/tr";
import type { UiLanguage } from "./types";

export const LANG_STORAGE_KEY = "kabin.lang.v1";

const CATALOGS: Readonly<Record<UiLanguage, Messages>> = {
  tr,
  en,
};

let currentUiLanguage: UiLanguage = "tr";

export function isValidUiLanguage(value: unknown): value is UiLanguage {
  return value === "tr" || value === "en";
}

export function getStoredUiLanguage(): UiLanguage {
  try {
    if (typeof window === "undefined") {
      return "tr";
    }
    const raw = window.localStorage.getItem(LANG_STORAGE_KEY);
    return isValidUiLanguage(raw) ? raw : "tr";
  } catch {
    return "tr";
  }
}

export function applyUiLanguage(lang: UiLanguage): void {
  const safeLang: UiLanguage = isValidUiLanguage(lang) ? lang : "tr";
  currentUiLanguage = safeLang;

  if (typeof document !== "undefined") {
    document.documentElement.lang = safeLang;
    document.title = CATALOGS[safeLang].app.title;
  }

  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LANG_STORAGE_KEY, safeLang);
    }
  } catch {
    return;
  }
}

export function getCurrentUiLanguage(): UiLanguage {
  return currentUiLanguage;
}

export function getCatalog(lang?: UiLanguage): Messages {
  const resolved = lang && isValidUiLanguage(lang) ? lang : currentUiLanguage;
  return CATALOGS[resolved];
}

export function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  return interpolateTemplate(template, params);
}
