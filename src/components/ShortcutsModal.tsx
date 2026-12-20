import { useEffect } from "react";
import { Keyboard, X } from "lucide-react";

export interface ShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  description: string;
}

export function ShortcutsModal({ isOpen, onClose }: ShortcutsModalProps) {
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const isApple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const modKey = isApple ? "⌘" : "Ctrl";

  const shortcuts: ShortcutRow[] = [
    { keys: ["T"], description: "Pratik sırasında metni aç veya gizle" },
    { keys: ["Space"], description: "Aktif kaydı durdurup kaydet (metin alanı dışındayken)" },
    { keys: [modKey, ","], description: "Ayarlar penceresini aç" },
    { keys: ["?"], description: "Kısayol penceresini aç" },
    { keys: ["Esc"], description: "Açık pencereyi kapat" },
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
        className="w-full max-w-md border border-line-default bg-surface-card p-6"
        style={{ borderRadius: "var(--radius-panel)", boxShadow: "var(--shadow-modal)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-amber-soft text-accent-amber">
              <Keyboard className="h-4 w-4" aria-hidden="true" />
            </span>
            <h2 id="shortcuts-modal-title" className="text-base font-semibold text-ink-primary">
              Klavye Kısayolları
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kısayol penceresini kapat"
            className="studio-btn flex h-8 w-8 items-center justify-center rounded-lg text-ink-secondary hover:bg-surface-raised hover:text-ink-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <ul className="space-y-2.5">
          {shortcuts.map((row) => (
            <li
              key={row.description}
              className="flex items-center justify-between gap-4 rounded-lg border border-line-subtle bg-surface-input px-3.5 py-2.5"
            >
              <span className="text-sm text-ink-secondary">{row.description}</span>
              <span className="flex shrink-0 items-center gap-1">
                {row.keys.map((keyLabel) => (
                  <kbd
                    key={keyLabel}
                    className="rounded border border-line-default bg-surface-raised px-2 py-0.5 font-mono text-xs font-medium text-ink-primary"
                  >
                    {keyLabel}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="studio-btn rounded-lg border border-line-default bg-surface-raised px-4 py-2 text-sm font-medium text-ink-primary hover:border-line-strong"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
}
