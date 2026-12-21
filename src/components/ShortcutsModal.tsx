import { Fragment, useEffect, useRef } from "react";
import { Keyboard, X } from "lucide-react";

export interface ShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  separator?: "+" | "/";
  description: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutRow[];
}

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

export function ShortcutsModal({ isOpen, onClose }: ShortcutsModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const rafId = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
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
        onCloseRef.current();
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

  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const modKey = isApple ? "⌘" : "Ctrl";
  const shiftKey = isApple ? "⇧" : "Shift";

  const groups: ShortcutGroup[] = [
    {
      title: "Kabin ve Pratik",
      items: [
        { keys: ["M"], description: "Öksürük / mikrofonu sessize al (Kabin)" },
        { keys: ["←", "→"], separator: "/", description: "5 saniye geri veya ileri sar (Miks)" },
        { keys: ["T"], description: "Metne göz at veya gizle (Kabin)" },
        {
          keys: ["Space"],
          description: "Konuşma bitince kaydı durdurup kaydet (Kabin) / Oynat-Duraklat (Miks)",
        },
        { keys: ["Esc"], description: "Açık pencereyi kapat veya geri sayımı iptal et" },
      ],
    },
    {
      title: "Genel ve Stüdyo",
      items: [
        { keys: [modKey, "O"], description: "Kaynak metin dosyası yükle (.txt / .docx / .pdf)" },
        { keys: [modKey, "Enter"], description: "Konuşma sesini önceden hazırla" },
        { keys: [modKey, shiftKey, "Enter"], description: "Pratiğe başla (gerekirse sesi hazırlar)" },
        { keys: [modKey, ","], description: "Ayarlar penceresini aç" },
        { keys: [modKey, "S"], description: "Ayarları kaydet (Ayarlar açıkken)" },
        { keys: ["?"], description: "Kısayol penceresini aç" },
      ],
    },
  ];

  return (
    <div
      className="studio-backdrop-enter fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--color-surface-overlay)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-modal-title"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="studio-modal-enter origin-center flex max-h-[88dvh] w-full max-w-lg flex-col rounded-[var(--radius-panel)] border border-line-default bg-surface-card p-5"
        style={{ boxShadow: "var(--shadow-modal)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] bg-accent-amber-soft text-accent-amber">
              <Keyboard className="h-4 w-4" aria-hidden="true" />
            </span>
            <h2 id="shortcuts-modal-title" className="text-base font-semibold text-ink-primary">
              Klavye Kısayolları
            </h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Kısayol penceresini kapat"
            className="studio-btn flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="studio-scrollbar overscroll-contain flex-1 space-y-4 overflow-y-auto pr-1">
          {groups.map((group) => (
            <section key={group.title} className="space-y-2">
              <h3 className="text-[11px] font-semibold tracking-wide text-ink-muted">
                {group.title}
              </h3>
              <ul className="space-y-1.5">
                {group.items.map((row) => {
                  const separator = row.separator ?? "+";
                  return (
                    <li
                      key={row.description}
                      className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line-subtle bg-surface-input px-3.5 py-2"
                    >
                      <span className="min-w-0 text-xs leading-snug text-ink-secondary">
                        {row.description}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {row.keys.map((keyLabel, index) => (
                          <Fragment key={`${row.description}-${keyLabel}-${index}`}>
                            {index > 0 && (
                              <span
                                aria-hidden="true"
                                className="font-mono text-[10px] text-ink-muted"
                              >
                                {separator}
                              </span>
                            )}
                            <kbd className="studio-kbd">{keyLabel}</kbd>
                          </Fragment>
                        ))}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>

        <div className="mt-4 flex justify-end border-t border-line-subtle pt-3.5">
          <button
            type="button"
            onClick={onClose}
            className="studio-btn inline-flex items-center gap-2 rounded-[var(--radius-control)] border border-line-subtle bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-default"
          >
            Kapat
            <kbd className="studio-kbd">Esc</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
