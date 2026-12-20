import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronUp,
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
    subtitle: "Hızlı · tonlu",
  },
  {
    id: "gemini-flash",
    title: "Gemini Flash",
    subtitle: "Yüksek ifade",
  },
  {
    id: "edge",
    title: "Edge Seslendirme",
    subtitle: "Hesap gerekmez",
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
  const [isMicFiltersOpen, setIsMicFiltersOpen] = useState(false);
  const [hoveredTooltipKey, setHoveredTooltipKey] = useState<string | null>(null);
  const [pinnedTooltipKey, setPinnedTooltipKey] = useState<string | null>(null);
  const tooltipWrapperRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!isMicFiltersOpen) {
      setHoveredTooltipKey(null);
      setPinnedTooltipKey(null);
    }
  }, [isMicFiltersOpen]);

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
      const target = event.target as Node;
      if (pinnedTooltipKey) {
        const activeWrapper = tooltipWrapperRefs.current[pinnedTooltipKey];
        if (!activeWrapper || !activeWrapper.contains(target)) {
          setPinnedTooltipKey(null);
          setHoveredTooltipKey(null);
        }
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
  const showUsageStrip = Boolean(dailyUsage) && (hasGeminiApiKey || !isEdgeSelected);
  const activeFilterCount = [echoCancellation, autoGainControl, noiseSuppression].filter(Boolean).length;
  const activeTooltipKey = pinnedTooltipKey ?? hoveredTooltipKey;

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
                Dil yönü, hedef hız, konuşmacı profili ve seslendirme motoru
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-3.5 p-4">
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">Dil Yönü</span>
            <div
              className="grid grid-cols-2 gap-1 rounded-[10px] border border-line-subtle bg-surface-input p-1"
              role="radiogroup"
              aria-label="Dil yönü"
            >
              <button
                type="button"
                role="radio"
                aria-checked={language === "en-tr"}
                disabled={disabled}
                onClick={() => onLanguageChange("en-tr")}
                className={`studio-btn flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-left ${
                  language === "en-tr"
                    ? "border-line-strong bg-surface-raised text-ink-primary"
                    : "border-transparent bg-transparent text-ink-secondary hover:text-ink-primary"
                } disabled:opacity-50`}
              >
                <div>
                  <span className="block font-mono text-xs font-semibold">EN → TR</span>
                  <span
                    className={`block text-[11px] ${
                      language === "en-tr" ? "text-ink-secondary" : "text-ink-muted"
                    }`}
                  >
                    İngilizce kaynak
                  </span>
                </div>
                {language === "en-tr" && (
                  <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-amber" />
                )}
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={language === "tr-en"}
                disabled={disabled}
                onClick={() => onLanguageChange("tr-en")}
                className={`studio-btn flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-left ${
                  language === "tr-en"
                    ? "border-line-strong bg-surface-raised text-ink-primary"
                    : "border-transparent bg-transparent text-ink-secondary hover:text-ink-primary"
                } disabled:opacity-50`}
              >
                <div>
                  <span className="block font-mono text-xs font-semibold">TR → EN</span>
                  <span
                    className={`block text-[11px] ${
                      language === "tr-en" ? "text-ink-secondary" : "text-ink-muted"
                    }`}
                  >
                    Türkçe kaynak
                  </span>
                </div>
                {language === "tr-en" && (
                  <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-amber" />
                )}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">Konuşma Hızı</span>
            <div
              className="grid grid-cols-2 gap-1 rounded-[10px] border border-line-subtle bg-surface-input p-1 xl:grid-cols-4"
              role="radiogroup"
              aria-label="Konuşma hızı"
            >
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
                    className={`studio-btn rounded-lg border px-2.5 py-1.5 text-left ${
                      active
                        ? "border-line-strong bg-surface-raised text-ink-primary"
                        : "border-transparent bg-transparent text-ink-secondary hover:text-ink-primary"
                    } disabled:opacity-50`}
                  >
                    <span className="flex items-center justify-between gap-1 text-xs font-semibold leading-snug">
                      <span className="truncate">{preset.label}</span>
                      {active && (
                        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-amber" />
                      )}
                    </span>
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

            <div className={`grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-2 ${isEdgeSelected ? "opacity-60" : ""}`}>
              {TONE_PRESETS.map((preset) => {
                const active = customTone.trim() === "" && tonePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    disabled={disabled || isEdgeSelected}
                    onClick={() => onSelectTonePreset(preset.id)}
                    className={`studio-btn rounded-[10px] border px-3 py-2 text-left ${
                      active
                        ? "border-line-strong border-l-2 border-l-accent-amber bg-surface-raised text-ink-primary"
                        : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                    } disabled:cursor-not-allowed disabled:opacity-60`}
                  >
                    <span className="flex items-center justify-between gap-1.5 text-xs font-semibold text-ink-primary">
                      <span className="truncate">{preset.label}</span>
                      {active && (
                        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-amber" />
                      )}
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
                    ? "Gemini motorlarında etkinleşir"
                    : "Özel profil (örn. sakin büyükelçi, tempolu moderatör)"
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
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="Seslendirme motoru">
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
                    className={`studio-btn rounded-[10px] border px-2.5 py-2 text-left ${
                      active
                        ? "border-line-strong bg-surface-raised text-ink-primary"
                        : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                    } disabled:opacity-50`}
                  >
                    <span className="flex items-center justify-between gap-1 text-xs font-semibold">
                      <span className="truncate">{option.title}</span>
                      {active && (
                        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-amber" />
                      )}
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

            {isGeminiMissingKey && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-xs">
                <div className="flex items-start gap-2 text-ink-primary">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                  <span>
                    <span translate="no">Gemini</span> anahtarı kayıtlı değil. 1 dakikada ücretsiz anahtar ekleyebilir veya hesap gerektirmeyen Edge Seslendirme&apos;ye geçebilirsin.
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onOpenApiTutorial}
                    className="studio-btn inline-flex items-center gap-1.5 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-xs font-semibold text-accent-amber hover:bg-accent-amber-soft-hover"
                  >
                    <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    Anahtar Ekle (1 dk)
                  </button>
                  <button
                    type="button"
                    onClick={() => onEngineChange("edge")}
                    className="studio-btn rounded-lg border border-line-default bg-surface-card px-2.5 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
                  >
                    Edge&apos;e Geç
                  </button>
                </div>
              </div>
            )}

            {isEdgeSelected && !hasGeminiApiKey && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line-subtle bg-surface-input px-3 py-2 text-xs text-ink-secondary">
                <span className="leading-relaxed">
                  Edge Seslendirme hesap gerektirmeden çalışır. Konuşmacı profilleri için 1 dakikada ücretsiz <span translate="no">Gemini</span> anahtarı ekleyebilirsin.
                </span>
                <button
                  type="button"
                  onClick={onOpenApiTutorial}
                  className="studio-btn inline-flex shrink-0 items-center gap-1 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1 text-[11px] font-semibold text-accent-amber hover:bg-accent-amber-soft-hover"
                >
                  <span>Kurulum Rehberi</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            )}

            {showUsageStrip && dailyUsage && (
              <div className="space-y-1.5 rounded-[10px] border border-line-subtle bg-surface-input px-3 py-2 text-[11px]">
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
                      Sınır görüldü — Edge yedeği aktif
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

          <div
            onClick={() => {
              if (!disabled) {
                onHideTextChange(!hideTextDuringPractice);
              }
            }}
            className={`flex items-center justify-between gap-3 rounded-[10px] border border-line-subtle bg-surface-input px-3 py-2.5 ${
              disabled ? "opacity-55" : "cursor-pointer hover:border-line-default"
            }`}
          >
            <div className="min-w-0">
              <span id="hide-text-switch-label" className="block text-xs font-semibold text-ink-primary">
                Pratik sırasında metni gizle (Önerilen)
              </span>
              <span className="block text-[11px] text-ink-muted">
                Takıldığında tek tıkla veya <kbd className="studio-kbd mx-0.5">T</kbd> tuşuyla aktif paragrafı açabilirsin.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={hideTextDuringPractice}
              aria-labelledby="hide-text-switch-label"
              disabled={disabled}
              onClick={(event) => {
                event.stopPropagation();
                onHideTextChange(!hideTextDuringPractice);
              }}
              className={`studio-switch-track relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border ${
                hideTextDuringPractice
                  ? "border-accent-amber bg-accent-amber"
                  : "border-line-default bg-surface-raised"
              } disabled:cursor-not-allowed`}
            >
              <span
                aria-hidden="true"
                className={`studio-switch-thumb inline-block h-3.5 w-3.5 rounded-full ${
                  hideTextDuringPractice
                    ? "translate-x-4 bg-ink-on-accent"
                    : "translate-x-0.5 bg-ink-secondary"
                }`}
              />
            </button>
          </div>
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
              className={`studio-btn inline-flex h-[34px] items-center gap-1.5 rounded-[10px] border px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45 ${
                isLoopbackEnabled
                  ? "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald hover:bg-studio-emerald-soft-hover"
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

          <div className="border-t border-line-subtle pt-3">
            <button
              type="button"
              aria-expanded={isMicFiltersOpen}
              aria-controls="advanced-mic-filters-panel"
              onClick={() => setIsMicFiltersOpen((prev) => !prev)}
              className="studio-btn flex w-full items-center justify-between gap-2 rounded-[10px] border border-line-subtle bg-surface-input px-3 py-2 text-left hover:border-line-default hover:bg-surface-raised/60"
            >
              <span className="text-xs font-medium text-ink-secondary">
                Gelişmiş Mikrofon Filtreleri
              </span>
              <span className="inline-flex items-center gap-2">
                <span
                  className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium ${
                    activeFilterCount > 0
                      ? "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald"
                      : "border-line-subtle bg-surface-card text-ink-muted"
                  }`}
                >
                  {activeFilterCount === 0 ? "Ham ses" : `${activeFilterCount} aktif`}
                </span>
                {isMicFiltersOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                )}
              </span>
            </button>

            {isMicFiltersOpen && (
              <div id="advanced-mic-filters-panel" className="mt-2 space-y-1.5">
                {MIC_FILTERS.map((filter) => {
                  const checked = filterValues[filter.key];
                  const appliedVal = appliedConstraints?.[filter.key];
                  const hasApplied = isMicMonitoring && typeof appliedVal === "boolean";
                  const matchesRequested = hasApplied && appliedVal === checked;
                  const tooltipId = `mic-filter-tip-${filter.key}`;
                  const labelId = `mic-filter-label-${filter.key}`;
                  const isTooltipOpen = activeTooltipKey === filter.key;

                  return (
                    <div
                      key={filter.key}
                      className="relative flex items-center justify-between gap-2 rounded-[10px] border border-line-subtle bg-surface-input px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={checked}
                          aria-labelledby={labelId}
                          disabled={disabled}
                          onClick={() => filterHandlers[filter.key](!checked)}
                          className={`studio-switch-track relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border ${
                            checked
                              ? "border-accent-amber bg-accent-amber"
                              : "border-line-default bg-surface-raised"
                          } disabled:cursor-not-allowed disabled:opacity-50`}
                        >
                          <span
                            aria-hidden="true"
                            className={`studio-switch-thumb inline-block h-2.5 w-2.5 rounded-full ${
                              checked
                                ? "translate-x-3.5 bg-ink-on-accent"
                                : "translate-x-0.5 bg-ink-secondary"
                            }`}
                          />
                        </button>
                        <button
                          id={labelId}
                          type="button"
                          disabled={disabled}
                          onClick={() => filterHandlers[filter.key](!checked)}
                          className="truncate text-left text-xs font-medium text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {filter.label}
                        </button>
                      </div>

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
                          ref={(node) => {
                            tooltipWrapperRefs.current[filter.key] = node;
                          }}
                          onMouseEnter={() => {
                            if (pinnedTooltipKey && pinnedTooltipKey !== filter.key) {
                              setPinnedTooltipKey(null);
                            }
                            setHoveredTooltipKey(filter.key);
                          }}
                          onMouseLeave={() =>
                            setHoveredTooltipKey((prev) => (prev === filter.key ? null : prev))
                          }
                        >
                          <button
                            type="button"
                            aria-label={`${filter.label} hakkında bilgi`}
                            aria-describedby={isTooltipOpen ? tooltipId : undefined}
                            aria-expanded={isTooltipOpen}
                            onFocus={() => {
                              if (pinnedTooltipKey && pinnedTooltipKey !== filter.key) {
                                setPinnedTooltipKey(null);
                              }
                              setHoveredTooltipKey(filter.key);
                            }}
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
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
