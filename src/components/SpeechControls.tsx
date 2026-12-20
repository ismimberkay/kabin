import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Headphones,
  Info,
  Mic,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { AppliedMicConstraints } from "../audio/types";
import { SPEED_PRESETS, TONE_PRESETS } from "../types/app";
import type {
  AudioInputDevice,
  DailyUsageStats,
  LanguageDirection,
  SpeedLevel,
  TtsEngine,
} from "../types/app";
import { VuMeter } from "./VuMeter";

export interface SpeechControlsProps {
  language: LanguageDirection;
  onLanguageChange: (language: LanguageDirection) => void;
  speed: SpeedLevel;
  onSpeedChange: (speed: SpeedLevel) => void;
  tonePresetId: string;
  customTone: string;
  onSelectTonePreset: (presetId: string) => void;
  onCustomToneChange: (value: string) => void;
  engine: TtsEngine;
  onEngineChange: (engine: TtsEngine) => void;
  hasGeminiApiKey: boolean;
  dailyUsage: DailyUsageStats | null;
  onOpenApiTutorial: () => void;
  hideTextDuringPractice: boolean;
  onHideTextChange: (hide: boolean) => void;
  devices: AudioInputDevice[];
  selectedMicId: string;
  onSelectMic: (deviceId: string) => void;
  onRefreshDevices: () => void;
  onRetryMic: () => void;
  isRefreshingDevices: boolean;
  micError: string | null;
  vuRms: number;
  vuPeak: number;
  vuClipping: boolean;
  isMicMonitoring: boolean;
  isLoopbackEnabled: boolean;
  onToggleLoopback: (enabled: boolean) => void;
  appliedConstraints: AppliedMicConstraints | null;
  echoCancellation: boolean;
  autoGainControl: boolean;
  noiseSuppression: boolean;
  onToggleEchoCancellation: (enabled: boolean) => void;
  onToggleAutoGainControl: (enabled: boolean) => void;
  onToggleNoiseSuppression: (enabled: boolean) => void;
  disabled?: boolean;
}

const ENGINE_OPTIONS: ReadonlyArray<{ id: TtsEngine; title: string; subtitle: string }> = [
  {
    id: "gemini-lite",
    title: "Gemini Flash-Lite",
    subtitle: "3.8 · Hızlı & tonlu",
  },
  {
    id: "gemini-flash",
    title: "Gemini Flash",
    subtitle: "3.8 · Yüksek ifade",
  },
  {
    id: "edge",
    title: "Edge TTS",
    subtitle: "Anahtarsız · Ücretsiz",
  },
];

interface FilterItemConfig {
  key: "echoCancellation" | "autoGainControl" | "noiseSuppression";
  label: string;
  title: string;
  description: string;
}

const MIC_FILTERS: readonly FilterItemConfig[] = [
  {
    key: "echoCancellation",
    label: "Yankı Engelleme",
    title: "Yankı Engelleme (AEC)",
    description:
      "Hoparlörden çıkan sesi analiz edip mikrofona geri sızmasını bastırır. Kulaklık kullanırken kapalı tutman çeviri sesinde kesilme ve boğulma olmasını önler.",
  },
  {
    key: "autoGainControl",
    label: "Otomatik Kazanç",
    title: "Otomatik Kazanç (AGC)",
    description:
      "Mikrofon ses düzeyini anlık olarak yükseltip alçaltır. Simultane çeviride nefes aralarında oda gürültüsünü şişirebileceği için kulaklıkla kapalı kalması daha dengeli kayıt verir.",
  },
  {
    key: "noiseSuppression",
    label: "Gürültü Bastırma",
    title: "Gürültü Bastırma (NS)",
    description:
      "Fan ve arka plan uğultusunu dijital filtreyle azaltır. Hızlı konuşmada sessiz harfleri yutabildiği için sessiz ortamda ve kulaklıkla kapalı tutman daha net diksiyon sağlar.",
  },
];

export function SpeechControls({
  language,
  onLanguageChange,
  speed,
  onSpeedChange,
  tonePresetId,
  customTone,
  onSelectTonePreset,
  onCustomToneChange,
  engine,
  onEngineChange,
  hasGeminiApiKey,
  dailyUsage,
  onOpenApiTutorial,
  hideTextDuringPractice,
  onHideTextChange,
  devices,
  selectedMicId,
  onSelectMic,
  onRefreshDevices,
  onRetryMic,
  isRefreshingDevices,
  micError,
  vuRms,
  vuPeak,
  vuClipping,
  isMicMonitoring,
  isLoopbackEnabled,
  onToggleLoopback,
  appliedConstraints,
  echoCancellation,
  autoGainControl,
  noiseSuppression,
  onToggleEchoCancellation,
  onToggleAutoGainControl,
  onToggleNoiseSuppression,
  disabled = false,
}: SpeechControlsProps) {
  const [hoveredTooltipKey, setHoveredTooltipKey] = useState<string | null>(null);
  const [pinnedTooltipKey, setPinnedTooltipKey] = useState<string | null>(null);
  const filtersContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!hoveredTooltipKey && !pinnedTooltipKey) {
      return;
    }

    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setHoveredTooltipKey(null);
        setPinnedTooltipKey(null);
      }
    };

    const handleOutsideClick = (event: MouseEvent) => {
      if (
        filtersContainerRef.current &&
        !filtersContainerRef.current.contains(event.target as Node)
      ) {
        setPinnedTooltipKey(null);
        setHoveredTooltipKey(null);
      }
    };

    window.addEventListener("keydown", handleWindowKeyDown);
    window.addEventListener("mousedown", handleOutsideClick);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown);
      window.removeEventListener("mousedown", handleOutsideClick);
    };
  }, [hoveredTooltipKey, pinnedTooltipKey]);

  const isEdgeSelected = engine === "edge";
  const isGeminiMissingKey = !isEdgeSelected && !hasGeminiApiKey;

  const filterValues: Record<FilterItemConfig["key"], boolean> = {
    echoCancellation,
    autoGainControl,
    noiseSuppression,
  };

  const filterHandlers: Record<FilterItemConfig["key"], (enabled: boolean) => void> = {
    echoCancellation: onToggleEchoCancellation,
    autoGainControl: onToggleAutoGainControl,
    noiseSuppression: onToggleNoiseSuppression,
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="studio-card overflow-hidden" aria-labelledby="speech-controls-heading">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 id="speech-controls-heading" className="text-sm font-semibold text-ink-primary">
                Konuşma ve Seslendirme Paneli
              </h2>
              <p className="text-xs text-ink-muted">
                Dil yönü, hedef hız, konuşmacı profili ve TTS motoru
              </p>
            </div>
          </div>

          {!hasGeminiApiKey && (
            <button
              type="button"
              onClick={onOpenApiTutorial}
              className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-[11px] font-medium text-accent-amber hover:bg-surface-raised"
            >
              <BookOpen className="h-3 w-3" aria-hidden="true" />
              API Kurulum Rehberi
            </button>
          )}
        </div>

        <div className="space-y-3.5 p-4">
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">Dil Yönü</span>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Dil yönü">
              <button
                type="button"
                role="radio"
                aria-checked={language === "en-tr"}
                disabled={disabled}
                onClick={() => onLanguageChange("en-tr")}
                className={`studio-btn rounded-lg border px-3 py-2 text-left ${
                  language === "en-tr"
                    ? "border-accent-amber-border bg-accent-amber-soft text-ink-primary"
                    : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                } disabled:opacity-50`}
              >
                <span className="block font-mono text-xs font-semibold">EN → TR</span>
                <span
                  className={`block text-[11px] ${
                    language === "en-tr" ? "text-ink-secondary" : "text-ink-muted"
                  }`}
                >
                  İngilizce kaynak
                </span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={language === "tr-en"}
                disabled={disabled}
                onClick={() => onLanguageChange("tr-en")}
                className={`studio-btn rounded-lg border px-3 py-2 text-left ${
                  language === "tr-en"
                    ? "border-accent-amber-border bg-accent-amber-soft text-ink-primary"
                    : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                } disabled:opacity-50`}
              >
                <span className="block font-mono text-xs font-semibold">TR → EN</span>
                <span
                  className={`block text-[11px] ${
                    language === "tr-en" ? "text-ink-secondary" : "text-ink-muted"
                  }`}
                >
                  Türkçe kaynak
                </span>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">Konuşma Hızı</span>
            <div className="grid grid-cols-2 gap-1.5 xl:grid-cols-4" role="radiogroup" aria-label="Konuşma hızı">
              {SPEED_PRESETS.map((preset) => {
                const active = speed === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={disabled}
                    onClick={() => onSpeedChange(preset.id)}
                    className={`studio-btn rounded-lg border px-2.5 py-2 text-left ${
                      active
                        ? "border-accent-amber-border bg-accent-amber-soft text-ink-primary"
                        : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                    } disabled:opacity-50`}
                  >
                    <span className="block text-xs font-semibold leading-snug">{preset.label}</span>
                    <span
                      className={`mt-0.5 block whitespace-nowrap font-mono text-[11px] tabular-nums ${
                        active ? "text-ink-secondary" : "text-ink-muted"
                      }`}
                    >
                      {preset.wpmLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary">Konuşmacı Profili</span>
              <span className="text-[11px] text-ink-muted">
                {isEdgeSelected ? "Yalnızca Gemini motorlarında aktif" : "Stüdyo ses yönlendirmesi"}
              </span>
            </div>

            <div className={`grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 ${isEdgeSelected ? "opacity-60" : ""}`}>
              {TONE_PRESETS.map((preset) => {
                const active = customTone.trim() === "" && tonePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    disabled={disabled || isEdgeSelected}
                    onClick={() => onSelectTonePreset(preset.id)}
                    className={`studio-btn rounded-lg border px-3 py-2 text-left ${
                      active
                        ? "border-accent-amber-border bg-accent-amber-soft text-ink-primary"
                        : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                    } disabled:cursor-not-allowed disabled:opacity-60`}
                  >
                    <span
                      className={`block text-xs font-semibold ${
                        active ? "text-accent-amber" : "text-ink-primary"
                      }`}
                    >
                      {preset.label}
                    </span>
                    <span
                      className={`mt-0.5 block text-[11px] leading-snug ${
                        active ? "text-ink-secondary" : "text-ink-muted"
                      }`}
                    >
                      {preset.description}
                    </span>
                  </button>
                );
              })}
            </div>

            <div>
              <label htmlFor="custom-tone-input" className="sr-only">
                Özel Profil
              </label>
              <input
                id="custom-tone-input"
                type="text"
                value={customTone}
                onChange={(event) => onCustomToneChange(event.target.value)}
                disabled={disabled || isEdgeSelected}
                placeholder={
                  isEdgeSelected
                    ? "Özel profil seçimi Gemini motorlarında etkinleşir…"
                    : "Özel Profil (isteğe bağlı — örn. tempolu moderatör, sakin büyükelçi, vurgulu ekonomist)…"
                }
                className="studio-input w-full px-3 py-2 text-xs text-ink-primary placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-55"
              />
            </div>
          </div>

          <div className="space-y-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
              <Sparkles className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
              Seslendirme Motoru
            </span>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3" role="radiogroup" aria-label="Seslendirme motoru">
              {ENGINE_OPTIONS.map((option) => {
                const active = engine === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={disabled}
                    onClick={() => onEngineChange(option.id)}
                    className={`studio-btn rounded-lg border px-2.5 py-2 text-left ${
                      active
                        ? "border-accent-amber-border bg-accent-amber-soft text-ink-primary"
                        : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                    } disabled:opacity-50`}
                  >
                    <span translate="no" className="block text-xs font-semibold">
                      {option.title}
                    </span>
                    <span
                      className={`mt-0.5 block text-[11px] ${
                        active ? "text-ink-secondary" : "text-ink-muted"
                      }`}
                    >
                      {option.subtitle}
                    </span>
                  </button>
                );
              })}
            </div>

            {isEdgeSelected && (
              <div className="flex items-start gap-2 rounded-lg border border-line-default bg-surface-input px-3 py-2 text-xs text-ink-secondary">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                <p className="leading-relaxed">
                  <span translate="no">Edge TTS</span> anahtarsız sabit nöral sesler kullanır; konuşmacı profilleri için{" "}
                  <span translate="no">Gemini</span> motorlarını seçebilirsin.
                </p>
              </div>
            )}

            {isGeminiMissingKey && (
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-2.5 text-xs">
                <div className="flex items-start gap-2 text-ink-primary">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                  <span>
                    <span translate="no">Gemini</span> API anahtarı henüz kayıtlı değil. 1 dakikada ücretsiz anahtar alabilir veya anahtarsız{" "}
                    <span translate="no">Edge TTS</span> ile devam edebilirsin.
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onOpenApiTutorial}
                    className="studio-btn inline-flex items-center gap-1.5 rounded-md border border-accent-amber-border bg-surface-card px-2.5 py-1 text-xs font-semibold text-accent-amber hover:bg-surface-raised"
                  >
                    <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    Nasıl Alınır? (1 dk)
                  </button>
                  <button
                    type="button"
                    onClick={() => onEngineChange("edge")}
                    className="studio-btn rounded-md border border-line-default bg-surface-card px-2.5 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                  >
                    Edge TTS&apos;ye Geç
                  </button>
                </div>
              </div>
            )}

            {(isEdgeSelected || !hasGeminiApiKey) && (
              <button
                type="button"
                onClick={onOpenApiTutorial}
                className="studio-btn flex w-full items-center justify-between gap-2 rounded-lg border border-line-subtle bg-surface-input px-3 py-2 text-left text-[11px] text-ink-secondary hover:border-accent-amber-border hover:bg-surface-raised hover:text-ink-primary"
              >
                <span className="leading-relaxed">
                  Ses kalitesinde sorun mu yaşıyorsun veya daha doğal konuşmacı tonları mı istiyorsun? 1 dakikanı ayırıp ücretsiz Gemini anahtarı ekleyebilirsin
                </span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
              </button>
            )}

            {dailyUsage && (
              <div className="space-y-1.5 rounded-lg border border-line-subtle bg-surface-input px-3 py-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-ink-secondary">
                    <Activity className="h-3 w-3 shrink-0 text-accent-amber" aria-hidden="true" />
                    <span>
                      Bugünkü <span translate="no">Gemini</span>:{" "}
                      <strong className="font-semibold text-ink-primary">
                        {dailyUsage.geminiTtsCalls}
                      </strong>{" "}
                      seslendirme · Önbellek tasarrufu:{" "}
                      <strong className="font-semibold text-studio-emerald">
                        {dailyUsage.cacheHitsSaved}
                      </strong>
                    </span>
                  </span>

                  {dailyUsage.rateLimitedToday && (
                    <span className="inline-flex items-center gap-1 rounded border border-accent-amber-border bg-accent-amber-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent-amber">
                      <AlertTriangle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                      Sınır görüldü — Edge yedeği aktif (kalite farklı olabilir)
                    </span>
                  )}
                </div>

                {!isEdgeSelected && (
                  <p className="text-[11px] text-ink-muted">
                    Metin düzenleme ayrı metin kotasını kullanır, ses hakkından yemez.
                  </p>
                )}
              </div>
            )}
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line-subtle bg-surface-input px-3 py-2.5">
            <input
              type="checkbox"
              checked={hideTextDuringPractice}
              onChange={(event) => onHideTextChange(event.target.checked)}
              disabled={disabled}
              className="mt-0.5 h-4 w-4 accent-[var(--color-accent-amber)]"
            />
            <div>
              <span className="block text-xs font-semibold text-ink-primary">
                Pratik sırasında metni gizle (Önerilen)
              </span>
              <span className="block text-[11px] text-ink-muted">
                Takıldığında tek tıkla veya <kbd className="studio-kbd mx-0.5">T</kbd> tuşuyla aktif paragrafı açabilirsin.
              </span>
            </div>
          </label>
        </div>
      </section>

      <section className="studio-card overflow-visible" aria-labelledby="mic-controls-heading">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-studio-emerald-soft text-studio-emerald">
              <Mic className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 id="mic-controls-heading" className="text-sm font-semibold text-ink-primary">
                Mikrofon ve Giriş Kontrolü
              </h2>
              <p className="text-xs text-ink-muted">
                Seviye ölçer, canlı dinleme testi ve ses işleme filtreleri
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-md border border-line-subtle bg-surface-input px-2 py-1 text-[11px] text-ink-secondary">
            <Headphones className="h-3 w-3 text-accent-amber" aria-hidden="true" />
            Kulaklık önerilir
          </span>
        </div>

        <div className="space-y-3.5 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="mic-device-select" className="sr-only">
              Mikrofon seçimi
            </label>
            <select
              id="mic-device-select"
              value={selectedMicId}
              onChange={(event) => onSelectMic(event.target.value)}
              disabled={disabled}
              className="studio-input min-w-[160px] flex-1 px-3 py-2 text-xs text-ink-primary disabled:opacity-50"
            >
              {devices.length === 0 ? (
                <option value="">Varsayılan sistem mikrofonu</option>
              ) : (
                devices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || "Mikrofon"}
                  </option>
                ))
              )}
            </select>

            <button
              type="button"
              onClick={onRefreshDevices}
              disabled={disabled || isRefreshingDevices}
              aria-label="Mikrofon listesini yenile"
              className="studio-btn inline-flex h-[34px] items-center gap-1.5 rounded-lg border border-line-default bg-surface-raised px-2.5 text-xs font-medium text-ink-secondary hover:border-line-strong hover:text-ink-primary disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshingDevices ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Yenile
            </button>

            <button
              type="button"
              aria-pressed={isLoopbackEnabled}
              disabled={disabled || !isMicMonitoring}
              onClick={() => onToggleLoopback(!isLoopbackEnabled)}
              className={`studio-btn inline-flex h-[34px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45 ${
                isLoopbackEnabled
                  ? "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald hover:bg-surface-raised"
                  : "border-line-default bg-surface-raised text-ink-primary hover:border-line-strong"
              }`}
            >
              {isLoopbackEnabled ? (
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              )}
              <span>{isLoopbackEnabled ? "Dinleme Açık" : "Kendi Sesimi Dinle (Test)"}</span>
            </button>
          </div>

          {isLoopbackEnabled && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs text-ink-primary"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
              <span>
                Mikrofon sesi anlık olarak kulaklığına veriliyor. Hoparlör kullanıyorsan yankı oluşabilir — kulaklıkla test et. Pratiğe geçerken otomatik kapanır.
              </span>
            </div>
          )}

          {micError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
                <span>{micError}</span>
              </div>
              <button
                type="button"
                onClick={onRetryMic}
                className="studio-btn inline-flex items-center gap-1 rounded-md border border-line-default bg-surface-card px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-raised"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Tekrar Dene
              </button>
            </div>
          )}

          <VuMeter
            rms={vuRms}
            peak={vuPeak}
            clipping={vuClipping}
            isActive={isMicMonitoring}
            label="Canlı Mikrofon Seviyesi"
          />

          <div ref={filtersContainerRef} className="space-y-1.5 border-t border-line-subtle pt-3">
            {MIC_FILTERS.map((filter) => {
              const checked = filterValues[filter.key];
              const appliedVal = appliedConstraints?.[filter.key];
              const hasApplied = isMicMonitoring && typeof appliedVal === "boolean";
              const matchesRequested = hasApplied && appliedVal === checked;
              const tooltipId = `mic-filter-tip-${filter.key}`;
              const isTooltipOpen =
                pinnedTooltipKey === filter.key || hoveredTooltipKey === filter.key;

              return (
                <div
                  key={filter.key}
                  className="relative flex items-center justify-between gap-2 rounded-lg border border-line-subtle bg-surface-input px-3 py-2"
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs text-ink-primary">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => filterHandlers[filter.key](event.target.checked)}
                      disabled={disabled}
                      className="h-3.5 w-3.5 shrink-0 accent-[var(--color-accent-amber)]"
                    />
                    <span className="font-medium">{filter.label}</span>
                  </label>

                  <div className="flex shrink-0 items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[10px]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          !hasApplied
                            ? "bg-line-strong"
                            : matchesRequested
                              ? appliedVal
                                ? "bg-studio-emerald"
                                : "bg-ink-muted"
                              : "bg-accent-amber"
                        }`}
                      />
                      <span
                        className={
                          !hasApplied
                            ? "text-ink-muted"
                            : matchesRequested
                              ? "text-ink-secondary"
                              : "text-accent-amber"
                        }
                      >
                        {!hasApplied
                          ? "Bekleniyor"
                          : matchesRequested
                            ? appliedVal
                              ? "Aktif · Uygulandı"
                              : "Kapalı · Ham ses"
                            : appliedVal
                              ? "Sürücü: Açık"
                              : "Sürücü: Kapalı"}
                      </span>
                    </span>

                    <div
                      onMouseEnter={() => setHoveredTooltipKey(filter.key)}
                      onMouseLeave={() =>
                        setHoveredTooltipKey((prev) => (prev === filter.key ? null : prev))
                      }
                    >
                      <button
                        type="button"
                        aria-label={`${filter.label} hakkında bilgi`}
                        aria-describedby={isTooltipOpen ? tooltipId : undefined}
                        aria-expanded={isTooltipOpen}
                        onFocus={() => setHoveredTooltipKey(filter.key)}
                        onBlur={() =>
                          setHoveredTooltipKey((prev) => (prev === filter.key ? null : prev))
                        }
                        onClick={() =>
                          setPinnedTooltipKey((prev) => {
                            const next = prev === filter.key ? null : filter.key;
                            if (next === null) {
                              setHoveredTooltipKey(null);
                            }
                            return next;
                          })
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.stopPropagation();
                            setPinnedTooltipKey(null);
                            setHoveredTooltipKey(null);
                          }
                        }}
                        className={`studio-btn flex h-6 w-6 items-center justify-center rounded-md ${
                          isTooltipOpen
                            ? "bg-surface-raised text-accent-amber"
                            : "text-ink-muted hover:bg-surface-raised hover:text-ink-primary"
                        }`}
                      >
                        <Info className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>

                      {isTooltipOpen && (
                        <div
                          id={tooltipId}
                          role="tooltip"
                          className="absolute bottom-full right-0 z-40 pb-2"
                        >
                          <div className="studio-tooltip-panel w-64 max-w-[calc(100vw-3rem)] rounded-lg border border-line-default bg-surface-card p-3 text-left">
                            <p className="text-xs font-semibold text-ink-primary">{filter.title}</p>
                            <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                              {filter.description}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
