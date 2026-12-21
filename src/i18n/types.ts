export type UiLanguage = "tr" | "en";

export const UI_LANGUAGES: readonly UiLanguage[] = ["tr", "en"] as const;

export interface PluralEntry {
  readonly one: string;
  readonly other: string;
}

export type WidenMessages<T> = T extends PluralEntry
  ? PluralEntry
  : T extends string
    ? string
    : T extends readonly (infer U)[]
      ? readonly WidenMessages<U>[]
      : T extends Record<string, unknown>
        ? { readonly [K in keyof T]: WidenMessages<T[K]> }
        : T;
