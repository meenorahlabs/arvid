// The notes sheet's writers and its placing rule, pure. The person's lines stay hers, in her order; every entry another
// writer saved is placed right after the last of her lines (in her order) opened in the entry's own minute or earlier.
import type { LiveNote } from "./liveNotes";
import type { MessageKey } from "@/shell/services";

/** A writer's key; a later writer adds its key here. */
export type SourceKey = "assistant";

export interface SheetEntry {
  source: SourceKey;
  /** `${source}:${n}`, n the entry's place in its file (stable while the file only grows). */
  key: string;
  /** Local time in ms (`Date.getTime()`), null for no time. */
  at: number | null;
  precision: "minute" | "second";
  /** Who wrote it ("Claude", "Codex"); null for the source's own word. */
  name: string | null;
  heading: string | null;
  text: string;
  /** The writer's own "Sources: …" words, plain text. */
  refs: string | null;
  /** The transcript lines the entry rests on. Kept for the later decision marks; set and read by nothing yet. */
  transcript?: number[];
  /** The person dismissed it. Kept for the later decision marks; set and read by nothing yet. */
  dismissed?: boolean;
}

export interface NoteSource {
  key: SourceKey;
  file: string;
  /** The name shown when an entry has none. */
  word: MessageKey;
  /** Picks the entry view; "box" is the only look built. */
  look: "box";
}

// Adding a writer is one more row here (and its key in SourceKey, its reader returning SheetEntry[]); `weave` reads
// only an entry's time, precision and source, so it changes not at all.
export const NOTE_SOURCES: readonly NoteSource[] = [
  { key: "assistant", file: "assistant-notes.txt", word: "capture.sheet.assistant", look: "box" },
];

/** One entry per saved note, in file order. */
export function assistantEntries(notes: readonly LiveNote[], meetingStart: Date | null): SheetEntry[] {
  return notes.map((n, i) => ({
    source: "assistant",
    key: `assistant:${i}`,
    at: noteTime(n, meetingStart),
    precision: "minute",
    name: n.assistant,
    heading: n.heading,
    text: n.text,
    refs: n.sources,
  }));
}

function noteTime(n: LiveNote, start: Date | null): number | null {
  if (!n.time) return null;
  const [hh, mm] = n.time.split(":").map(Number);
  if (n.day) {
    const [y, m, d] = n.day.split("-").map(Number);
    return new Date(y, m - 1, d, hh, mm).getTime();
  }
  if (!start) return null;
  const y = start.getFullYear(), m = start.getMonth(), d = start.getDate();
  const startMinute = start.getHours() * 60 + start.getMinutes();
  return (hh * 60 + mm < startMinute ? new Date(y, m, d + 1, hh, mm) : new Date(y, m, d, hh, mm)).getTime();
}

function cut(ms: number, precision: "minute" | "second"): number {
  const t = new Date(ms);
  if (precision === "minute") t.setSeconds(0, 0); else t.setMilliseconds(0);
  return t.getTime();
}

export function weave<L extends { id: string; at: Date }>(
  lines: readonly L[],
  entries: readonly SheetEntry[],
): { head: SheetEntry[]; after: Record<string, SheetEntry[]> } {
  const order = (s: SourceKey) => {
    const i = NOTE_SOURCES.findIndex((x) => x.key === s);
    return i < 0 ? NOTE_SOURCES.length : i;
  };
  const placed = entries.map((e, i) => {
    const at = e.at;
    let anchor = -1;
    if (at === null) anchor = lines.length - 1;
    else for (let k = lines.length - 1; k >= 0; k--) {
      if (cut(lines[k].at.getTime(), e.precision) <= at) { anchor = k; break; }
    }
    return { e, i, anchor, at, src: order(e.source) };
  });
  placed.sort((a, b) =>
    (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0)
    || (a.at ?? 0) - (b.at ?? 0)
    || a.src - b.src
    || a.i - b.i);
  const head: SheetEntry[] = [];
  const after: Record<string, SheetEntry[]> = {};
  for (const p of placed) {
    if (p.anchor < 0) head.push(p.e);
    else (after[lines[p.anchor].id] ??= []).push(p.e);
  }
  return { head, after };
}
