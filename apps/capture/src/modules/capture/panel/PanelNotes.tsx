// The notes strip of the floating panel — the Notes tab's body, PanelTranscript's
// twin. Read-only by design: it shows the `notes` main put on the wire (the same
// array useNotesSave writes, capped at PANEL_NOTES, newest last). The panel
// appends through `panel:note` and never edits or deletes, so main stays the
// single writer of notes.txt and there is no second caret fighting the main
// window's notes page.

import { useEffect, useRef } from "react";
import type { Translate } from "@/shell/services";
import type { PanelNote } from "@/modules/capture/lib/panelBridge";

function pad(n: number): string {
  return n.toString().padStart(2, "0");
}

/** HH:MM, local time — the same display stamp the main notes page shows in its
 *  margin (the file keeps the full [HH:MM:SS]). */
function stamp(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function PanelNotes({ notes, t }: { notes: PanelNote[]; t: Translate }) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the newest note in view, same as the transcript keeps the newest line.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [notes.length]);

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-2"
    >
      {notes.length === 0 && (
        <p className="font-mono text-[11px] text-muted-foreground/50">
          {t("capture.panel.notesEmpty")}
        </p>
      )}
      {notes.map((note) => (
        <div key={note.id} className="flex gap-2 font-mono text-[11px] leading-snug">
          <span className="shrink-0 tabular-nums text-muted-foreground/45">
            {stamp(note.at)}
          </span>
          <span className="min-w-0 whitespace-pre-wrap break-words text-foreground">
            {note.text}
          </span>
        </div>
      ))}
    </div>
  );
}
