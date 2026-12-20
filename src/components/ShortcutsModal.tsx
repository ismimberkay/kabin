import { useEffect, useRef } from "react";
import { Keyboard, X } from "lucide-react";

export interface ShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  description: string;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
        onCloseRef.current();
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

  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const modKey = isApple ? "⌘" : "Ctrl";

  const shortcuts: ShortcutRow[] = [
    { keys: [modKey, "O"], description: "Kaynak metin dosyası yükle (.txt / .docx / .pdf)" },
    { keys: [modKey, "Enter"], description: "Konuşma sesini önceden hazırla" },
    { keys: [modKey, isApple ? "⇧" : "Shift", "Enter"], description: "Pratiğe başla (gerekirse sesi hazırlar)" },
    { keys: ["T"], description: "Pratik sırasında metni aç veya gizle" },
    { keys: ["Space"], description: "Konuşma bitince kaydı durdurup kaydet (Kabin) / Oynat-Duraklat (Miks)" },
    { keys: [modKey, ","], description: "Ayarlar penceresini aç" },
    { keys: [modKey, "S"], description: "Ayarları kaydet (Ayarlar açıkken)" },
    { keys: ["?"], description: "Kısayol penceresini aç" },
    { keys: ["Esc"], description: "Açık pencereyi kapat veya geri sayımı iptal et" },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--color-surface-overlay)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-modal-title"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[88dvh] w-full max-w-lg flex-col border border-line-default bg-surface-card p-5"
        style={{ borderRadius: "var(--radius-panel)", boxShadow: "var(--shadow-modal)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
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
            className="studio-btn flex h-8 w-8 items-center justify-center rounded-lg text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <ul className="studio-scrollbar overscroll-contain flex-1 space-y-2 overflow-y-auto pr-1">
          {shortcuts.map((row) => (
            <li
              key={row.description}
              className="flex items-center justify-between gap-4 rounded-lg border border-line-subtle bg-surface-input px-3.5 py-2"
            >
              <span className="text-xs text-ink-secondary">{row.description}</span>
              <span className="flex shrink-0 items-center gap-1">
                {row.keys.map((keyLabel) => (
                  <kbd key={keyLabel} className="studio-kbd">
                    {keyLabel}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="studio-btn inline-flex items-center gap-2 rounded-lg border border-line-default bg-surface-raised px-3.5 py-2 text-xs font-medium text-ink-primary hover:border-line-strong"
          >
            Kapat
            <kbd className="studio-kbd">Esc</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
