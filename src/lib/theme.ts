import type { ThemeId, UiMode } from "../types/app";

export const THEME_STORAGE_KEY = "kabin.theme.v1";
export const UI_MODE_STORAGE_KEY = "kabin.uiMode.v1";
export const ANIMATIONS_STORAGE_KEY = "kabin.animations.v1";

export const THEME_IDS: readonly ThemeId[] = [
  "booth-dark",
  "daylight",
  "parlamento",
  "warm-booth",
  "high-contrast",
] as const;

export const UI_MODE_IDS: readonly UiMode[] = [
  "simple",
  "balanced",
  "detailed",
] as const;

export interface ThemePreset {
  id: ThemeId;
  label: string;
  description: string;
  scheme: "dark" | "light";
  metaColor: string;
  swatches: {
    canvas: string;
    card: string;
    accent: string;
    ink: string;
  };
}

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    id: "booth-dark",
    label: "Kabin Gece",
    description: "Klasik koyu stüdyo ve kehribar vurgu",
    scheme: "dark",
    metaColor: "#07090d",
    swatches: {
      canvas: "oklch(14.5% 0.01 255)",
      card: "oklch(18.5% 0.012 255)",
      accent: "oklch(78% 0.155 72)",
      ink: "oklch(91% 0.008 85)",
    },
  },
  {
    id: "daylight",
    label: "Gün Işığı",
    description: "Kırık sıcak beyaz yüzey, gündüz pratiği",
    scheme: "light",
    metaColor: "#f6f3ee",
    swatches: {
      canvas: "oklch(96.5% 0.008 82)",
      card: "oklch(99% 0.004 82)",
      accent: "oklch(51% 0.115 58)",
      ink: "oklch(20% 0.016 75)",
    },
  },
  {
    id: "parlamento",
    label: "Konferans Salonu",
    description: "Derin lacivert yüzey ve diplomatik kobalt",
    scheme: "dark",
    metaColor: "#040c16",
    swatches: {
      canvas: "oklch(15% 0.026 254)",
      card: "oklch(19.2% 0.03 254)",
      accent: "oklch(76% 0.115 242)",
      ink: "oklch(91.5% 0.008 245)",
    },
  },
  {
    id: "warm-booth",
    label: "Sıcak Kabin",
    description: "Düşük mavi ışıklı sıcak ceviz ve bakır",
    scheme: "dark",
    metaColor: "#100905",
    swatches: {
      canvas: "oklch(15% 0.015 54)",
      card: "oklch(19.2% 0.018 54)",
      accent: "oklch(74% 0.14 50)",
      ink: "oklch(90.5% 0.015 78)",
    },
  },
  {
    id: "high-contrast",
    label: "Yüksek Kontrast",
    description: "Loş kabinler için yüksek ayrım (AAA)",
    scheme: "dark",
    metaColor: "#010101",
    swatches: {
      canvas: "oklch(6% 0.004 255)",
      card: "oklch(10% 0.006 255)",
      accent: "oklch(86% 0.155 88)",
      ink: "oklch(99% 0.002 85)",
    },
  },
] as const;

export interface UiModeOption {
  id: UiMode;
  label: string;
  description: string;
}

export const UI_MODE_OPTIONS: readonly UiModeOption[] = [
  {
    id: "simple",
    label: "Sade",
    description: "Yalnızca temel pratik, kayıt ve dinleme araçları",
  },
  {
    id: "balanced",
    label: "Dengeli",
    description: "Günlük pratik için temel ayarlar ve kabin notları",
  },
  {
    id: "detailed",
    label: "Detaylı",
    description: "Tüm stüdyo araçları, filtreler, rubrik ve analizler",
  },
] as const;

export function isValidThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEME_IDS as readonly string[]).includes(value);
}

export function isValidUiMode(value: unknown): value is UiMode {
  return typeof value === "string" && (UI_MODE_IDS as readonly string[]).includes(value);
}

export function getStoredTheme(): ThemeId {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isValidThemeId(raw) ? raw : "booth-dark";
  } catch {
    return "booth-dark";
  }
}

export function getStoredUiMode(): UiMode {
  try {
    const raw = window.localStorage.getItem(UI_MODE_STORAGE_KEY);
    return isValidUiMode(raw) ? raw : "detailed";
  } catch {
    return "detailed";
  }
}

export function saveStoredUiMode(mode: UiMode): void {
  if (!isValidUiMode(mode)) {
    return;
  }
  try {
    window.localStorage.setItem(UI_MODE_STORAGE_KEY, mode);
  } catch {
    return;
  }
}

export function applyTheme(theme: ThemeId): void {
  const safeTheme: ThemeId = isValidThemeId(theme) ? theme : "booth-dark";
  const preset =
    THEME_PRESETS.find((item) => item.id === safeTheme) ?? THEME_PRESETS[0];

  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.setAttribute("data-theme-switching", "");
    root.dataset.theme = preset.id;
    root.classList.toggle("dark", preset.scheme === "dark");
    root.classList.toggle("light", preset.scheme === "light");
    root.style.colorScheme = preset.scheme;

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", preset.metaColor);
    }

    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          root.removeAttribute("data-theme-switching");
        });
      });
    } else {
      root.removeAttribute("data-theme-switching");
    }
  }

  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preset.id);
  } catch {
    return;
  }
}

export function getStoredAnimationsEnabled(): boolean {
  try {
    return window.localStorage.getItem(ANIMATIONS_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function applyAnimationsEnabled(enabled: boolean): void {
  const value = enabled ? "on" : "off";

  if (typeof document !== "undefined") {
    document.documentElement.dataset.animations = value;
  }

  try {
    window.localStorage.setItem(ANIMATIONS_STORAGE_KEY, value);
  } catch {
    return;
  }
}
