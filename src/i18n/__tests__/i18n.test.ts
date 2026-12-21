import { describe, expect, it } from "vitest";
import {
  formatPercent,
  formatPlural,
  formatWpm,
  localizeBackendMessage,
  resolveToneLabel,
  resolveTonePresetId,
} from "../index";
import { en } from "../locales/en";
import { tr } from "../locales/tr";

function collectLeafKeys(obj: unknown, prefix = ""): string[] {
  if (obj === null || typeof obj !== "object") {
    return [prefix];
  }
  const record = obj as Record<string, unknown>;
  if ("one" in record && "other" in record && Object.keys(record).length === 2) {
    return [prefix];
  }
  return Object.keys(record)
    .sort()
    .flatMap((key) => collectLeafKeys(record[key], prefix ? `${prefix}.${key}` : key));
}

describe("i18n catalogs and formatters", () => {
  it("keeps 100% key parity between tr and en catalogs", () => {
    expect(collectLeafKeys(en)).toEqual(collectLeafKeys(tr));
  });

  it("formats percentages and WPM according to active locale", () => {
    expect(formatPercent(30, "tr")).toBe("%30");
    expect(formatPercent(30, "en")).toBe("30%");
    expect(formatWpm(120, "tr")).toBe("~120 kelime/dk");
    expect(formatWpm(120, "en")).toBe("~120 wpm");
  });

  it("resolves English and Turkish plurals cleanly", () => {
    expect(formatPlural(en.source.wordCount, 1, "en")).toBe("1 word");
    expect(formatPlural(en.source.wordCount, 5, "en")).toBe("5 words");
    expect(formatPlural(tr.source.wordCount, 1, "tr")).toBe("1 kelime");
    expect(formatPlural(tr.source.wordCount, 5, "tr")).toBe("5 kelime");
  });

  it("maps canonical tone IDs and legacy labels across both locales", () => {
    expect(resolveTonePresetId("Diplomatik / Parlamento")).toBe("diplomatic");
    expect(resolveTonePresetId("Resmi Devlet Konuşması")).toBe("state-address");
    expect(resolveToneLabel("diplomatic", "en")).toBe("Diplomatic / Parliament");
    expect(resolveToneLabel("Diplomatik / Parlamento", "en")).toBe("Diplomatic / Parliament");
    expect(resolveToneLabel("state-address", "tr")).toBe("Resmî Devlet Konuşması");
  });

  it("localizes Rust backend warnings and notices into both TR and EN", () => {
    const keyringWarn =
      "OS keyring unavailable (dbus error); API key was saved to the local settings file.";
    expect(localizeBackendMessage(keyringWarn, "tr")).toContain(
      "İşletim sistemi kasasına erişilemedi",
    );
    expect(localizeBackendMessage(keyringWarn, "en")).toContain("OS keychain unavailable");

    const missingKeyNotice =
      "Gemini API anahtarı kayıtlı değil; anahtarsız Edge Seslendirme kullanıldı (konuşmacı profilleri uygulanmaz).";
    expect(localizeBackendMessage(missingKeyNotice, "en")).toContain("No Gemini API key saved");

    const rateLimitNotice =
      "Gemini ücretsiz kullanım sınırına ulaşıldı; ücretsiz Edge sesine geçildi. Ses kalitesi ve konuşmacı tonlarında farklılık olabilir.";
    expect(localizeBackendMessage(rateLimitNotice, "en")).toContain("Gemini free tier limit reached");

    const keylessPolishNotice =
      "Anahtarsız düzenleme yalnızca temel paragraf ve biçim düzeltmesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarını gir.";
    expect(localizeBackendMessage(keylessPolishNotice, "en")).toContain("Keyless editing");
  });
});
