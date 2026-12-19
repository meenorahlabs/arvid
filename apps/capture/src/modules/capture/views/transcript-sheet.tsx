// The meeting screen's work area: the notes card at full width, a "Transcript" tab on the card's right edge with a dot
// that says what the words are doing, and the transcript as a sheet beside the notes (with a draggable gap) or over
// them in a narrow window. The sheet's open state and width are the Activity's; this view draws them from props.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@arvid/core/lib/utils";
import { CaptionsSection } from "@/modules/capture/views/captions";
import { MAC } from "@/modules/capture/views/add-foot";
import { useShell } from "@/shell/services";
import {
  BAR_HEIGHT, OVER_MIN, SHEET_STEP, WORDS_FRESH_MS, notesShare, sheetLayout, sheetLimits,
} from "@/modules/capture/lib/sheetLayout";
import type { SheetLayout } from "@/modules/capture/lib/sheetLayout";
import { transcriptDot } from "@/modules/capture/lib/transcriptDot";
import type { DotState } from "@/modules/capture/lib/transcriptDot";
import type { SheetState } from "@/modules/capture/hooks/useSheetState";
import type { Captions } from "../activity/context";

export function isSheetKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean },
  mac: boolean,
): boolean {
  const mods = mac ? e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey : e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey;
  return mods && e.key.toLowerCase() === "t";
}

export function sheetKeyLabel(mac: boolean): string {
  return mac ? "⇧⌘T" : "Ctrl+Shift+T";
}

const DOT_LOOK: Record<Exclude<DotState, "none">, string> = {
  waiting: "size-2 rounded-full border-[1.5px] border-muted-foreground/70",
  incoming: "size-2 rounded-full bg-go motion-safe:animate-pulse",
  quiet: "size-2 rounded-full bg-go",
  degraded: "size-2.5 rounded-full bg-primary shadow-[0_0_0_1.5px_white,0_0_0_3px_var(--warning)]",
};

/** The dot, centred in one fixed box that is drawn in every state, so the word beside it never moves. */
function Dot({ state }: { state: DotState }) {
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
      {state !== "none" && <span data-slot="sheet-dot" data-state={state} aria-hidden="true" className={DOT_LOOK[state]} />}
    </span>
  );
}

/** What the transcript's words are doing: the state, re-worked once when the 3-second window ends (one timer). */
function useDot(captions: Captions, recording: boolean): DotState {
  const lines = captions.history.length;
  const forming = captions.source.isFinal ? "" : captions.source.text;
  const key = `${lines}|${forming}`;
  const seen = useRef(key);
  const [changedAt, setChangedAt] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (seen.current === key) return;
    seen.current = key;
    setChangedAt(lines === 0 && forming === "" ? null : Date.now());
  }, [key, lines, forming]);
  useEffect(() => {
    if (changedAt === null) return;
    const left = WORDS_FRESH_MS - (Date.now() - changedAt);
    if (left <= 0) return;
    const id = setTimeout(() => tick((n) => n + 1), left);
    return () => clearTimeout(id);
  }, [changedAt]);
  return transcriptDot({ live: recording, degraded: captions.sttDegraded, lines, forming, changedAt, now: Date.now() });
}

export function WorkArea({
  notes, captions, isLive, recording, showTab, sheet, onOpen, onWidth, mac = MAC,
}: {
  notes: ReactNode; captions: Captions; isLive: boolean; recording: boolean; showTab: boolean;
  sheet: SheetState; onOpen: (open: boolean) => void; onWidth: (width: number | null) => void; mac?: boolean;
}) {
  const { t } = useShell();
  const sheetId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const tabRef = useRef<HTMLButtonElement>(null);
  const hideRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const focusNext = useRef<"tab" | "hide" | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  // Set in the layout effect that measures the box; a sheet shown in the first painted render is drawn without the slide.
  const [measured, setMeasured] = useState(false);
  const [slides, setSlides] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const dot = useDot(captions, recording);

  // Before the first paint: the work area's own box (0, as in jsdom, counts as not measured).
  useLayoutEffect(() => {
    const w = rootRef.current?.getBoundingClientRect().width ?? 0;
    if (w > 0) setWidth(w);
    setMeasured(true);
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const last = entries[entries.length - 1];
      setWidth(last?.borderBoxSize?.[0]?.inlineSize ?? el.offsetWidth);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout: SheetLayout = width === null ? { mode: "over", notes: 0, sheet: OVER_MIN } : sheetLayout(width, sheet.width);
  const open = showTab && (sheet.open === null ? layout.mode === "beside" : sheet.open);
  const beside = open && layout.mode === "beside";
  // From the first measured render in which the sheet is not shown, every opening slides in.
  if (measured && !open && !slides) setSlides(true);
  const key = sheetKeyLabel(mac);

  useEffect(() => {
    const want = focusNext.current;
    focusNext.current = null;
    if (want === "hide") hideRef.current?.focus();
    else if (want === "tab") tabRef.current?.focus();
  }, [sheet.open]);

  const close = () => {
    if (sheetRef.current?.contains(document.activeElement)) focusNext.current = "tab";
    onOpen(false);
  };

  // The window's keys: the sheet key, and Esc for the over sheet. Read through a ref so the listener is added once.
  const latest = useRef({ showTab, open, mode: layout.mode, onOpen, close });
  latest.current = { showTab, open, mode: layout.mode, onOpen, close };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = latest.current;
      if (e.defaultPrevented || !s.showTab || document.querySelector('[aria-modal="true"]')) return;
      if (isSheetKey(e, mac)) {
        e.preventDefault();
        if (s.open) s.close(); else s.onOpen(true);
      } else if (e.key === "Escape" && s.open && s.mode === "over") {
        e.preventDefault();
        s.close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac]);

  const limits = width === null ? null : sheetLimits(width);
  const clampSheet = (n: number) => (limits ? Math.min(Math.max(n, limits.min), limits.max) : n);
  const noFocusSteal = (e: { preventDefault: () => void }) => e.preventDefault();

  const onHandleKey = (e: React.KeyboardEvent) => {
    if (!limits) return;
    const next: number | null | undefined =
      e.key === "ArrowLeft" ? clampSheet(layout.sheet + SHEET_STEP)
      : e.key === "ArrowRight" ? clampSheet(layout.sheet - SHEET_STEP)
      : e.key === "Home" ? limits.max
      : e.key === "End" ? limits.min
      : e.key === "Enter" ? null
      : undefined;
    if (next === undefined) return;
    e.preventDefault();
    onWidth(next);
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    if (typeof el.setPointerCapture === "function") {
      try { el.setPointerCapture(e.pointerId); } catch { /* a pointer id the browser does not know */ }
    }
    drag.current = { x: e.clientX, w: layout.sheet };
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) onWidth(clampSheet(d.w - (e.clientX - d.x)));
  };
  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    const el = e.currentTarget;
    if (typeof el.releasePointerCapture === "function") {
      try { el.releasePointerCapture(e.pointerId); } catch { /* nothing to release */ }
    }
  };

  const CARD_BORDER = 1; // views/notes.tsx's card has a 1 px border; the bar sits inside it
  const sheetStyle = layout.mode === "over"
    ? { top: 20, right: 24, bottom: 20 + BAR_HEIGHT + CARD_BORDER, width: layout.sheet }
    : { width: layout.sheet };
  const tabTitle = `${t("capture.sheet.showHover", { key })}${dot === "degraded" ? `\n${t("capture.health.degraded")}` : ""}`;

  return (
    <div
      ref={rootRef}
      data-slot="work-area"
      data-mode={layout.mode}
      className={cn("relative flex min-h-0 flex-1 py-5 pl-6", showTab && !beside ? "pr-10" : "pr-6", dragging && "select-none")}
    >
      <div
        data-slot="notes-column"
        className={cn("grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]", beside ? "shrink-0 grow-0" : "flex-1")}
        style={beside ? { width: layout.notes } : undefined}
      >
        {notes}
      </div>

      {showTab && !open && (
        <button
          ref={tabRef}
          type="button"
          data-slot="sheet-tab"
          aria-label={t("capture.sheet.show")}
          title={tabTitle}
          aria-expanded="false"
          aria-controls={sheetId}
          onMouseDown={noFocusSteal}
          onClick={(e) => { if (e.detail === 0) focusNext.current = "hide"; onOpen(true); }}
          className="absolute flex w-[34px] flex-col items-center gap-2 rounded-r-md border border-l-0 border-border bg-card py-3 text-muted-foreground hover:text-foreground"
          style={{ top: 48, right: 6 }}
        >
          <Dot state={dot} />
          <span className="[writing-mode:vertical-rl] text-[13px]">{t("capture.captions.title")}</span>
        </button>
      )}

      {beside && (
        <div
          role="separator"
          data-slot="sheet-handle"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("capture.sheet.width")}
          aria-valuenow={notesShare(width!, layout.sheet)}
          aria-valuemin={notesShare(width!, limits!.max)}
          aria-valuemax={notesShare(width!, limits!.min)}
          onMouseDown={noFocusSteal}
          onKeyDown={onHandleKey}
          onDoubleClick={() => onWidth(null)}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          className="group relative flex w-5 shrink-0 cursor-col-resize touch-none justify-center focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span aria-hidden="true" className="h-full w-px bg-border group-hover:w-0.5 group-hover:bg-muted-foreground/70" />
          <span
            data-slot="sheet-grip"
            aria-hidden="true"
            className="absolute top-1/2 h-8 w-1 -translate-y-1/2 rounded-full bg-muted-foreground/35 group-hover:bg-muted-foreground/70"
          />
        </div>
      )}

      {open && (
        <aside
          ref={sheetRef}
          id={sheetId}
          data-slot="transcript-sheet"
          data-mode={layout.mode}
          aria-label={t("capture.captions.title")}
          className={cn(
            "flex min-h-0 flex-col rounded-md border border-border bg-card",
            slides && "motion-safe:animate-in motion-safe:slide-in-from-right motion-safe:duration-[220ms]",
            layout.mode === "over" ? "absolute z-10 shadow-lg" : "shrink-0",
          )}
          style={sheetStyle}
        >
          <div className="flex items-center gap-2 px-3 py-1">
            <Dot state={dot} />
            <span className="text-xs font-medium text-muted-foreground">{t("capture.captions.title")}</span>
            <button
              ref={hideRef}
              type="button"
              aria-label={t("capture.sheet.hide")}
              title={t("capture.sheet.hideHover", { key })}
              onMouseDown={noFocusSteal}
              onClick={close}
              className="ml-auto flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ChevronRightIcon className="size-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
            <CaptionsSection captions={captions} isLive={isLive} noLabel />
          </div>
        </aside>
      )}
    </div>
  );
}
