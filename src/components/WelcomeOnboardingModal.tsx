import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Disc3, Sparkles, Volume2, X } from "lucide-react";
import { UI_LANGUAGES, useI18n } from "../i18n";
import { THEME_PRESETS } from "../lib/theme";
import type { ThemeId, UiLanguage } from "../types/app";
import { SlidingThumb } from "./SlidingIndicator";

export interface WelcomeOnboardingModalProps {
  isOpen: boolean;
  theme?: ThemeId;
  onSelectLanguage?: (lang: UiLanguage) => void;
  onSelectTheme?: (theme: ThemeId) => void;
  onChooseGeminiSetup: () => void;
  onContinueWithEdge: () => void;
  onDismiss?: () => void;
}

type OnboardingChoice = "gemini" | "edge";
type OnboardingStep = "engine" | "theme";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';

function canRestoreFocusTo(el: HTMLElement | null): el is HTMLElement {
  if (
    !el ||
    el === document.body ||
    el === document.documentElement ||
    !el.isConnected ||
    el.hasAttribute("disabled") ||
    el.closest("[inert]")
  ) {
    return false;
  }
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.inert) {
      return false;
    }
    cur = cur.parentElement;
  }
  return true;
}

export function WelcomeOnboardingModal({
  isOpen,
  theme = "booth-dark",
  onSelectLanguage,
  onSelectTheme,
  onChooseGeminiSetup,
  onContinueWithEdge,
  onDismiss,
}: WelcomeOnboardingModalProps) {
  const { lang, setLang, messages, t } = useI18n();
  const [step, setStep] = useState<OnboardingStep>("engine");
  const [selectedChoice, setSelectedChoice] = useState<OnboardingChoice>("gemini");
  const [selectedTheme, setSelectedTheme] = useState<ThemeId>(theme);
  const [escNotice, setEscNotice] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const langGroupRef = useRef<HTMLDivElement | null>(null);
  const geminiCardRef = useRef<HTMLButtonElement | null>(null);
  const edgeCardRef = useRef<HTMLButtonElement | null>(null);
  const themeCardRefs = useRef<Partial<Record<ThemeId, HTMLButtonElement | null>>>({});
  const edgeSkipButtonRef = useRef<HTMLButtonElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    setSelectedTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    setStep("engine");
    setSelectedChoice("gemini");
    setSelectedTheme(theme);
    setEscNotice(false);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const rafId = window.requestAnimationFrame(() => {
      geminiCardRef.current?.focus();
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      if (canRestoreFocusTo(previouslyFocused)) {
        previouslyFocused.focus();
      } else {
        const mainEl = document.querySelector("main");
        if (!mainEl?.inert && !mainEl?.hasAttribute("inert")) {
          document
            .querySelector<HTMLElement>(
              'main button:not([disabled]):not([tabindex="-1"]), aside button:not([disabled]):not([tabindex="-1"])',
            )
            ?.focus();
        }
      }
    };
    // Only reset wizard state when modal transitions open/closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (onDismissRef.current) {
          onDismissRef.current();
        } else {
          setEscNotice(true);
          edgeSkipButtonRef.current?.focus();
        }
        return;
      }

      if (event.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.getClientRects().length > 0);
        if (focusables.length === 0) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey) {
          if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !dialogRef.current.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  const selectAndFocusChoice = (next: OnboardingChoice) => {
    setSelectedChoice(next);
    setEscNotice(false);
    if (next === "gemini") {
      geminiCardRef.current?.focus();
    } else {
      edgeCardRef.current?.focus();
    }
  };

  const handleRadioKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key === "ArrowRight" ||
      event.key === "ArrowDown" ||
      event.key === "ArrowLeft" ||
      event.key === "ArrowUp"
    ) {
      event.preventDefault();
      selectAndFocusChoice(selectedChoice === "gemini" ? "edge" : "gemini");
    } else if (event.key === "Home") {
      event.preventDefault();
      selectAndFocusChoice("gemini");
    } else if (event.key === "End") {
      event.preventDefault();
      selectAndFocusChoice("edge");
    }
  };

  const applyAndFocusTheme = (nextTheme: ThemeId) => {
    setSelectedTheme(nextTheme);
    onSelectTheme?.(nextTheme);
    themeCardRefs.current[nextTheme]?.focus();
  };

  const handleThemeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = THEME_PRESETS.length;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      applyAndFocusTheme(THEME_PRESETS[(index + 1) % count].id);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      applyAndFocusTheme(THEME_PRESETS[(index - 1 + count) % count].id);
    } else if (event.key === "Home") {
      event.preventDefault();
      applyAndFocusTheme(THEME_PRESETS[0].id);
    } else if (event.key === "End") {
      event.preventDefault();
      applyAndFocusTheme(THEME_PRESETS[count - 1].id);
    }
  };

  const goToThemeStep = (choice: OnboardingChoice) => {
    setSelectedChoice(choice);
    setEscNotice(false);
    setStep("theme");
    window.requestAnimationFrame(() => {
      themeCardRefs.current[selectedTheme]?.focus();
    });
  };

  const goBackToEngineStep = () => {
    setStep("engine");
    window.requestAnimationFrame(() => {
      if (selectedChoice === "gemini") {
        geminiCardRef.current?.focus();
      } else {
        edgeCardRef.current?.focus();
      }
    });
  };

  const handleFinish = () => {
    if (selectedChoice === "gemini") {
      onChooseGeminiSetup();
    } else {
      onContinueWithEdge();
    }
  };

  const handleCloseClick = () => {
    if (onDismiss) {
      onDismiss();
    } else {
      onContinueWithEdge();
    }
  };

  const stepNumber = step === "engine" ? 1 : 2;

  return (
    <div
      className="studio-backdrop-enter fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--color-surface-overlay)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-onboarding-title"
    >
      <div
        ref={dialogRef}
        className="studio-modal-enter origin-center flex max-h-[90dvh] w-full max-w-xl flex-col rounded-[var(--radius-panel)] border border-line-default bg-surface-card"
        style={{ boxShadow: "var(--shadow-modal)" }}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line-subtle px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-accent-amber-border bg-accent-amber-soft text-accent-amber">
              <Disc3 className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="welcome-onboarding-title" className="text-base font-semibold text-ink-primary">
                  {step === "engine" ? messages.onboarding.title : messages.onboarding.themeTitle}
                </h2>
                <span className="rounded-[var(--radius-chip)] bg-surface-input px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-ink-muted">
                  {t(messages.onboarding.stepIndicator, { current: stepNumber, total: 2 })}
                </span>
              </div>
              <p className="text-xs text-ink-muted">
                {step === "engine"
                  ? messages.onboarding.subtitle
                  : messages.onboarding.themeSubtitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div
              ref={langGroupRef}
              role="radiogroup"
              aria-label={messages.settings.languageAria}
              className="relative inline-grid grid-cols-2 items-center rounded-[var(--radius-control)] border border-line-subtle bg-surface-input p-0.5"
            >
              <SlidingThumb containerRef={langGroupRef} activeKey={lang} />
              {UI_LANGUAGES.map((code) => {
                const isActive = lang === code;
                return (
                  <button
                    key={code}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    data-segment-key={code}
                    title={messages.common.languageNames[code]}
                    onClick={() => {
                      if (onSelectLanguage) {
                        onSelectLanguage(code);
                      } else {
                        setLang(code);
                      }
                    }}
                    className={`studio-btn relative z-10 rounded-[6px] px-2 py-1 font-mono text-[11px] font-medium ${
                      isActive
                        ? "font-semibold text-accent-amber"
                        : "text-ink-muted hover:text-ink-primary"
                    }`}
                  >
                    {messages.common.languageShort[code]}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleCloseClick}
              aria-label={
                onDismiss
                  ? messages.onboarding.closeAria
                  : messages.onboarding.closeFallbackAria
              }
              className="studio-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="studio-scrollbar overscroll-contain flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {step === "engine" ? (
            <>
              <p className="text-sm leading-relaxed text-ink-secondary">
                {messages.onboarding.intro}
              </p>

              <div
                role="radiogroup"
                aria-label={messages.onboarding.engineChoiceAria}
                className="grid grid-cols-1 gap-3 sm:grid-cols-2"
              >
                <button
                  ref={geminiCardRef}
                  type="button"
                  role="radio"
                  aria-checked={selectedChoice === "gemini"}
                  tabIndex={selectedChoice === "gemini" ? 0 : -1}
                  onClick={() => {
                    setSelectedChoice("gemini");
                    setEscNotice(false);
                  }}
                  onKeyDown={handleRadioKeyDown}
                  className={`studio-card-interactive touch-manipulation flex flex-col gap-2.5 rounded-[var(--radius-panel)] border p-3.5 text-left ${
                    selectedChoice === "gemini"
                      ? "border-line-strong bg-surface-raised"
                      : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised/60"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                      <Sparkles className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                      <span>{messages.onboarding.geminiTitle}</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-[var(--radius-chip)] bg-accent-amber-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent-amber">
                        {messages.onboarding.recommended}
                      </span>
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 items-center justify-center rounded-[var(--radius-pill)] border ${
                          selectedChoice === "gemini"
                            ? "border-accent-amber bg-accent-amber text-ink-on-accent"
                            : "border-line-strong bg-surface-card"
                        }`}
                      >
                        {selectedChoice === "gemini" && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                      </span>
                    </div>
                  </div>

                  <ul className="space-y-1.5 text-xs leading-relaxed text-ink-secondary">
                    <li className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                      <span>{messages.onboarding.geminiBullet1}</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                      <span>{messages.onboarding.geminiBullet2}</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                      <span>{messages.onboarding.geminiBullet3}</span>
                    </li>
                  </ul>
                </button>

                <button
                  ref={edgeCardRef}
                  type="button"
                  role="radio"
                  aria-checked={selectedChoice === "edge"}
                  tabIndex={selectedChoice === "edge" ? 0 : -1}
                  onClick={() => {
                    setSelectedChoice("edge");
                    setEscNotice(false);
                  }}
                  onKeyDown={handleRadioKeyDown}
                  className={`studio-card-interactive touch-manipulation flex flex-col gap-2.5 rounded-[var(--radius-panel)] border p-3.5 text-left ${
                    selectedChoice === "edge"
                      ? "border-line-strong bg-surface-raised"
                      : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised/60"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                      <Volume2 className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
                      <span>{messages.onboarding.edgeTitle}</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-[var(--radius-chip)] bg-surface-card px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-secondary">
                        {messages.onboarding.noAccount}
                      </span>
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 items-center justify-center rounded-[var(--radius-pill)] border ${
                          selectedChoice === "edge"
                            ? "border-accent-amber bg-accent-amber text-ink-on-accent"
                            : "border-line-strong bg-surface-card"
                        }`}
                      >
                        {selectedChoice === "edge" && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                      </span>
                    </div>
                  </div>

                  <ul className="space-y-1.5 text-xs leading-relaxed text-ink-secondary">
                    <li className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
                      <span>{messages.onboarding.edgeBullet1}</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
                      <span>{messages.onboarding.edgeBullet2}</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
                      <span>{messages.onboarding.edgeBullet3}</span>
                    </li>
                  </ul>
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm leading-relaxed text-ink-secondary">
                {messages.onboarding.themeIntro}
              </p>

              <div
                role="radiogroup"
                aria-label={messages.onboarding.themeChoiceAria}
                className="grid grid-cols-1 gap-3 sm:grid-cols-3"
              >
                {THEME_PRESETS.map((preset, index) => {
                  const isActive = selectedTheme === preset.id;
                  const themeCopy = messages.themes[preset.id];
                  return (
                    <button
                      key={preset.id}
                      ref={(el) => {
                        themeCardRefs.current[preset.id] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      tabIndex={isActive ? 0 : -1}
                      onClick={() => {
                        setSelectedTheme(preset.id);
                        onSelectTheme?.(preset.id);
                      }}
                      onKeyDown={(event) => handleThemeKeyDown(event, index)}
                      className={`studio-card-interactive touch-manipulation flex flex-col gap-2.5 rounded-[var(--radius-panel)] border p-3 text-left ${
                        isActive
                          ? "border-accent-amber bg-accent-amber-soft"
                          : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised"
                      }`}
                    >
                      <div
                        aria-hidden="true"
                        className="flex h-12 w-full items-center gap-1.5 overflow-hidden rounded-[6px] p-1.5"
                        style={{ backgroundColor: preset.swatches.canvas }}
                      >
                        <div
                          className="flex h-full flex-1 flex-col justify-between rounded-[4px] px-1.5 py-1.5"
                          style={{ backgroundColor: preset.swatches.card }}
                        >
                          <span
                            className="block h-1.5 w-10 rounded-full"
                            style={{ backgroundColor: preset.swatches.ink, opacity: 0.9 }}
                          />
                          <span
                            className="block h-1.5 w-6 rounded-full"
                            style={{ backgroundColor: preset.swatches.ink, opacity: 0.45 }}
                          />
                        </div>
                        <span
                          className="h-full w-5 shrink-0 rounded-[4px]"
                          style={{ backgroundColor: preset.swatches.accent }}
                        />
                      </div>
                      <div className="space-y-0.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-semibold text-ink-primary">
                            {themeCopy.label}
                          </span>
                          {isActive && (
                            <span
                              aria-hidden="true"
                              className="studio-check-enter flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent-amber text-ink-on-accent"
                            >
                              <Check className="h-2.5 w-2.5 stroke-[3]" />
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] leading-snug text-ink-muted">
                          {themeCopy.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {escNotice && (
            <p
              role="status"
              aria-live="polite"
              className="rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-3 py-2 text-xs text-ink-secondary"
            >
              {messages.onboarding.escNoticeBefore}{" "}
              <strong className="font-medium text-ink-primary">
                {messages.onboarding.skipWithEdge}
              </strong>{" "}
              {messages.onboarding.escNoticeAfter}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-subtle px-5 py-4">
          {step === "engine" ? (
            <>
              <button
                ref={edgeSkipButtonRef}
                type="button"
                onClick={() => goToThemeStep("edge")}
                className="studio-btn rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
              >
                {messages.onboarding.skipWithEdge}
              </button>

              <button
                type="button"
                onClick={() => goToThemeStep(selectedChoice)}
                className="studio-btn inline-flex items-center justify-center gap-2 rounded-[var(--radius-control)] bg-accent-amber px-4 py-2.5 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
              >
                <span>{messages.onboarding.nextTheme}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={goBackToEngineStep}
                className="studio-btn inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{messages.onboarding.back}</span>
              </button>

              <button
                type="button"
                onClick={handleFinish}
                className="studio-btn inline-flex items-center justify-center gap-2 rounded-[var(--radius-control)] bg-accent-amber px-4 py-2.5 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
              >
                <span>
                  {selectedChoice === "gemini"
                    ? messages.onboarding.proceedGemini
                    : messages.onboarding.proceedEdge}
                </span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
