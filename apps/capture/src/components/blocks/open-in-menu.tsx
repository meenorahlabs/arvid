import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { CheckIcon, ChevronDownIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import { cn } from "@arvid/core/lib/utils";
import { PLUGIN } from "@/components/blocks/plugin-page";
import { Button } from "@/components/ui/button";
import { ASSISTANT_LABELS, type AssistantKey } from "@/lib/assistantLink";
import type { Translate } from "@/shell/services";

// "Open in…": one view for the notes page's bottom bar and the meeting panel's row. Without a remembered choice it is
// one button that opens a list; with one main offers it is two, "Open in <it>" (one click opens it) and a small arrow
// that opens the list. The list is a layer inside the button's own wrapper, so opening it moves nothing: upward and
// right-aligned in the main window, downward and as wide as the row in the panel. A pick only reports its key. The
// panel is a non-activating window beside a call: there nothing here moves the focus.

const LOOK = "bg-white font-semibold text-[#202c2a]";

export function OpenInMenu({ t, panel = false, placement = "up", assistants, chosen, disabled = false, onOpen, onHowTo, closeOn, className }: {
  t: Translate;
  panel?: boolean;
  /** Where the main window's list opens: "up" on the notes bar, "down" on a meeting's page. The panel keeps its own. */
  placement?: "up" | "down";
  assistants: readonly AssistantKey[];
  chosen: AssistantKey | null;
  disabled?: boolean;
  onOpen: (app: AssistantKey) => void;
  onHowTo?: () => void;
  closeOn?: unknown;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const byKey = useRef(false);
  const shown = open && !disabled;
  const current = chosen !== null && assistants.includes(chosen) ? chosen : null;

  useEffect(() => { setOpen(false); }, [closeOn, disabled]);

  useEffect(() => {
    if (!shown) return;
    const away = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [shown]);

  // The room the list may take, read when it opens: main, up to the top of the notes card; the panel, down to the
  // window's bottom. Where nothing is measured (no layout) the list is as tall as its lines.
  useLayoutEffect(() => {
    if (!shown || !triggerRef.current) { setMaxHeight(undefined); return; }
    const rect = (rootRef.current ?? triggerRef.current).getBoundingClientRect();
    const room = panel || placement === "down"
      ? window.innerHeight - rect.bottom - 8
      : rect.top - (triggerRef.current.closest("section")?.getBoundingClientRect().top ?? 0) - 8;
    setMaxHeight(room > 0 ? room : undefined);
  }, [shown, panel, placement]);

  // Focus goes to the first line only in the main window, and only when a key opened the list.
  useEffect(() => {
    if (!shown || panel || !byKey.current) return;
    byKey.current = false;
    items()[0]?.focus();
  }, [shown, panel]);

  if (assistants.length === 0) return null;

  function items(): HTMLElement[] {
    return listRef.current ? Array.from(listRef.current.querySelectorAll<HTMLElement>('[role^="menuitem"]')) : [];
  }
  const pick = (key: AssistantKey) => { setOpen(false); onOpen(key); };

  const openByKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " " && e.key !== "ArrowDown") return;
    e.preventDefault();
    if (shown) { if (!panel && e.key === "ArrowDown") items()[0]?.focus(); return; }
    byKey.current = !panel;
    setOpen(true);
  };
  const holdSpace = (e: KeyboardEvent) => { if (e.key === " ") e.preventDefault(); };
  const trigger = {
    ref: triggerRef,
    disabled,
    "aria-haspopup": "menu" as const,
    "aria-expanded": shown,
    "aria-controls": shown ? listId : undefined,
    onClick: () => setOpen((o) => !o),
    onKeyDown: openByKey,
    onKeyUp: holdSpace,
  };

  const inList = (e: KeyboardEvent) => {
    if (panel) return;
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { e.preventDefault(); all[(i + all.length) % all.length]?.focus(); };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Escape") { e.preventDefault(); setOpen(false); triggerRef.current?.focus(); }
    else if (e.key === "Tab") setOpen(false);
    else if ((e.key === "Enter" || e.key === " ") && at >= 0) { e.preventDefault(); all[at].click(); }
  };

  const word = t("capture.assistant.openIn");
  const lineH = panel ? "h-[34px]" : "h-8";
  const size = panel ? "h-[34px] gap-1 px-2 text-[13px]" : "";
  const chevron = (extra?: string) => (
    <ChevronDownIcon className={cn(panel ? "size-4" : "size-3", "transition-transform", shown && "rotate-180", extra)} />
  );

  return (
    <div ref={rootRef} className={cn("relative", panel ? "flex" : "flex shrink-0 items-center", className)}
      onMouseDown={panel ? (e) => e.preventDefault() : undefined}>
      {current === null ? (
        <Button variant="outline" size={panel ? "default" : "xs"} className={cn(size, panel && "w-full", LOOK)} {...trigger}>
          <SquareArrowOutUpRightIcon />
          {word}
          {chevron()}
        </Button>
      ) : (
        <>
          <Button variant="outline" size={panel ? "default" : "xs"} disabled={disabled} title={t("capture.assistant.hover", { app: ASSISTANT_LABELS[current] })}
            className={cn(size, panel && "min-w-0 flex-1", "rounded-r-none", LOOK)} onClick={() => { setOpen(false); onOpen(current); }}>
            <SquareArrowOutUpRightIcon />
            {t("capture.assistant.openInApp", { app: ASSISTANT_LABELS[current] })}
          </Button>
          <Button variant="outline" size={panel ? "default" : "xs"} aria-label={t("capture.assistant.choose")}
            className={cn(panel ? "h-[34px] px-2" : "px-1.5", "rounded-l-none border-l-0", LOOK)} {...trigger}>
            {chevron()}
          </Button>
        </>
      )}
      {shown && (
        <div
          ref={listRef}
          id={listId}
          role="menu"
          aria-label={word}
          style={maxHeight === undefined ? undefined : { maxHeight }}
          onKeyDown={inList}
          onKeyUp={holdSpace}
          className={cn(
            "absolute z-20 overflow-y-auto rounded-lg border border-border bg-white p-1 shadow-md",
            panel
              ? "right-0 top-full mt-1 w-full min-w-[min(13.75rem,100cqw)]"
              : placement === "down"
                ? "right-0 top-full mt-1.5 w-max min-w-full"
                : "right-0 bottom-full mb-1.5 w-max min-w-full",
          )}
        >
          {assistants.map((key) => (
            <button
              key={key}
              type="button"
              role="menuitemradio"
              aria-checked={key === current}
              tabIndex={-1}
              className={cn("flex w-full items-center gap-3 rounded-md px-2 text-left text-[13px] font-semibold text-[#202c2a] hover:bg-muted focus-visible:bg-muted focus-visible:outline-none", lineH)}
              onClick={() => pick(key)}
            >
              <span className="flex-1">{ASSISTANT_LABELS[key]}</span>
              {key === current ? <CheckIcon className="size-4 text-[#12665e]" /> : <span className="size-4" />}
            </button>
          ))}
          <div role="separator" className="my-1 h-px bg-border" />
          <p className={cn("px-2 py-1.5 text-xs text-muted-foreground", panel ? "leading-snug" : "whitespace-nowrap")}>
            {t("capture.assistant.needsPlugin", { plugin: PLUGIN.name })}
            {onHowTo && !panel && (
              <>
                {" · "}
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:text-foreground"
                  onClick={() => { setOpen(false); onHowTo(); }}
                >
                  {t("capture.assistant.howToAdd")}
                </button>
              </>
            )}
          </p>
        </div>
      )}
    </div>
  );
}

/** The step of the plugin words that fits: the whole line, else "How to add it" alone, else nothing. */
export function pluginStep(room: number, whole: number, link: number): "whole" | "link" | "none" {
  if (room >= whole) return "whole";
  if (room >= link) return "link";
  return "none";
}

type Measure = (box: HTMLElement) => { room: number; whole: number; link: number };

/** "Needs the <plugin> plugin · How to add it" before the first choice, never cut mid-sentence. */
export function PluginWords({ t, onHowTo, measure }: { t: Translate; onHowTo: () => void; measure?: Measure }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const wholeRef = useRef<HTMLSpanElement>(null);
  const linkRef = useRef<HTMLSpanElement>(null);
  const [step, setStep] = useState<"whole" | "link" | "none">("whole");
  const needs = t("capture.assistant.needsPlugin", { plugin: PLUGIN.name });
  const how = t("capture.assistant.howToAdd");

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const read: Measure = measure ?? ((b) => ({
      room: b.clientWidth, whole: wholeRef.current?.offsetWidth ?? 0, link: linkRef.current?.offsetWidth ?? 0,
    }));
    const settle = () => { const m = read(box); setStep(pluginStep(m.room, m.whole, m.link)); };
    settle();
    // The first measure may run while the stand-in font is drawn: measure again once the fonts are in.
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    let live = true;
    void fonts?.ready.then(() => { if (live) settle(); });
    fonts?.addEventListener("loadingdone", settle);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(settle);
    ro?.observe(box);
    return () => {
      live = false;
      fonts?.removeEventListener("loadingdone", settle);
      ro?.disconnect();
    };
  }, [measure, needs, how]);

  return (
    <div ref={boxRef} className="relative flex min-w-0 flex-1 justify-end overflow-hidden whitespace-nowrap">
      <span ref={wholeRef} aria-hidden="true" className="invisible absolute">{needs} · <span className="underline">{how}</span></span>
      <span ref={linkRef} aria-hidden="true" className="invisible absolute underline">{how}</span>
      {step === "whole" && (
        <span data-plugin-words="whole">
          {needs} · <button type="button" className="underline underline-offset-2" onClick={onHowTo}>{how}</button>
        </span>
      )}
      {step === "link" && (
        <span data-plugin-words="link">
          <button type="button" className="underline underline-offset-2" title={`${needs} · ${how}`} onClick={onHowTo}>{how}</button>
        </span>
      )}
    </div>
  );
}
