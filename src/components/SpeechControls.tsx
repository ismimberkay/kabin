import {
  AlertTriangle,
  Headphones,
  Info,
  Mic,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { SPEED_PRESETS, TONE_PRESETS } from "../types/app";
import type {
  AudioInputDevice,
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
  onOpenSettings: () => void;
  hideTextDuringPractice: boolean;
  onHideTextChange: (hide: boolean) => void;
  devices: AudioInputDevice[];
  selectedMicId: string;
  onSelectMic: (deviceId: string) => void;
  onRefreshDevices: () => void;
  isRefreshingDevices: boolean;
  micError: string | null;
  vuRms: number;
  vuPeak: number;
  vuClipping: boolean;
  isMicMonitoring: boolean;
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
    title: "Gemini 3.8 Flash-Lite",
    subtitle: "Varsayılan · Hızlı ve ton duyarlı",
  },
  {
    id: "gemini-flash",
    title: "Gemini 3.8 Flash",
    subtitle: "Yüksek doğallık ve ton ifadesi",
  },
  {
    id: "edge",
    title: "Edge TTS (Anahtarsız)",
    subtitle: "Ücretsiz nöral ses · Sabit ton",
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
  onOpenSettings,
  hideTextDuringPractice,
  onHideTextChange,
  devices,
  selectedMicId,
  onSelectMic,
  onRefreshDevices,
  isRefreshingDevices,
  micError,
  vuRms,
  vuPeak,
  vuClipping,
  isMicMonitoring,
  echoCancellation,
  autoGainControl,
  noiseSuppression,
  onToggleEchoCancellation,
  onToggleAutoGainControl,
  onToggleNoiseSuppression,
  disabled = false,
}: SpeechControlsProps) {
  const isEdgeSelected = engine === "edge";
  const isGeminiMissingKey = !isEdgeSelected && !hasGeminiApiKey;

  return (
    <div className="space-y-4">
      <section className="studio-card space-y-5 p-5" aria-labelledby="speech-controls-heading">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 id="speech-controls-heading" className="text-sm font-semibold text-ink-primary">
              Konuşma ve Seslendirme Ayarları
            </h2>
            <p className="text-xs text-ink-muted">
              Dil yönü, hedef konuşma hızı, karakter tonu ve TTS motoru
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-medium text-ink-secondary">Dil Yönü</span>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Dil yönü">
            <button
              type="button"
              role="radio"
              aria-checked={language === "en-tr"}
              disabled={disabled}
              onClick={() => onLanguageChange("en-tr")}
              className={`studio-btn rounded-lg border px-3.5 py-2.5 text-left ${
                language === "en-tr"
                  ? "border-accent-amber-border bg-accent-amber-soft text-ink-primary"
                  : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
              } disabled:opacity-50`}
            >
              <span className="block font-mono text-xs font-semibold">EN → TR</span>
              <span className="mt-0.5 block text-[11px] text-ink-muted">Amerikan İngilizcesi</span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={language === "tr-en"}
              disabled={disabled}
              onClick={() => onLanguageChange("tr-en")}
              className={`studio-btn rounded-lg border px-3.5 py-2.5 text-left ${
                language === "tr-en"
                  ? "border-accent-amber-border bg-accent-amber-soft text-ink-primary"
                  : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
              } disabled:opacity-50`}
            >
              <span className="block font-mono text-xs font-semibold">TR → EN</span>
              <span className="mt-0.5 block text-[11px] text-ink-muted">Türkçe → İngilizce</span>
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-medium text-ink-secondary">Konuşma Hızı</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Konuşma hızı">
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
                  <span className="block truncate text-xs font-medium">{preset.label}</span>
                  <span className="mt-0.5 block font-mono text-[11px] tabular-nums text-ink-muted">
                    {preset.wpmLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-ink-secondary">Konuşmacı Tonu</span>
            <span className="text-[11px] text-ink-muted">
              {isEdgeSelected ? "Yalnızca Gemini motorlarında aktif" : "Hazır profil veya özel ton"}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {TONE_PRESETS.map((preset) => {
              const active = customTone.trim() === "" && tonePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelectTonePreset(preset.id)}
                  className={`studio-btn rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    active
                      ? "border-accent-amber-border bg-accent-amber-soft text-accent-amber"
                      : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                  } disabled:opacity-50`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div>
            <label htmlFor="custom-tone-input" className="sr-only">
              Özel konuşmacı tonu
            </label>
            <input
              id="custom-tone-input"
              type="text"
              value={customTone}
              onChange={(event) => onCustomToneChange(event.target.value)}
              disabled={disabled}
              placeholder="Özel konuşmacı tonu yaz (örn. gergin bakan, sakin akademisyen, tempolu sunucu)..."
              className="studio-input w-full px-3 py-2 text-xs text-ink-primary placeholder:text-ink-muted disabled:opacity-50"
            />
          </div>
        </div>

        <div className="space-y-2.5">
          <span className="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
            <Sparkles className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            Seslendirme Motoru
          </span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Seslendirme motoru">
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
                  className={`studio-btn rounded-lg border px-3 py-2.5 text-left ${
                    active
                      ? "border-accent-amber-border bg-accent-amber-soft text-ink-primary"
                      : "border-line-subtle bg-surface-input text-ink-secondary hover:border-line-default hover:text-ink-primary"
                  } disabled:opacity-50`}
                >
                  <span className="block text-xs font-semibold">{option.title}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-ink-muted">
                    {option.subtitle}
                  </span>
                </button>
              );
            })}
          </div>

          {isEdgeSelected && (
            <div className="flex items-start gap-2.5 rounded-lg border border-line-default bg-surface-input px-3.5 py-2.5 text-xs text-ink-secondary">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent-amber" aria-hidden="true" />
              <p className="leading-relaxed">
                Edge TTS sabit nöral sesler kullanır ve özel karakter tonlarını uygulamaz. Karakter tonu gerektiren pratikler için Gemini motorlarını seçebilirsin.
              </p>
            </div>
          )}

          {isGeminiMissingKey && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent-amber-border bg-accent-amber-soft px-3.5 py-2.5 text-xs">
              <div className="flex items-start gap-2 text-ink-primary">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-accent-amber" aria-hidden="true" />
                <span>
                  Gemini API anahtarı henüz girilmemiş. Ayarlardan anahtar ekleyebilir veya anahtarsız Edge TTS ile devam edebilirsin.
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="studio-btn inline-flex items-center gap-1.5 rounded-md border border-accent-amber-border bg-surface-card px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-raised"
                >
                  <Settings className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                  Ayarları Aç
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
        </div>

        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-line-subtle bg-surface-input px-3.5 py-3">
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
            <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-muted">
              İşaretliyse kabin metin kapalı başlar; takıldığında tek tıkla veya T tuşuyla aktif paragrafa bakabilirsin.
            </span>
          </div>
        </label>
      </section>

      <section className="studio-card space-y-4 p-5" aria-labelledby="mic-controls-heading">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-studio-emerald-soft text-studio-emerald">
              <Mic className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 id="mic-controls-heading" className="text-sm font-semibold text-ink-primary">
                Mikrofon ve Giriş Kontrolü
              </h2>
              <p className="text-xs text-ink-muted">
                Kayıt öncesi mikrofon seviyesini ve ses işleme filtrelerini doğrula
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-md border border-line-subtle bg-surface-input px-2.5 py-1 text-[11px] text-ink-secondary">
            <Headphones className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
            Kulaklık önerilir
          </span>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="mic-device-select" className="sr-only">
            Mikrofon seçimi
          </label>
          <select
            id="mic-device-select"
            value={selectedMicId}
            onChange={(event) => onSelectMic(event.target.value)}
            disabled={disabled}
            className="studio-input min-w-0 flex-1 px-3 py-2 text-xs text-ink-primary disabled:opacity-50"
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
            className="studio-btn inline-flex h-[34px] items-center gap-1.5 rounded-lg border border-line-default bg-surface-raised px-3 text-xs font-medium text-ink-secondary hover:border-line-strong hover:text-ink-primary disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshingDevices ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Yenile
          </button>
        </div>

        {micError && (
          <div
            role="alert"
            className="rounded-lg border border-studio-crimson-border bg-studio-crimson-soft px-3 py-2 text-xs text-ink-primary"
          >
            {micError}
          </div>
        )}

        <VuMeter
          rms={vuRms}
          peak={vuPeak}
          clipping={vuClipping}
          isActive={isMicMonitoring}
          label="Canlı Mikrofon Seviyesi"
        />

        <div className="grid grid-cols-1 gap-2 border-t border-line-subtle pt-3 sm:grid-cols-3">
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line-subtle bg-surface-input px-3 py-2 text-xs text-ink-secondary">
            <input
              type="checkbox"
              checked={echoCancellation}
              onChange={(event) => onToggleEchoCancellation(event.target.checked)}
              disabled={disabled}
              className="h-3.5 w-3.5 accent-[var(--color-accent-amber)]"
            />
            <span>Yankı Engelleme</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line-subtle bg-surface-input px-3 py-2 text-xs text-ink-secondary">
            <input
              type="checkbox"
              checked={autoGainControl}
              onChange={(event) => onToggleAutoGainControl(event.target.checked)}
              disabled={disabled}
              className="h-3.5 w-3.5 accent-[var(--color-accent-amber)]"
            />
            <span>Otomatik Kazanç</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line-subtle bg-surface-input px-3 py-2 text-xs text-ink-secondary">
            <input
              type="checkbox"
              checked={noiseSuppression}
              onChange={(event) => onToggleNoiseSuppression(event.target.checked)}
              disabled={disabled}
              className="h-3.5 w-3.5 accent-[var(--color-accent-amber)]"
            />
            <span>Gürültü Bastırma</span>
          </label>
        </div>
      </section>
    </div>
  );
}
