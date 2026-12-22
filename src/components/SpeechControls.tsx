import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Globe,
  Headphones,
  Info,
  Mic,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import type { AppliedMicConstraints } from "../audio/types";
import { useI18n } from "../i18n";
import type { TonePresetId } from "../i18n";
import { SPEED_PRESETS, TONE_PRESETS } from "../types/app";
import type {
  AudioInputDevice,
  DailyUsageStats,
  LanguageDirection,
  SpeedLevel,
  TtsEngine,
  UiMode,
} from "../types/app";
import { SlidingThumb } from "./SlidingIndicator";
import { VuMeter } from "./VuMeter";
import type { VuMeterLevels } from "./VuMeter";

export interface EdgeVoiceOption {
  id: string;
  label: string;
  accent?: string;
}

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
  defaultGeminiModel?: string;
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
  subscribeVuLevels?: (cb: (levels: VuMeterLevels) => void) => () => void;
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
  edgeVoice?: string;
  edgeVoiceOptions?: ReadonlyArray<EdgeVoiceOption>;
  onEdgeVoiceChange?: (voiceId: string) => void;
  onOpenVoiceSettings?: () => void;
  isModalOpen?: boolean;
  disabled?: boolean;
  uiMode?: UiMode;
}

type PickerKey = "profile" | "engine" | "accent" | "mic";
type FilterKey = "echoCancellation" | "autoGainControl" | "noiseSuppression";

const ENGINE_IDS: readonly TtsEngine[] = ["gemini-lite", "gemini-flash", "edge"] as const;
const MIC_FILTER_KEYS: readonly FilterKey[] = [
  "echoCancellation",
  "autoGainControl",
  "noiseSuppression",
] as const;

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
  defaultGeminiModel,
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
  subscribeVuLevels,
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
  edgeVoice,
  edgeVoiceOptions,
  onEdgeVoiceChange,
  onOpenVoiceSettings,
  isModalOpen = false,
  disabled = false,
  uiMode = "detailed",
}: SpeechControlsProps) {
  const { messages, t, format } = useI18n();
  const isSimple = uiMode === "simple";
  const isDetailed = uiMode === "detailed";
  const [openPicker, setOpenPicker] = useState<PickerKey | null>(null);
  const [activeTooltipKey, setActiveTooltipKey] = useState<string | null>(null);

  const directionTrayRef = useRef<HTMLDivElement | null>(null);
  const speedTrayRef = useRef<HTMLDivElement | null>(null);
  const directionRefs = useRef<Record<LanguageDirection, HTMLButtonElement | null>>({
    "en-tr": null,
    "tr-en": null,
  });
  const speedRefs = useRef<Partial<Record<SpeedLevel, HTMLButtonElement | null>>>({});

  const pickerContainerRefs = useRef<Record<PickerKey, HTMLDivElement | null>>({
    profile: null,
    engine: null,
    accent: null,
    mic: null,
  });
  const pickerTriggerRefs = useRef<Record<PickerKey, HTMLButtonElement | null>>({
    profile: null,
    engine: null,
    accent: null,
    mic: null,
  });
  const pickerPopoverRefs = useRef<Record<PickerKey, HTMLDivElement | null>>({
    profile: null,
    engine: null,
    accent: null,
    mic: null,
  });

  const closePickerAndReturnFocus = (key: PickerKey) => {
    setOpenPicker(null);
    window.requestAnimationFrame(() => {
      pickerTriggerRefs.current[key]?.focus();
    });
  };

  const handlePickerContainerBlur = (
    event: React.FocusEvent<HTMLDivElement>,
    key: PickerKey,
  ) => {
    if (openPicker !== key) {
      return;
    }
    const nextFocused = event.relatedTarget as Node | null;
    if (nextFocused && !event.currentTarget.contains(nextFocused)) {
      setOpenPicker(null);
    }
  };

  useEffect(() => {
    if (disabled || isModalOpen) {
      setOpenPicker(null);
      setActiveTooltipKey(null);
    }
  }, [disabled, isModalOpen]);

  useEffect(() => {
    if (isSimple && (openPicker === "profile" || openPicker === "engine" || openPicker === "accent")) {
      setOpenPicker(null);
    }
    if (!isDetailed && activeTooltipKey) {
      setActiveTooltipKey(null);
    }
  }, [activeTooltipKey, isDetailed, isSimple, openPicker]);

  useEffect(() => {
    if (!openPicker || isModalOpen) {
      return;
    }

    const activeKey = openPicker;
    const rafId = window.requestAnimationFrame(() => {
      const popover = pickerPopoverRefs.current[activeKey];
      if (!popover) {
        return;
      }
      const selectedOption = popover.querySelector<HTMLElement>(
        '[data-picker-option="true"][aria-selected="true"]:not([disabled])',
      );
      const firstFocusable = popover.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled])',
      );
      (selectedOption ?? firstFocusable)?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePickerAndReturnFocus(activeKey);
      }
    };

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      const activeContainer = pickerContainerRefs.current[activeKey];
      if (!activeContainer || !activeContainer.contains(target)) {
        setOpenPicker(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown);
    };
  }, [isModalOpen, openPicker]);

  useEffect(() => {
    if (!activeTooltipKey || isModalOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Escape") {
        setActiveTooltipKey(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeTooltipKey, isModalOpen]);

  const handlePopoverListKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
    pickerKey: PickerKey,
  ) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    const target = event.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") {
      return;
    }

    const popover = pickerPopoverRefs.current[pickerKey];
    if (!popover) {
      return;
    }
    const options = Array.from(
      popover.querySelectorAll<HTMLButtonElement>('[data-picker-option="true"]:not([disabled])'),
    );
    if (options.length === 0) {
      return;
    }

    const currentIndex = options.indexOf(target as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length;
      options[nextIndex]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const nextIndex = currentIndex <= 0 ? options.length - 1 : currentIndex - 1;
      options[nextIndex]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      options[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      options[options.length - 1]?.focus();
    }
  };

  const languageOptions: ReadonlyArray<{ id: LanguageDirection; label: string }> = [
    { id: "en-tr", label: messages.common.directions.enTr },
    { id: "tr-en", label: messages.common.directions.trEn },
  ];

  const handleDirectionKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    if (disabled) {
      return;
    }
    let nextIndex = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % languageOptions.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + languageOptions.length) % languageOptions.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = languageOptions.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      const nextOption = languageOptions[nextIndex];
      onLanguageChange(nextOption.id);
      directionRefs.current[nextOption.id]?.focus();
    }
  };

  const handleSpeedKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    if (disabled) {
      return;
    }
    let nextIndex = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % SPEED_PRESETS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + SPEED_PRESETS.length) % SPEED_PRESETS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = SPEED_PRESETS.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      const nextPreset = SPEED_PRESETS[nextIndex];
      onSpeedChange(nextPreset.id);
      speedRefs.current[nextPreset.id]?.focus();
    }
  };

  const isEdgeSelected = engine === "edge";
  const isGeminiMissingKey = !isEdgeSelected && !hasGeminiApiKey;
  const showUsageStrip = Boolean(dailyUsage) && (hasGeminiApiKey || !isEdgeSelected);
  const activeSpeedPreset = SPEED_PRESETS.find((item) => item.id === speed) ?? SPEED_PRESETS[1];
  const activeTonePreset = TONE_PRESETS.find((item) => item.id === tonePresetId) ?? TONE_PRESETS[0];

  const getTonePresetCopy = (presetId: string) => {
    if (Object.prototype.hasOwnProperty.call(messages.tones, presetId)) {
      return messages.tones[presetId as TonePresetId];
    }
    const fallback = TONE_PRESETS.find((item) => item.id === presetId) ?? TONE_PRESETS[0];
    return { label: fallback.label, description: fallback.description };
  };

  const getEdgeVoiceLabel = (option: EdgeVoiceOption): string => {
    if (Object.prototype.hasOwnProperty.call(messages.settings.edgeVoices, option.id)) {
      return messages.settings.edgeVoices[
        option.id as keyof typeof messages.settings.edgeVoices
      ];
    }
    return option.label;
  };

  const getEdgeVoiceAccent = (option: EdgeVoiceOption): string | undefined => {
    if (!option.accent) {
      return undefined;
    }
    if (option.id.endsWith("MultilingualNeural")) {
      return messages.settings.edgeEnGroups.multilingualSlow;
    }
    if (
      option.id === "en-US-AriaNeural" ||
      option.id === "en-US-GuyNeural" ||
      option.id === "en-US-JennyNeural" ||
      option.id === "en-GB-RyanNeural" ||
      option.id === "en-GB-SoniaNeural"
    ) {
      return messages.settings.edgeEnGroups.recommendedFast;
    }
    if (option.id.startsWith("en-GB-")) {
      return messages.settings.edgeEnGroups.uk;
    }
    if (option.id.startsWith("en-IN-")) {
      return messages.settings.edgeEnGroups.india;
    }
    if (option.id.startsWith("en-AU-")) {
      return messages.settings.edgeEnGroups.australia;
    }
    if (option.id.startsWith("en-IE-") || option.id.startsWith("en-CA-")) {
      return messages.settings.edgeEnGroups.irelandCanada;
    }
    if (option.id.startsWith("tr-TR-")) {
      return messages.settings.edgeTrGroup;
    }
    return option.accent;
  };

  const engineOptions = ENGINE_IDS.map((id) => {
    const base = messages.controls.engineOptions[id];
    if (id === "gemini-lite" && defaultGeminiModel === "gemini-2.5-flash-preview-tts") {
      return { id, title: messages.common.engines.geminiLegacy, subtitle: base.subtitle };
    }
    return { id, title: base.title, subtitle: base.subtitle };
  });
  const activeEngineOption = engineOptions.find((item) => item.id === engine) ?? engineOptions[0];
  const activeFilterCount = [echoCancellation, autoGainControl, noiseSuppression].filter(Boolean).length;

  const currentProfileLabel = isEdgeSelected
    ? messages.controls.profileGeminiOnly
    : customTone.trim().length > 0
      ? customTone.trim()
      : getTonePresetCopy(activeTonePreset.id).label;

  const showAccentPicker =
    isEdgeSelected && Boolean(edgeVoiceOptions && edgeVoiceOptions.length > 0 && onEdgeVoiceChange);
  const activeAccentOption = edgeVoiceOptions?.find((item) => item.id === edgeVoice) ?? edgeVoiceOptions?.[0];

  const micOptions: AudioInputDevice[] =
    devices.length > 0
      ? devices
      : [{ deviceId: "", label: messages.controls.defaultSystemMic }];

  const activeMicDevice =
    micOptions.find((device) => device.deviceId === selectedMicId) ?? micOptions[0];
  const activeMicLabel = activeMicDevice?.label || messages.controls.defaultSystemMic;

  const filterValues: Record<FilterKey, boolean> = {
    echoCancellation,
    autoGainControl,
    noiseSuppression,
  };

  const filterHandlers: Record<FilterKey, (enabled: boolean) => void> = {
    echoCancellation: onToggleEchoCancellation,
    autoGainControl: onToggleAutoGainControl,
    noiseSuppression: onToggleNoiseSuppression,
  };

  const micFilters = MIC_FILTER_KEYS.map((key) => ({
    key,
    ...messages.controls.micFilters[key],
  }));

  return (
    <section
      className="studio-card divide-y divide-line-subtle overflow-visible"
      aria-label={messages.controls.sectionAria}
    >
      <div className="space-y-3 px-3.5 py-3.5 xl:px-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">
              {messages.controls.directionLabel}
            </span>
            <span className="text-[11px] text-ink-muted">
              {language === "en-tr"
                ? messages.common.directions.enTrFull
                : messages.common.directions.trEnFull}
            </span>
          </div>
          <div
            ref={directionTrayRef}
            className="relative grid grid-cols-2 gap-1 rounded-[var(--radius-control)] bg-surface-input p-1"
            role="radiogroup"
            aria-label={messages.controls.directionAria}
          >
            <SlidingThumb containerRef={directionTrayRef} activeKey={language} />
            {languageOptions.map((option, index) => {
              const active = language === option.id;
              return (
                <button
                  key={option.id}
                  ref={(node) => {
                    directionRefs.current[option.id] = node;
                  }}
                  type="button"
                  data-segment-key={option.id}
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  disabled={disabled}
                  onClick={() => onLanguageChange(option.id)}
                  onKeyDown={(event) => handleDirectionKeyDown(event, index)}
                  className={`studio-btn relative z-10 flex items-center justify-center gap-1.5 rounded-[var(--radius-chip)] px-2.5 py-1.5 font-mono text-xs font-semibold ${
                    active
                      ? "text-ink-primary"
                      : "text-ink-secondary hover:text-ink-primary"
                  } disabled:opacity-50`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-[var(--radius-pill)] bg-accent-amber"
                    />
                  )}
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">
              {messages.controls.speedLabel}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-ink-muted">
              {isSimple
                ? messages.speeds[activeSpeedPreset.id].label
                : `${messages.speeds[activeSpeedPreset.id].label} · ${format.wpm(activeSpeedPreset.targetWpm)}`}
            </span>
          </div>
          <div
            ref={speedTrayRef}
            className="relative grid grid-cols-2 gap-1 rounded-[var(--radius-control)] bg-surface-input p-1 xl:grid-cols-4"
            role="radiogroup"
            aria-label={messages.controls.speedAria}
          >
            <SlidingThumb containerRef={speedTrayRef} activeKey={speed} />
            {SPEED_PRESETS.map((preset, index) => {
              const active = speed === preset.id;
              const speedCopy = messages.speeds[preset.id];
              return (
                <button
                  key={preset.id}
                  ref={(node) => {
                    speedRefs.current[preset.id] = node;
                  }}
                  type="button"
                  data-segment-key={preset.id}
                  role="radio"
                  aria-checked={active}
                  aria-label={t(messages.controls.speedOptionAria, {
                    label: speedCopy.label,
                    wpm: preset.targetWpm,
                  })}
                  title={`${speedCopy.label} · ${format.wpm(preset.targetWpm)}`}
                  tabIndex={active ? 0 : -1}
                  disabled={disabled}
                  onClick={() => onSpeedChange(preset.id)}
                  onKeyDown={(event) => handleSpeedKeyDown(event, index)}
                  className={`studio-btn relative z-10 flex min-w-0 flex-col items-center justify-center rounded-[var(--radius-chip)] px-1.5 py-1.5 text-center ${
                    active
                      ? "text-ink-primary"
                      : "text-ink-secondary hover:text-ink-primary"
                  } disabled:opacity-50`}
                >
                  <span className="w-full truncate text-[11px] font-medium leading-tight">
                    {speedCopy.shortLabel}
                  </span>
                  {!isSimple && (
                    <span
                      className={`mt-0.5 font-mono text-[11px] font-semibold leading-tight tabular-nums ${
                        active ? "text-accent-amber" : "text-ink-muted"
                      }`}
                    >
                      {preset.targetWpm}
                      <span className="ml-0.5 text-[9px] font-normal text-ink-muted xl:hidden">
                        {messages.controls.speedWpmUnit}
                      </span>
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {(!isSimple || isGeminiMissingKey) && (
        <div className="space-y-2.5 px-3.5 py-3.5 xl:px-4">
          {!isSimple && (
            <div
              ref={(node) => {
                pickerContainerRefs.current.profile = node;
              }}
              onBlur={(event) => handlePickerContainerBlur(event, "profile")}
              className="relative"
            >
          <button
            ref={(node) => {
              pickerTriggerRefs.current.profile = node;
            }}
            type="button"
            disabled={disabled}
            aria-expanded={openPicker === "profile"}
            aria-haspopup="listbox"
            aria-controls="profile-picker-popover"
            onClick={() => {
              setActiveTooltipKey(null);
              setOpenPicker((prev) => (prev === "profile" ? null : "profile"));
            }}
            className={`studio-btn flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-55 ${
              openPicker === "profile"
                ? "border-line-strong bg-surface-raised"
                : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised"
            }`}
          >
            <span className="min-w-0">
              <span className="block text-[11px] font-medium text-ink-muted">
                {messages.controls.profileLabel}
              </span>
              <span
                className={`mt-0.5 block truncate text-xs font-semibold ${
                  isEdgeSelected ? "text-ink-muted" : "text-ink-primary"
                }`}
              >
                {currentProfileLabel}
              </span>
            </span>
            <ChevronDown
              className={`studio-chevron h-3.5 w-3.5 shrink-0 ${
                openPicker === "profile" ? "rotate-180 text-accent-amber" : "text-ink-muted"
              }`}
              aria-hidden="true"
            />
          </button>

          {openPicker === "profile" && (
            <div
              ref={(node) => {
                pickerPopoverRefs.current.profile = node;
              }}
              onKeyDown={(event) => handlePopoverListKeyDown(event, "profile")}
              className="studio-tooltip-panel studio-popover-enter origin-top absolute left-0 right-0 top-full z-40 mt-1.5 rounded-[var(--radius-panel)] border border-line-default bg-surface-card p-2"
            >
              {isEdgeSelected && (
                <div className="mb-2 flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-2.5 py-2 text-[11px] text-ink-secondary">
                  <span>{messages.controls.profileGeminiOnlyNotice}</span>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      onEngineChange(
                        defaultGeminiModel === "gemini-3.8-flash-tts"
                          ? "gemini-flash"
                          : "gemini-lite",
                      );
                      window.requestAnimationFrame(() => {
                        const popover = pickerPopoverRefs.current.profile;
                        if (!popover) {
                          return;
                        }
                        const target =
                          popover.querySelector<HTMLElement>(
                            '[role="option"][aria-selected="true"]:not([disabled])',
                          ) ??
                          popover.querySelector<HTMLElement>(
                            '[role="option"]:not([disabled])',
                          );
                        target?.focus();
                      });
                    }}
                    className="studio-btn shrink-0 rounded-[var(--radius-chip)] border border-accent-amber-border bg-accent-amber-soft px-2 py-0.5 font-semibold text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {messages.controls.switchToGemini}
                  </button>
                </div>
              )}

              <div
                id="profile-picker-popover"
                className={`space-y-1 ${isEdgeSelected ? "opacity-55" : ""}`}
                role="listbox"
                aria-label={messages.controls.profilesListAria}
              >
                {TONE_PRESETS.map((preset) => {
                  const active = !isEdgeSelected && customTone.trim() === "" && tonePresetId === preset.id;
                  const presetCopy = getTonePresetCopy(preset.id);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-picker-option="true"
                      disabled={disabled || isEdgeSelected}
                      onClick={() => {
                        onSelectTonePreset(preset.id);
                        closePickerAndReturnFocus("profile");
                      }}
                      className={`studio-btn flex w-full items-start justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-2 text-left disabled:cursor-not-allowed ${
                        active
                          ? "border-line-subtle bg-surface-raised text-ink-primary"
                          : "border-transparent bg-transparent text-ink-secondary hover:bg-surface-input hover:text-ink-primary"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-ink-primary">
                          {presetCopy.label}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-snug text-ink-muted">
                          {presetCopy.description}
                        </span>
                      </span>
                      {active && (
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>

              {isDetailed && (
                <div className="mt-2 border-t border-line-subtle pt-2">
                  <label htmlFor="custom-tone-input" className="mb-1 block text-[11px] font-medium text-ink-muted">
                    {messages.controls.customProfileLabel}
                  </label>
                  <input
                    id="custom-tone-input"
                    type="text"
                    value={customTone}
                    onChange={(event) => onCustomToneChange(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) {
                        return;
                      }
                      if (event.key === "Enter") {
                        event.preventDefault();
                        closePickerAndReturnFocus("profile");
                      }
                    }}
                    disabled={disabled || isEdgeSelected}
                    placeholder={
                      isEdgeSelected
                        ? messages.controls.customProfilePlaceholderEdge
                        : messages.controls.customProfilePlaceholder
                    }
                    className="studio-input w-full px-2.5 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-55"
                  />
                </div>
              )}
            </div>
          )}
            </div>
          )}

          {!isSimple && (
            <div
              ref={(node) => {
                pickerContainerRefs.current.engine = node;
              }}
              onBlur={(event) => handlePickerContainerBlur(event, "engine")}
              className="relative"
            >
          <button
            ref={(node) => {
              pickerTriggerRefs.current.engine = node;
            }}
            type="button"
            disabled={disabled}
            aria-expanded={openPicker === "engine"}
            aria-haspopup="listbox"
            aria-controls="engine-picker-popover"
            onClick={() => {
              setActiveTooltipKey(null);
              setOpenPicker((prev) => (prev === "engine" ? null : "engine"));
            }}
            className={`studio-btn flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-55 ${
              openPicker === "engine"
                ? "border-line-strong bg-surface-raised"
                : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised"
            }`}
          >
            <span className="min-w-0">
              <span className="block text-[11px] font-medium text-ink-muted">
                {messages.controls.engineLabel}
              </span>
              <span className="mt-0.5 block truncate text-xs font-semibold text-ink-primary">
                {activeEngineOption.title}
              </span>
            </span>
            <ChevronDown
              className={`studio-chevron h-3.5 w-3.5 shrink-0 ${
                openPicker === "engine" ? "rotate-180 text-accent-amber" : "text-ink-muted"
              }`}
              aria-hidden="true"
            />
          </button>

          {openPicker === "engine" && (
            <div
              ref={(node) => {
                pickerPopoverRefs.current.engine = node;
              }}
              onKeyDown={(event) => handlePopoverListKeyDown(event, "engine")}
              className="studio-tooltip-panel studio-popover-enter origin-top absolute left-0 right-0 top-full z-40 mt-1.5 rounded-[var(--radius-panel)] border border-line-default bg-surface-card p-2"
            >
              <div
                id="engine-picker-popover"
                className="space-y-1"
                role="listbox"
                aria-label={messages.controls.enginesListAria}
              >
                {engineOptions.map((option) => {
                  const active = engine === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-picker-option="true"
                      disabled={disabled}
                      onClick={() => {
                        onEngineChange(option.id);
                        closePickerAndReturnFocus("engine");
                      }}
                      className={`studio-btn flex w-full items-start justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-2 text-left disabled:opacity-50 ${
                        active
                          ? "border-line-subtle bg-surface-raised text-ink-primary"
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

              {isDetailed && showUsageStrip && dailyUsage && (
                <div className="mt-2 space-y-1 border-t border-line-subtle px-1 pt-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-ink-secondary">
                      <Activity className="h-3 w-3 shrink-0 text-accent-amber" aria-hidden="true" />
                      <span>
                        {messages.controls.todayGemini} <span translate="no">Gemini</span>:{" "}
                        <strong className="font-semibold text-ink-primary">
                          {dailyUsage.geminiTtsCalls}
                        </strong>{" "}
                        · {messages.controls.cacheSaved}{" "}
                        <strong className="font-semibold text-studio-emerald">
                          {dailyUsage.cacheHitsSaved}
                        </strong>
                      </span>
                    </span>
                    {dailyUsage.rateLimitedToday && (
                      <span className="inline-flex items-center gap-1 rounded-[var(--radius-chip)] border border-accent-amber-border bg-accent-amber-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent-amber">
                        <AlertTriangle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        {messages.controls.edgeFallbackActive}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {isDetailed && onOpenVoiceSettings && (
                <div className="mt-2 border-t border-line-subtle pt-2">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setOpenPicker(null);
                      onOpenVoiceSettings();
                    }}
                    className="studio-btn flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2.5 py-1.5 text-[11px] font-medium text-ink-secondary hover:bg-surface-input hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="h-3 w-3 text-accent-amber" aria-hidden="true" />
                      <span>{messages.controls.previewVoicesInSettings}</span>
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          )}
            </div>
          )}

          {!isSimple && showAccentPicker && edgeVoiceOptions && onEdgeVoiceChange && (
          <div
            ref={(node) => {
              pickerContainerRefs.current.accent = node;
            }}
            onBlur={(event) => handlePickerContainerBlur(event, "accent")}
            className="relative"
          >
            <button
              ref={(node) => {
                pickerTriggerRefs.current.accent = node;
              }}
              type="button"
              disabled={disabled}
              aria-expanded={openPicker === "accent"}
              aria-haspopup="listbox"
              aria-controls="accent-picker-popover"
              onClick={() => {
                setActiveTooltipKey(null);
                setOpenPicker((prev) => (prev === "accent" ? null : "accent"));
              }}
              className={`studio-btn flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-55 ${
                openPicker === "accent"
                  ? "border-line-strong bg-surface-raised"
                  : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised"
              }`}
            >
              <span className="min-w-0">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted">
                  <Globe className="h-3 w-3 text-accent-amber" aria-hidden="true" />
                  <span>{messages.controls.accentLabel}</span>
                </span>
                <span className="mt-0.5 block truncate text-xs font-semibold text-ink-primary">
                  {activeAccentOption
                    ? getEdgeVoiceLabel(activeAccentOption)
                    : messages.controls.defaultEdgeVoice}
                </span>
              </span>
              <ChevronDown
                className={`studio-chevron h-3.5 w-3.5 shrink-0 ${
                  openPicker === "accent" ? "rotate-180 text-accent-amber" : "text-ink-muted"
                }`}
                aria-hidden="true"
              />
            </button>

            {openPicker === "accent" && (
              <div
                ref={(node) => {
                  pickerPopoverRefs.current.accent = node;
                }}
                onKeyDown={(event) => handlePopoverListKeyDown(event, "accent")}
                className="studio-tooltip-panel studio-popover-enter studio-scrollbar origin-top overscroll-contain absolute left-0 right-0 top-full z-40 mt-1.5 max-h-60 overflow-y-auto rounded-[var(--radius-panel)] border border-line-default bg-surface-card p-2"
              >
                <div
                  id="accent-picker-popover"
                  className="space-y-1"
                  role="listbox"
                  aria-label={messages.controls.edgeVoicesListAria}
                >
                  {edgeVoiceOptions.map((option) => {
                    const active = option.id === activeAccentOption?.id;
                    const localizedAccent = getEdgeVoiceAccent(option);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        data-picker-option="true"
                        disabled={disabled}
                        onClick={() => {
                          onEdgeVoiceChange(option.id);
                          closePickerAndReturnFocus("accent");
                        }}
                        className={`studio-btn flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-2 text-left disabled:opacity-50 ${
                          active
                            ? "border-line-subtle bg-surface-raised text-ink-primary"
                            : "border-transparent bg-transparent text-ink-secondary hover:bg-surface-input hover:text-ink-primary"
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-ink-primary">
                            {getEdgeVoiceLabel(option)}
                          </span>
                          {localizedAccent && (
                            <span className="mt-0.5 block text-[11px] text-ink-muted">
                              {localizedAccent}
                            </span>
                          )}
                        </span>
                        {active && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {isGeminiMissingKey && (
          <button
            type="button"
            disabled={disabled}
            onClick={onOpenApiTutorial}
            className="studio-btn flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-accent-amber-border bg-accent-amber-soft px-3 py-2 text-left text-xs font-medium text-accent-amber hover:bg-accent-amber-soft-hover disabled:cursor-not-allowed disabled:opacity-55"
          >
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{messages.controls.missingGeminiKeyCta}</span>
            </span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </button>
        )}
        </div>
      )}

      <button
        type="button"
        role="switch"
        aria-checked={hideTextDuringPractice}
        disabled={disabled}
        onClick={() => onHideTextChange(!hideTextDuringPractice)}
        className="studio-btn flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left hover:bg-surface-raised/40 disabled:cursor-not-allowed disabled:opacity-55 xl:px-4"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs font-medium text-ink-primary">
            {messages.controls.hideTextDuringPractice}
          </span>
          {!isSimple && <kbd className="studio-kbd shrink-0">T</kbd>}
        </span>
        <span
          aria-hidden="true"
          className={`studio-switch-track relative inline-flex h-5 w-9 shrink-0 items-center rounded-[var(--radius-pill)] border ${
            hideTextDuringPractice
              ? "border-accent-amber bg-accent-amber"
              : "border-line-strong bg-surface-raised"
          }`}
        >
          <span
            className={`studio-switch-thumb inline-block h-3.5 w-3.5 rounded-[var(--radius-pill)] ${
              hideTextDuringPractice
                ? "translate-x-4 bg-ink-on-accent"
                : "translate-x-0.5 bg-ink-secondary"
            }`}
          />
        </span>
      </button>

      <div className="space-y-3 px-3.5 py-3.5 xl:px-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
              <Mic className="h-3.5 w-3.5 text-studio-emerald" aria-hidden="true" />
              <span>{messages.controls.micSectionLabel}</span>
            </span>
            <span className="text-[11px] text-ink-muted">
              {messages.controls.headphonesRecommended}
            </span>
          </div>

          <div className="flex items-stretch gap-1.5">
            <div
              ref={(node) => {
                pickerContainerRefs.current.mic = node;
              }}
              onBlur={(event) => handlePickerContainerBlur(event, "mic")}
              className="relative min-w-0 flex-1"
            >
              <button
                ref={(node) => {
                  pickerTriggerRefs.current.mic = node;
                }}
                type="button"
                disabled={disabled}
                aria-expanded={openPicker === "mic"}
                aria-haspopup="listbox"
                aria-controls="mic-picker-popover"
                aria-label={t(messages.controls.micPickerAria, { label: activeMicLabel })}
                onClick={() => {
                  setActiveTooltipKey(null);
                  setOpenPicker((prev) => (prev === "mic" ? null : "mic"));
                }}
                className={`studio-btn flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-2 text-left disabled:cursor-not-allowed disabled:opacity-55 ${
                  openPicker === "mic"
                    ? "border-line-strong bg-surface-raised"
                    : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised"
                }`}
              >
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink-primary">
                  {activeMicLabel}
                </span>
                <ChevronDown
                  className={`studio-chevron h-3.5 w-3.5 shrink-0 ${
                    openPicker === "mic" ? "rotate-180 text-accent-amber" : "text-ink-muted"
                  }`}
                  aria-hidden="true"
                />
              </button>

              {openPicker === "mic" && (
                <div
                  ref={(node) => {
                    pickerPopoverRefs.current.mic = node;
                  }}
                  onKeyDown={(event) => handlePopoverListKeyDown(event, "mic")}
                  className="studio-tooltip-panel studio-popover-enter studio-scrollbar origin-top overscroll-contain absolute left-0 right-0 top-full z-40 mt-1.5 max-h-56 overflow-y-auto rounded-[var(--radius-panel)] border border-line-default bg-surface-card p-2"
                >
                  <div
                    id="mic-picker-popover"
                    className="space-y-1"
                    role="listbox"
                    aria-label={messages.controls.availableMicsAria}
                  >
                    {micOptions.map((device) => {
                      const active = device.deviceId === activeMicDevice?.deviceId;
                      const label = device.label || messages.controls.defaultSystemMic;
                      return (
                        <button
                          key={device.deviceId || "default-mic"}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-picker-option="true"
                          disabled={disabled}
                          onClick={() => {
                            onSelectMic(device.deviceId);
                            closePickerAndReturnFocus("mic");
                          }}
                          className={`studio-btn flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-2 text-left disabled:opacity-50 ${
                            active
                              ? "border-line-subtle bg-surface-raised text-ink-primary"
                              : "border-transparent bg-transparent text-ink-secondary hover:bg-surface-input hover:text-ink-primary"
                          }`}
                        >
                          <span className="min-w-0 flex-1 truncate text-xs font-medium">
                            {label}
                          </span>
                          {active && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onRefreshDevices}
              disabled={disabled || isRefreshingDevices}
              aria-label={messages.controls.refreshMicsAria}
              title={messages.controls.refreshMicsAria}
              className="studio-btn inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-default bg-surface-raised text-ink-secondary hover:border-line-strong hover:text-ink-primary disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshingDevices ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>

          {!isSimple && (
            <button
              type="button"
              aria-pressed={isLoopbackEnabled}
              disabled={disabled || !isMicMonitoring}
              onClick={() => onToggleLoopback(!isLoopbackEnabled)}
              className={`studio-btn flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
                isLoopbackEnabled
                  ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber hover:bg-accent-amber-soft-hover"
                  : "border-line-default bg-surface-input text-ink-primary hover:border-line-strong hover:bg-surface-raised"
              }`}
            >
              <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {isLoopbackEnabled
                  ? messages.controls.monitorActive
                  : messages.controls.listenToSelf}
              </span>
            </button>
          )}

          {!isSimple && isLoopbackEnabled && (
            <p
              role="status"
              className="rounded-[var(--radius-control)] border border-accent-amber-border bg-accent-amber-soft px-2.5 py-1.5 text-[11px] leading-snug text-ink-primary"
            >
              {messages.controls.monitorWarning}
            </p>
          )}

          {micError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-studio-crimson-border bg-studio-crimson-soft px-2.5 py-2 text-xs text-ink-primary"
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-crimson" aria-hidden="true" />
                <span>{format.backendMessage(micError)}</span>
              </div>
              <button
                type="button"
                onClick={onRetryMic}
                className="studio-btn inline-flex items-center gap-1 rounded-[var(--radius-chip)] border border-line-default bg-surface-card px-2 py-1 text-[11px] font-medium text-ink-primary hover:bg-surface-raised"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                {messages.common.retry}
              </button>
            </div>
          )}
        </div>

        <VuMeter
          rms={vuRms}
          peak={vuPeak}
          clipping={vuClipping}
          subscribeLevels={subscribeVuLevels}
          isActive={isMicMonitoring}
          label={messages.vuMeter.defaultLabel}
          compact
        />

        {isDetailed && (
          <div className="space-y-1.5 pt-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">
              {messages.controls.micFiltersLabel}
            </span>
            <span
              className={`rounded-[var(--radius-chip)] px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                activeFilterCount > 0
                  ? "border border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                  : "bg-surface-input text-ink-muted"
              }`}
            >
              {activeFilterCount === 0
                ? messages.controls.rawAudio
                : t(messages.controls.activeFiltersCount, { count: activeFilterCount })}
            </span>
          </div>

          <div className="divide-y divide-line-subtle rounded-[var(--radius-control)] bg-surface-input">
            {micFilters.map((filter) => {
              const checked = filterValues[filter.key];
              const tooltipId = `mic-filter-tip-${filter.key}`;
              const isTooltipOpen = activeTooltipKey === filter.key;
              const appliedVal = isMicMonitoring ? appliedConstraints?.[filter.key] : undefined;
              const isConstraintIgnored = typeof appliedVal === "boolean" && appliedVal !== checked;

              return (
                <div
                  key={filter.key}
                  className="relative"
                  onMouseEnter={() => setActiveTooltipKey(filter.key)}
                  onMouseLeave={() =>
                    setActiveTooltipKey((prev) => (prev === filter.key ? null : prev))
                  }
                >
                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    aria-describedby={isTooltipOpen ? tooltipId : undefined}
                    disabled={disabled}
                    onFocus={() => setActiveTooltipKey(filter.key)}
                    onBlur={() =>
                      setActiveTooltipKey((prev) => (prev === filter.key ? null : prev))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && isTooltipOpen) {
                        event.stopPropagation();
                        setActiveTooltipKey(null);
                      }
                    }}
                    onClick={() => filterHandlers[filter.key](!checked)}
                    className="studio-btn flex w-full flex-col px-3 py-2 text-left hover:bg-surface-raised/50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-ink-primary">
                          {filter.label}
                        </span>
                        <Info className="h-3 w-3 shrink-0 text-ink-muted" aria-hidden="true" />
                      </span>

                      <span className="flex shrink-0 items-center gap-2">
                        <span
                          className={`font-mono text-[10px] font-medium ${
                            checked ? "text-accent-amber" : "text-ink-muted"
                          }`}
                        >
                          {checked ? messages.common.active : messages.common.off}
                        </span>
                        <span
                          aria-hidden="true"
                          className={`studio-switch-track relative inline-flex h-4 w-7 shrink-0 items-center rounded-[var(--radius-pill)] border ${
                            checked
                              ? "border-accent-amber bg-accent-amber"
                              : "border-line-strong bg-surface-raised"
                          }`}
                        >
                          <span
                            className={`studio-switch-thumb inline-block h-2.5 w-2.5 rounded-[var(--radius-pill)] ${
                              checked
                                ? "translate-x-3.5 bg-ink-on-accent"
                                : "translate-x-0.5 bg-ink-secondary"
                            }`}
                          />
                        </span>
                      </span>
                    </span>

                    {isConstraintIgnored && (
                      <span className="mt-1 flex items-center gap-1 text-[10px] font-medium leading-snug text-accent-amber">
                        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>
                          {checked
                            ? messages.controls.filterIgnoredOff
                            : messages.controls.filterIgnoredOn}
                        </span>
                      </span>
                    )}
                  </button>

                  {isTooltipOpen && (
                    <div
                      id={tooltipId}
                      role="tooltip"
                      className="absolute bottom-full right-0 z-40 pb-2"
                    >
                      <div className="studio-tooltip-panel studio-tooltip-up-enter origin-bottom-right w-60 max-w-[calc(100vw-2rem)] rounded-[var(--radius-control)] border border-line-default bg-surface-card p-3 text-left">
                        <p className="text-xs font-semibold text-ink-primary">{filter.title}</p>
                        <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                          {filter.description}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        )}
      </div>
    </section>
  );
}
