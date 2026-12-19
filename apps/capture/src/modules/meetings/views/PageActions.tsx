// The meeting page's quieter actions behind one "⋯" button: Rename (when the page can rename) and Open folder. The menu
// is a small list under the button; Escape or a click outside closes it, and a choice closes it before it acts. The
// button is the place the focus comes back to after a rename, since Rename itself is gone once the menu closes.
import { useEffect, useRef, useState, type RefObject } from "react";
import { useShell } from "@/shell/services";

const ITEM =
  "block w-full rounded px-3 py-1.5 text-left text-sm text-foreground hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";

export function PageActions({ onRename, onOpenFolder, trigger }: {
  /** Absent where the page cannot rename. */
  onRename?: () => void;
  /** Absent where the page must not open the folder. */
  onOpenFolder?: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useShell();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key); };
  }, [open, trigger]);
  const choose = (act: () => void) => () => { setOpen(false); act(); };
  if (!onRename && !onOpenFolder) return null;
  return (
    <div ref={box} className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-label={t("meetings.page.more")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rounded-md border border-input px-2.5 py-1.5 text-sm leading-none text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        ⋯
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1 min-w-40 rounded-md border border-border bg-popover p-1 shadow-md">
          {onRename && (
            <button type="button" role="menuitem" aria-label={t("meetings.rename.buttonLabel")} onClick={choose(onRename)} className={ITEM}>
              {t("meetings.rename.button")}
            </button>
          )}
          {onOpenFolder && (
            <button type="button" role="menuitem" onClick={choose(onOpenFolder)} className={ITEM}>
              {t("meetings.page.openFolder")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
