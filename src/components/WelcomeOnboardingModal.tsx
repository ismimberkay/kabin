import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, Disc3, Sparkles, Volume2 } from "lucide-react";

export interface WelcomeOnboardingModalProps {
  isOpen: boolean;
  onChooseGeminiSetup: () => void;
  onContinueWithEdge: () => void;
}

type OnboardingChoice = "gemini" | "edge";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function WelcomeOnboardingModal({
  isOpen,
  onChooseGeminiSetup,
  onContinueWithEdge,
}: WelcomeOnboardingModalProps) {
  const [selectedChoice, setSelectedChoice] = useState<OnboardingChoice>("gemini");

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const geminiCardRef = useRef<HTMLButtonElement | null>(null);
  const edgeCardRef = useRef<HTMLButtonElement | null>(null);
  const onContinueWithEdgeRef = useRef(onContinueWithEdge);
  onContinueWithEdgeRef.current = onContinueWithEdge;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    setSelectedChoice("gemini");
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const rafId = window.requestAnimationFrame(() => {
      geminiCardRef.current?.focus();
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      previouslyFocused?.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onContinueWithEdgeRef.current();
        return;
      }

      if (event.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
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

  const handleRadioKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key === "ArrowRight" ||
      event.key === "ArrowDown" ||
      event.key === "ArrowLeft" ||
      event.key === "ArrowUp"
    ) {
      event.preventDefault();
      const next: OnboardingChoice = selectedChoice === "gemini" ? "edge" : "gemini";
      setSelectedChoice(next);
      if (next === "gemini") {
        geminiCardRef.current?.focus();
      } else {
        edgeCardRef.current?.focus();
      }
    }
  };

  const handleConfirm = () => {
    if (selectedChoice === "gemini") {
      onChooseGeminiSetup();
    } else {
      onContinueWithEdge();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--color-surface-overlay)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-onboarding-title"
      onClick={onContinueWithEdge}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[90dvh] w-full max-w-xl flex-col border border-line-default bg-surface-card"
        style={{ borderRadius: "var(--radius-panel)", boxShadow: "var(--shadow-modal)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-line-subtle px-5 py-4">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent-amber-border bg-accent-amber-soft text-accent-amber">
            <Disc3 className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h2 id="welcome-onboarding-title" className="text-base font-semibold text-ink-primary">
              Kabin&apos;e Hoş Geldin
            </h2>
            <p className="text-xs text-ink-muted">
              Simultane çeviri pratiğin hazır — başlamadan önce konuşmacı sesini seç
            </p>
          </div>
        </div>

        <div className="studio-scrollbar overscroll-contain flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <p className="text-sm leading-relaxed text-ink-secondary">
            Kabin, yüklediğin metni gerçek bir konuşmacı gibi seslendirir ve sen çevirirken sesini kaydedip simülasyon miksi hazırlar. Aşağıdan kullanmak istediğin ses motorunu seçip onayla.
          </p>

          <div
            role="radiogroup"
            aria-label="Seslendirme motoru seçimi"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            <button
              ref={geminiCardRef}
              type="button"
              role="radio"
              aria-checked={selectedChoice === "gemini"}
              onClick={() => setSelectedChoice("gemini")}
              onKeyDown={handleRadioKeyDown}
              className={`studio-btn flex flex-col gap-2.5 rounded-xl border p-3.5 text-left ${
                selectedChoice === "gemini"
                  ? "border-line-strong bg-surface-raised"
                  : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised/60"
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                  <Sparkles className="h-3.5 w-3.5 text-accent-amber" aria-hidden="true" />
                  <span>Gemini Seslendirme</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-accent-amber-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent-amber">
                    Önerilen
                  </span>
                  <span
                    aria-hidden="true"
                    className={`flex h-4 w-4 items-center justify-center rounded-full border ${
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
                  <span>Daha doğal vurgu, nefes ve konuşma ritmi</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                  <span>6 stüdyo konuşmacı profili (Diplomatik, Zirve, Haber Spikeri…)</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" aria-hidden="true" />
                  <span>Google hesabınla 1 dakikada ücretsiz alınır, kart gerekmez</span>
                </li>
              </ul>
            </button>

            <button
              ref={edgeCardRef}
              type="button"
              role="radio"
              aria-checked={selectedChoice === "edge"}
              onClick={() => setSelectedChoice("edge")}
              onKeyDown={handleRadioKeyDown}
              className={`studio-btn flex flex-col gap-2.5 rounded-xl border p-3.5 text-left ${
                selectedChoice === "edge"
                  ? "border-line-strong bg-surface-raised"
                  : "border-line-subtle bg-surface-input hover:border-line-default hover:bg-surface-raised/60"
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                  <Volume2 className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
                  <span>Edge Seslendirme</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-surface-card px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-secondary">
                    Hesap Gerekmez
                  </span>
                  <span
                    aria-hidden="true"
                    className={`flex h-4 w-4 items-center justify-center rounded-full border ${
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
                  <span>Hiç hesap veya kurulum yapmadan anında çalışır</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
                  <span>Sabit nöral sesle sınırsız pratik imkânı</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-studio-emerald" aria-hidden="true" />
                  <span>İstediğin zaman Ayarlar&apos;dan Gemini&apos;ye geçebilirsin</span>
                </li>
              </ul>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-subtle px-5 py-4">
          <button
            type="button"
            onClick={onContinueWithEdge}
            className="studio-btn rounded-lg px-2 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-raised hover:text-ink-primary"
          >
            Şimdilik hesapsız devam et
          </button>

          <button
            type="button"
            onClick={handleConfirm}
            className="studio-btn inline-flex items-center justify-center gap-2 rounded-[10px] bg-accent-amber px-4 py-2.5 text-xs font-semibold text-ink-on-accent hover:bg-accent-amber-hover"
          >
            <span>
              {selectedChoice === "gemini" ? "Gemini Kurulumuna Geç" : "Edge ile Başla"}
            </span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
