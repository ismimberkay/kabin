import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Headphones,
  Info,
  Mic,
  RefreshCw,
  RotateCcw,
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

const SPEED_SHORT_LABELS: Readonly<Record<SpeedLevel, string>> = {
  beginner: "Başlangıç",
  intermediate: "Orta",
  conversational: "Gündelik",
  fast: "Hızlı",
};

const ENGINE_OPTIONS: ReadonlyArray<{ id: TtsEngine; title: string; subtitle: string }> = [
  {
    id: "gemini-lite",
    title: "Gemini Flash-Lite",
    subtitle: "Hızlı ve tonlu seslendirme",
  },
  {
    id: "gemini-flash",
    title: "Gemini Flash",
    subtitle: "En yüksek ifade gücü",
  },
  {
    id: "edge",
    title: "Edge Seslendirme",
    subtitle: "Hesap ve anahtar gerekmez",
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
    title: "Yankı Engelleme",
    description:
      "Hoparlörden çıkan sesi analiz edip mikrofona geri sızmasını bastırır. Kulaklık kullanırken kapalı tutman çeviri sesinde kesilme ve boğulma olmasını önler.",
  },
  {
    key: "autoGainControl",
    label: "Otomatik Kazanç",
    title: "Otomatik Kazanç",
    description:
      "Mikrofon ses düzeyini anlık olarak yükseltip alçaltır. Simultane çeviride nefes aralarında oda gürültüsünü şişirebileceği için kulaklıkla kapalı kalması daha dengeli kayıt verir.",
  },
  {
    key: "noiseSuppression",
    label: "Gürültü Bastırma",
    title: "Gürültü Bastırma",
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
  echoCancellation,
  autoGainControl,
  noiseSuppression,
  onToggleEchoCancellation,
  onToggleAutoGainControl,
  onToggleNoiseSuppression,
  disabled = false,
}: SpeechControlsProps) {
  const [openPicker, setOpenPicker] = useState<"profile" | "engine" | null>(null);
  const [hoveredTooltipKey, setHoveredTooltipKey] = useState<string | null>(null);
  const [pinnedTooltipKey, setPinnedTooltipKey] = useState<string | null>(null);

  const profilePickerRef = useRef<HTMLDivElement | null>(null);
  const enginePickerRef = useRef<HTMLDivElement | null>(null);
  const tooltipWrapperRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!openPicker) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpenPicker(null);
      }
    };

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      const activeContainer =
        openPicker === "profile" ? profilePickerRef.current : enginePickerRef.current;
      if (!activeContainer || !activeContainer.contains(target)) {
        setOpenPicker(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown);
    };
  }, [openPicker]);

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
  const activeSpeedPreset = SPEED_PRESETS.find((item) => item.id === speed) ?? SPEED_PRESETS[1];
  const activeTonePreset = TONE_PRESETS.find((item) => item.id === tonePresetId) ?? TONE_PRESETS[0];
  const activeEngineOption = ENGINE_OPTIONS.find((item) => item.id === engine) ?? ENGINE_OPTIONS[0];
  const activeFilterCount = [echoCancellation, autoGainControl, noiseSuppression].filter(Boolean).length;
  const activeTooltipKey = pinnedTooltipKey ?? hoveredTooltipKey;

  const currentProfileLabel = isEdgeSelected
    ? "Yalnızca Gemini'de aktif"
    : customTone.trim().length > 0
      ? customTone.trim()
      : activeTonePreset.label;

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
    <section
      className="studio-card divide-y divide-line-subtle overflow-visible"
      aria-label="Konuşma ve mikrofon ayarları"
    >
      <div className="space-y-3 px-3.5 py-3.5 xl:px-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">Çeviri Yönü</span>
            <span className="text-[11px] text-ink-muted">
              {language === "en-tr" ? "İngilizce → Türkçe" : "Türkçe → İngilizce"}
            </span>
          </div>
          <div
            className="grid grid-cols-2 gap-1 rounded-[10px] border border-line-subtle bg-surface-input p-1"
            role="radiogroup"
            aria-label="Çeviri yönü"
          >
            <button
              type="button"
              role="radio"
              aria-checked={language === "en-tr"}
              disabled={disabled}
              onClick={() => onLanguageChange("en-tr")}
              className={`studio-btn flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs font-semibold ${
                language === "en-tr"
                  ? "border-line-strong bg-surface-raised text-ink-primary"
                  : "border-transparent bg-transparent text-ink-secondary hover:text-ink-primary"
              } disabled:opacity-50`}
            >
              {language === "en-tr" && (
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-amber" />
              )}
              <span>EN → TR</span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={language === "tr-en"}
              disabled={disabled}
              onClick={() => onLanguageChange("tr-en")}
              className={`studio-btn flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs font-semibold ${
                language === "tr-en"
                  ? "border-line-strong bg-surface-raised text-ink-primary"
                  : "border-transparent bg-transparent text-ink-secondary hover:text-ink-primary"
              } disabled:opacity-50`}
            >
              {language === "tr-en" && (
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-amber" />
              )}
              <span>TR → EN</span>
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">Konuşma Hızı</span>
            <span className="font-mono text-[11px] tabular-nums text-ink-muted">
              {activeSpeedPreset.label} · {activeSpeedPreset.targetWpm} kelime/dk
            </span>
          </div>
          <div
            className="grid grid-cols-4 gap-1 rounded-[10px] border border-line-subtle bg-surface-input p-1"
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
                  className={`studio-btn flex flex-col items-center justify-center rounded-lg border px-1 py-1.5 text-center ${
                    active
                      ? "border-line-strong bg-surface-raised text-ink-primary"
                      : "border-transparent bg-transparent text-ink-secondary hover:text-ink-primary"
                  } disabled:opacity-50`}
                >
                  <span className="whitespace-nowrap text-[11px] font-medium leading-tight">
                    {SPEED_SHORT_LABELS[preset.id]}
                  </span>
                  <span
                    className={`mt-0.5 font-mono text-[11px] font-semibold leading-tight tabular-nums ${
                      active ? "text-accent-amber" : "text-ink-muted"
                    }`}
                  >
                    {preset.targetWpm}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="space-y-2.5 px-3.5 py-3.5 xl:px-4">
        <div ref={profilePickerRef} className="relative">
          <button
            type="button"
            disabled={disabled}
            aria-expanded={openPicker === "profile"}
            aria-controls="profile-picker-popover"
            onClick={() => {
              setPinnedTooltipKey(null);
              setHoveredTooltipKey(null);
              setOpenPicker((prev) => (prev === "profile" ? null : "profile"));
            }}
            className={`studio-btn flex w-full items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-55 ${
              openPicker === "profile"
                ? "border-line-strong bg-surface-raised"
                : "border-line-default bg-surface-input hover:border-line-strong hover:bg-surface-raised"
            }`}
          >
            <span className="min-w-0">
              <span className="block text-[11px] font-medium text-ink-muted">Konuşmacı Profili</span>
              <span
                className={`mt-0.5 block truncate text-xs font-semibold ${
                  isEdgeSelected ? "text-ink-muted" : "text-ink-primary"
                }`}
              >
                {currentProfileLabel}
              </span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line-subtle bg-surface-card px-2 py-1 text-[11px] font-medium text-ink-secondary">
              <span>Seç</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-150 ${
                  openPicker === "profile" ? "rotate-180 text-accent-amber" : "text-ink-muted"
                }`}
                aria-hidden="true"
              />
            </span>
          </button>

          {openPicker === "profile" && (
            <div
              id="profile-picker-popover"
              role="dialog"
              aria-label="Konuşmacı profili seçimi"
              className="studio-tooltip-panel absolute left-0 right-0 top-full z-40 mt-1.5 rounded-xl border border-line-default bg-surface-card p-2"
            >
              {isEdgeSelected && (
                <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-line-subtle bg-surface-input px-2.5 py-2 text-[11px] text-ink-secondary">
                  <span>Konuşmacı profilleri yalnızca Gemini motorlarında çalışır.</span>
                  <button
                    type="button"
                    onClick={() => onEngineChange("gemini-lite")}
                    className="studio-btn shrink-0 rounded-md border border-accent-amber-border bg-accent-amber-soft px-2 py-0.5 font-semibold text-accent-amber hover:bg-accent-amber-soft-hover"
                  >
                    Gemini&apos;ye Geç
                  </button>
                </div>
              )}

              <div className={`space-y-1 ${isEdgeSelected ? "opacity-55" : ""}`}>
                {TONE_PRESETS.map((preset) => {
                  const active = !isEdgeSelected && customTone.trim() === "" && tonePresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={disabled || isEdgeSelected}
                      onClick={() => {
                        onSelectTonePreset(preset.id);
                        setOpenPicker(null);
                      }}
                      className={`studio-btn flex w-full items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-left disabled:cursor-not-allowed ${
                        active
                          ? "border-line-strong bg-surface-raised text-ink-primary"
                          : "border-transparent bg-transparent text-ink-secondary hover:bg-surface-input hover:text-ink-primary"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-ink-primary">
                          {preset.label}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-snug text-ink-muted">
                          {preset.description}
                        </span>
                      </span>
                      {active && (
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="mt-2 border-t border-line-subtle pt-2">
                <label htmlFor="custom-tone-input" className="mb-1 block text-[11px] font-medium text-ink-muted">
                  Özel Profil
                </label>
                <input
                  id="custom-tone-input"
                  type="text"
                  value={customTone}
                  onChange={(event) => onCustomToneChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      setOpenPicker(null);
                    }
                  }}
                  disabled={disabled || isEdgeSelected}
                  placeholder={
                    isEdgeSelected
                      ? "Gemini motorlarında etkinleşir"
                      : "Örn. sakin büyükelçi, tempolu moderatör"
                  }
                  className="studio-input w-full px-2.5 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-55"
                />
              </div>
            </div>
          )}
        </div>

        <div ref={enginePickerRef} className="relative">
          <button
            type="button"
            disabled={disabled}
            aria-expanded={openPicker === "engine"}
            aria-controls="engine-picker-popover"
            onClick={() => {
              setPinnedTooltipKey(null);
              setHoveredTooltipKey(null);
              setOpenPicker((prev) => (prev === "engine" ? null : "engine"));
            }}
            className={`studio-btn flex w-full items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-55 ${
              openPicker === "engine"
                ? "border-line-strong bg-surface-raised"
                : "border-line-default bg-surface-input hover:border-line-strong hover:bg-surface-raised"
            }`}
          >
            <span className="min-w-0">
              <span className="block text-[11px] font-medium text-ink-muted">Seslendirme Motoru</span>
              <span className="mt-0.5 block truncate text-xs font-semibold text-ink-primary">
                {activeEngineOption.title}
              </span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line-subtle bg-surface-card px-2 py-1 text-[11px] font-medium text-ink-secondary">
              <span>Seç</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-150 ${
                  openPicker === "engine" ? "rotate-180 text-accent-amber" : "text-ink-muted"
                }`}
                aria-hidden="true"
              />
            </span>
          </button>

          {openPicker === "engine" && (
            <div
              id="engine-picker-popover"
              role="dialog"
              aria-label="Seslendirme motoru seçimi"
              className="studio-tooltip-panel absolute left-0 right-0 top-full z-40 mt-1.5 rounded-xl border border-line-default bg-surface-card p-2"
            >
              <div className="space-y-1">
                {ENGINE_OPTIONS.map((option) => {
                  const active = engine === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        onEngineChange(option.id);
                        setOpenPicker(null);
                      }}
                      className={`studio-btn flex w-full items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-left disabled:opacity-50 ${
                        active
                          ? "border-line-strong bg-surface-raised text-ink-primary"
                          : "border-transparent bg-transparent text-ink-secondary hover:bg-surface-input hover:text-ink-primary"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-ink-primary">
                          {option.title}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-ink-muted">
                          {option.subtitle}
                        </span>
                      </span>
                      {active && (
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>

              {showUsageStrip && dailyUsage && (
                <div className="mt-2 space-y-1 border-t border-line-subtle px-1 pt-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-ink-secondary">
                      <Activity className="h-3 w-3 shrink-0 text-accent-amber" aria-hidden="true" />
                      <span>
                        Bugünkü <span translate="no">Gemini</span>:{" "}
                        <strong className="font-semibold text-ink-primary">
                          {dailyUsage.geminiTtsCalls}
                        </strong>{" "}
                        · Önbellek:{" "}
                        <strong className="font-semibold text-studio-emerald">
                          {dailyUsage.cacheHitsSaved}
                        </strong>
                      </span>
                    </span>
                    {dailyUsage.rateLimitedToday && (
                      <span className="inline-flex items-center gap-1 rounded border border-accent-amber-border bg-accent-amber-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent-amber">
                        <AlertTriangle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        Edge yedeği aktif
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {isGeminiMissingKey && (
          <button
            type="button"
            onClick={onOpenApiTutorial}
            className="studio-btn flex w-full items-center justify-between gap-2 rounded-[10px] border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-left text-xs font-medium text-accent-amber hover:bg-accent-amber-soft-hover"
          >
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Gemini anahtarı kayıtlı değil — 1 dk&apos;da ücretsiz kur</span>
            </span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </button>
        )}
      </div>

      <div
        onClick={() => {
          if (!disabled) {
            onHideTextChange(!hideTextDuringPractice);
          }
        }}
        className={`flex items-center justify-between gap-3 px-3.5 py-3 xl:px-4 ${
          disabled ? "opacity-55" : "cursor-pointer hover:bg-surface-raised/40"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span id="hide-text-switch-label" className="text-xs font-medium text-ink-primary">
            Pratikte metni gizle
          </span>
          <kbd className="studio-kbd">T</kbd>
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

      <div className="space-y-3 px-3.5 py-3.5 xl:px-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="mic-device-select"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary"
            >
              <Mic className="h-3.5 w-3.5 text-studio-emerald" aria-hidden="true" />
              <span>Mikrofon Seçimi</span>
            </label>
            <span className="text-[11px] text-ink-muted">Kulaklık önerilir</span>
          </div>

          <div className="flex items-center gap-1.5">
            <select
              id="mic-device-select"
              value={selectedMicId}
              onChange={(event) => onSelectMic(event.target.value)}
              disabled={disabled}
              className="studio-input min-w-0 flex-1 px-2.5 py-2 text-xs text-ink-primary disabled:opacity-50"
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
              title="Mikrofon listesini yenile"
              className="studio-btn inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] border border-line-default bg-surface-raised text-ink-secondary hover:border-line-strong hover:text-ink-primary disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshingDevices ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>

          <button
            type="button"
            aria-pressed={isLoopbackEnabled}
            disabled={disabled || !isMicMonitoring}
            onClick={() => onToggleLoopback(!isLoopbackEnabled)}
            className={`studio-btn flex w-full items-center justify-center gap-1.5 rounded-[10px] border px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
              isLoopbackEnabled
                ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                : "border-line-default bg-surface-input text-ink-primary hover:border-line-strong hover:bg-surface-raised"
            }`}
          >
            <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isLoopbackEnabled ? "Dinleme Açık" : "Kendini Dinle"}</span>
          </button>

          {isLoopbackEnabled && (
            <p
              role="status"
              className="rounded-lg border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1.5 text-[11px] leading-snug text-ink-primary"
            >
              Kulaklıkla test et — hoparlör yankı yapabilir. Pratiğe geçerken otomatik kapanır.
            </p>
          )}

          {micError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-2.5 py-2 text-xs text-ink-primary"
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
                <span>{micError}</span>
              </div>
              <button
                type="button"
                onClick={onRetryMic}
                className="studio-btn inline-flex items-center gap-1 rounded-md border border-line-default bg-surface-card px-2 py-1 text-[11px] font-medium text-ink-primary hover:bg-surface-raised"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Tekrar Dene
              </button>
            </div>
          )}
        </div>

        <VuMeter
          rms={vuRms}
          peak={vuPeak}
          clipping={vuClipping}
          isActive={isMicMonitoring}
          label="Giriş Seviyesi"
          compact
        />

        <div className="space-y-1.5 pt-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">Mikrofon Filtreleri</span>
            <span
              className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                activeFilterCount > 0
                  ? "border-studio-emerald-border bg-studio-emerald-soft text-studio-emerald"
                  : "border-line-subtle bg-surface-input text-ink-muted"
              }`}
            >
              {activeFilterCount === 0 ? "Ham ses" : `${activeFilterCount} aktif`}
            </span>
          </div>

          <div className="divide-y divide-line-subtle rounded-[10px] border border-line-subtle bg-surface-input">
            {MIC_FILTERS.map((filter) => {
              const checked = filterValues[filter.key];
              const tooltipId = `mic-filter-tip-${filter.key}`;
              const labelId = `mic-filter-label-${filter.key}`;
              const isTooltipOpen = activeTooltipKey === filter.key;

              return (
                <div
                  key={filter.key}
                  className="relative flex items-center justify-between gap-2 px-3 py-2"
                >
                  <button
                    id={labelId}
                    type="button"
                    disabled={disabled}
                    onClick={() => filterHandlers[filter.key](!checked)}
                    className="min-w-0 flex-1 truncate text-left text-xs font-medium text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {filter.label}
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`font-mono text-[10px] ${
                        checked ? "text-studio-emerald" : "text-ink-muted"
                      }`}
                    >
                      {checked ? "Aktif" : "Kapalı"}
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
                        onClick={() => {
                          setOpenPicker(null);
                          setPinnedTooltipKey((prev) => {
                            const next = prev === filter.key ? null : filter.key;
                            if (next === null) {
                              setHoveredTooltipKey(null);
                            }
                            return next;
                          });
                        }}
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
                          <div className="studio-tooltip-panel w-60 max-w-[calc(100vw-2rem)] rounded-lg border border-line-default bg-surface-card p-3 text-left">
                            <p className="text-xs font-semibold text-ink-primary">{filter.title}</p>
                            <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                              {filter.description}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>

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
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
