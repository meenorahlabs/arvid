// One entry another writer saved, drawn as a box on the notes sheet: a slate-blue box with a head line
// "◆ <name> · <HH:MM> · <heading>", the text and the writer's own "Sources: …" words. Read-only, never focusable, only
// text (no markup, no link). In the main window (size "page") the box sits beside the empty time margin and shows all of
// its text; in the panel (size "panel") the text is cut to three lines and the whole of it stays in the page.
// A note that has just arrived gets a ring round it for ARRIVAL_MS. The file imports no hook, no Tauri and keeps
// no log, so the panel may import it.
import { memo, useEffect, useRef, useState } from "react";
import { cn } from "@arvid/core/lib/utils";
import type { Translate } from "@/shell/services";
import { NOTE_SOURCES, type SheetEntry } from "../lib/noteSheet";

// The chosen pair. The mock-up's other pairs: warm sand #F7F0E1 / #E6D8B8, soft sage #EAF1EA / #C9DCCB, grey #F3F5F7 / #DCE3E8.
// The app is light only, so one pair is enough.
export const SHEET_BOX = { fill: "#E9EFF4", line: "#C9D6E0" } as const;
export const SHEET_RING = "#F2D27A";
export const ARRIVAL_MS = 1200;

export type Arrived = "fade" | "still";

const pad = (n: number) => n.toString().padStart(2, "0");

/** HH:MM of the entry's time in local time, or null when it has none. */
export function entryTime(entry: SheetEntry): string | null {
  if (entry.at === null) return null;
  const d = new Date(entry.at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Who wrote the entry: its own name, else its writer's word. */
export function entryName(entry: SheetEntry, t: Translate): string {
  if (entry.name) return entry.name;
  const row = NOTE_SOURCES.find((s) => s.key === entry.source);
  return row ? t(row.word) : "";
}

interface Marks { src: readonly SheetEntry[] | null; keys: Set<string> | null; fresh: Map<string, Arrived>; batch: number }

const none = new Map<string, Arrived>();

/** The notes that arrived with the latest answers, by key, for ARRIVAL_MS. The first answer after none (a new meeting,
 *  Clear, a remount) marks nothing, and a note that only moves keeps its key and is not marked again. */
export function useArrivals(sheet: readonly SheetEntry[] | null | undefined): Map<string, Arrived> {
  const list = sheet ?? null;
  const [marks, setMarks] = useState<Marks>({ src: list, keys: list ? new Set(list.map((e) => e.key)) : null, fresh: none, batch: 0 });
  if (marks.src !== list) {
    const keys = list ? new Set(list.map((e) => e.key)) : null;
    let fresh = list && marks.keys ? marks.fresh : none;
    let batch = marks.batch;
    if (list && marks.keys) {
      const added = list.filter((e) => !marks.keys!.has(e.key));
      if (added.length > 0) {
        const mode: Arrived = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "still" : "fade";
        fresh = new Map(fresh);
        for (const e of added) fresh.set(e.key, mode);
        batch += 1;
      }
    }
    setMarks({ src: list, keys, fresh, batch });
  }
  const { batch } = marks;
  useEffect(() => {
    if (batch === 0) return;
    const id = setTimeout(() => setMarks((m) => (m.batch === batch ? { ...m, fresh: none } : m)), ARRIVAL_MS);
    return () => clearTimeout(id);
  }, [batch]);
  return marks.fresh;
}

export const SheetEntryView = memo(function SheetEntryView({
  entry, size, arrived, t,
}: { entry: SheetEntry; size: "page" | "panel"; arrived: Arrived | null; t: Translate }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (arrived !== "fade" || !el || typeof el.animate !== "function") return;
    const run = el.animate([{ boxShadow: `0 0 0 3px ${SHEET_RING}` }, { boxShadow: `0 0 0 3px ${SHEET_RING}00` }], { duration: ARRIVAL_MS, easing: "ease-out" });
    return () => run.cancel();
  }, [arrived]);
  const name = entryName(entry, t);
  const time = entryTime(entry);
  const label = time ? t("capture.sheet.noteLabel", { name, time }) : t("capture.sheet.noteLabelNoTime", { name });
  const lines = entry.text.split("\n");
  const sources = entry.refs !== null ? t("capture.notes.assistantSources", { sources: entry.refs }) : null;
  const head = (
    <p dir="auto" className="text-xs">
      <span aria-hidden="true" className="text-[#314753]">◆</span>
      {" "}<span className="font-semibold text-[#3E5563]">{name}</span>
      {time !== null && ` · ${time}`}
      {entry.heading !== null && <>{" · "}<span className="font-semibold">{entry.heading}</span></>}
    </p>
  );
  const page = size === "page";
  const kept = lines.filter((l) => l.trim() !== "").join("\n");
  const box = (
    <div
      ref={ref}
      role="note"
      aria-label={label}
      data-arrived={arrived ?? undefined}
      style={{
        backgroundColor: SHEET_BOX.fill,
        borderColor: SHEET_BOX.line,
        ...(arrived ? { boxShadow: `0 0 0 3px ${SHEET_RING}` } : null),
      }}
      className={cn(
        "my-1.5 min-w-0 rounded-[10px] border px-3.5 py-2.5 [overflow-wrap:anywhere]",
        page ? "flex-1 text-[15px] leading-[1.6]" : "text-xs leading-snug",
      )}
    >
      {head}
      {page ? (
        <>
          {lines.map((line, i) => <p key={i} dir="auto">{line}</p>)}
          {sources !== null && <p dir="auto" className="text-xs text-muted-foreground">{sources}</p>}
        </>
      ) : (
        <p dir="auto" className="line-clamp-3 whitespace-pre-line">
          {kept}
          {sources !== null && <>{kept !== "" ? "\n" : ""}<span className="text-muted-foreground">{sources}</span></>}
        </p>
      )}
    </div>
  );
  if (!page) return box;
  return (
    <div className="flex">
      <span aria-hidden="true" className="w-12 shrink-0" />
      {box}
    </div>
  );
});
