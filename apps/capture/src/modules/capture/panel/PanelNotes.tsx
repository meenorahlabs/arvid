// The notes strip of the floating panel — the Notes tab's body, PanelTranscript's
// twin. Read-only by design: it shows the `notes` main put on the wire (the same
// array useNotesSave writes, capped at PANEL_NOTES, newest last) and, woven in by
// the same rule as the main window's notes page, the `sheet` entries of every
// other writer. The panel appends through `panel:note` and never edits or deletes,
// so main stays the single writer of notes.txt and there is no second caret
// fighting the main window's notes page. It says nothing aloud and asks for no
// keyboard.

import { Fragment, useEffect, useMemo, useRef } from "react";
import type { Translate } from "@/shell/services";
import type { PanelNote } from "@/modules/capture/lib/panelBridge";
import { weave, type SheetEntry } from "@/modules/capture/lib/noteSheet";
import { SheetEntryView, useArrivals } from "@/modules/capture/views/sheet-entry";

function pad(n: number): string {
  return n.toString().padStart(2, "0");
}

/** HH:MM, local time — the same display stamp the main notes page shows in its
 *  margin (the file keeps the full [HH:MM:SS]). */
function stamp(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function PanelNotes({
  notes, sheet, meeting, t,
}: {
  notes: PanelNote[];
  /** The entries main sent (the last 20 in the sheet's order); null or absent: none. */
  sheet?: SheetEntry[] | null;
  /** The meeting's start; a new meeting starts the arrival marks afresh. */
  meeting?: string | null;
  t: Translate;
}) {
  return <PanelList key={meeting ?? ""} notes={notes} sheet={sheet ?? null} t={t} />;
}

function PanelList({ notes, sheet, t }: { notes: PanelNote[]; sheet: SheetEntry[] | null; t: Translate }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const arrivals = useArrivals(sheet);
  const woven = useMemo(
    () => weave(notes.map((n) => ({ id: n.id, at: new Date(n.at) })), sheet ?? []),
    [notes, sheet],
  );

  // Keep the newest in view, same as the transcript keeps the newest line: when a line comes or an entry comes that
  // the last list did not hold; not when entries only go (the cut) or move.
  const seen = useRef<{ count: number; keys: Set<string> } | null>(null);
  useEffect(() => {
    const keys = new Set((sheet ?? []).map((e) => e.key));
    const before = seen.current;
    seen.current = { count: notes.length, keys };
    const grew = before === null || before.count !== notes.length || [...keys].some((k) => !before.keys.has(k));
    const el = scrollRef.current;
    if (grew && el) el.scrollTop = el.scrollHeight;
  }, [notes.length, sheet]);

  const view = (e: SheetEntry) => (
    <SheetEntryView key={e.key} entry={e} size="panel" arrived={arrivals.get(e.key) ?? null} t={t} />
  );

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-2"
    >
      {notes.length === 0 && woven.head.length === 0 && (
        <p className="text-xs text-muted-foreground/50">
          {t("capture.panel.notesEmpty")}
        </p>
      )}
      {woven.head.map(view)}
      {notes.map((note) => (
        <Fragment key={note.id}>
          <div className="flex gap-2 text-xs leading-snug">
            <span className="shrink-0 tabular-nums text-muted-foreground/45">
              {stamp(note.at)}
            </span>
            <span className="min-w-0 whitespace-pre-wrap break-words text-foreground">
              {note.text}
            </span>
          </div>
          {(woven.after[note.id] ?? []).map(view)}
        </Fragment>
      ))}
    </div>
  );
}
