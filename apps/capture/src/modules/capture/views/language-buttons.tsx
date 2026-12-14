// The row of languages both pages use: a button for each language the person uses, and Other… that opens a field
// finding the rest. It never starts or adds anything: its Enter is used up here, and so is its Escape.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@arvid/core/lib/utils";
import { useShell } from "@/shell/services";
import { findLanguages } from "../lib/findLanguages";
import { languageLabel, type AppLanguage } from "../lib/languages";

const buttonClass = "rounded-md border px-2 py-1 text-xs transition-colors";

interface Props {
  label: string;
  /** The pressed code, or `null` when nothing is known. */
  value: string | null;
  /** The codes that have a button. */
  buttons: readonly string[];
  /** What Other… may find. */
  offered: readonly AppLanguage[];
  /** A press and a pick alike; who makes room for whom is the caller's. */
  onChange: (code: string) => void;
  /** Tells when the field opens and closes, and when the row goes away with it open. */
  onOpen?: (open: boolean) => void;
}

export function LanguageButtons({ label, value, buttons, offered, onChange, onOpen }: Props) {
  const { t } = useShell();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [mark, setMark] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const otherButton = useRef<HTMLButtonElement>(null);
  const [cursorTo, setCursorTo] = useState<{ code: string } | null>(null);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const listId = useId();
  const hits = useMemo(() => (open ? findLanguages(typed, offered) : []), [open, typed, offered]);
  const marked = mark === null ? null : (hits[mark] ?? null);

  const close = () => { setOpen(false); setTyped(""); setMark(null); };

  useEffect(() => {
    if (!open) return;
    onOpenRef.current?.(true);
    return () => onOpenRef.current?.(false);
  }, [open]);

  useLayoutEffect(() => {
    if (open) field.current?.focus();
  }, [open]);

  // After a pick the cursor goes to the language's button. Every pick makes a new note, so the row updates even when
  // nothing else changes, and the note is used up by that update. The page's own rules run after the layout effects of
  // the same update.
  useLayoutEffect(() => {
    if (cursorTo) root.current?.querySelector<HTMLButtonElement>(`[data-lang="${cursorTo.code}"]`)?.focus();
  }, [cursorTo]);

  // Outside the row a click or a Tab closes the field. A click, since closing moves what stands below it, and a
  // press would miss: while a mouse or pen press is on its way the cursor's move is let be, and the click closes.
  useEffect(() => {
    if (!open) return;
    let pressing = false;
    const press = () => { pressing = true; };
    const release = () => { pressing = false; };
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) close(); };
    const moved = (e: Event) => { if (!pressing) away(e); };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("pointerup", release, true);
    document.addEventListener("pointercancel", release, true);
    document.addEventListener("click", away);
    document.addEventListener("focusin", moved);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("pointercancel", release, true);
      document.removeEventListener("click", away);
      document.removeEventListener("focusin", moved);
    };
  }, [open]);

  // Escape is heard on the window, before the box around the row hears it on the document: the first one closes the
  // field only.
  useEffect(() => {
    if (!open) return;
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || !root.current?.contains(e.target as Node)) return;
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      close();
      otherButton.current?.focus();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open]);

  const pick = (code: string) => {
    setCursorTo({ code });
    close();
    onChange(code);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (e.metaKey || e.ctrlKey || e.repeat) return;
      const hit = marked ?? hits[0];
      if (hit) pick(hit.code);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length === 0) return;
      setMark(e.key === "ArrowDown" ? Math.min((mark ?? -1) + 1, hits.length - 1) : mark === null ? null : Math.max(mark - 1, 0));
    }
  };

  const nothing = typed.trim() !== "" && hits.length === 0;
  const said = nothing ? t("capture.langPick.none")
    : hits.length === 1 ? t("capture.langPick.one")
    : hits.length > 1 ? t("capture.langPick.found", { n: hits.length })
    : "";

  return (
    <div ref={root} role="group" aria-label={label} className="min-w-0">
      <div className="flex flex-wrap gap-1.5">
        {buttons.map((code) => (
          <button
            key={code}
            type="button"
            data-lang={code}
            aria-pressed={value === code}
            onClick={() => pick(code)}
            className={cn(buttonClass, value === code
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border text-muted-foreground hover:text-foreground")}
          >
            {languageLabel(code, t)}
          </button>
        ))}
        <button
          ref={otherButton}
          type="button"
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
          className={cn(buttonClass, open
            ? "border-input bg-accent text-foreground"
            : "border-border text-muted-foreground hover:text-foreground")}
        >
          {t("capture.langPick.other")}
        </button>
      </div>
      {open && (
        <>
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-label={t("capture.langPick.field")}
            aria-expanded={hits.length > 0}
            aria-controls={hits.length > 0 ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={marked ? `${listId}-${marked.code}` : undefined}
            placeholder={t("capture.langPick.field")}
            value={typed}
            onChange={(e) => { setTyped(e.target.value); setMark(null); }}
            onKeyDown={onKeyDown}
            autoComplete="off"
            spellCheck={false}
            className="mt-2 h-8 w-full rounded-md border border-input bg-card px-2 text-xs shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          {hits.length > 0 && (
            // A press on a hit must not take the cursor out of the field before the click arrives.
            <ul id={listId} role="listbox" onMouseDown={(e) => e.preventDefault()} className="mt-1 rounded-md border border-border bg-card p-0.5">
              {hits.map((l) => (
                <li
                  key={l.code}
                  id={`${listId}-${l.code}`}
                  role="option"
                  aria-selected={marked === l}
                  onClick={() => pick(l.code)}
                  className={cn("flex h-[26px] cursor-pointer items-center rounded-sm px-2.5 text-xs",
                    marked === l && "bg-accent shadow-[inset_2px_0_0_var(--primary)]")}
                >
                  {languageLabel(l.code, t)}
                </li>
              ))}
            </ul>
          )}
          <p role="status" className={nothing ? "mt-2 text-xs text-muted-foreground" : "sr-only"}>{said}</p>
        </>
      )}
    </div>
  );
}
