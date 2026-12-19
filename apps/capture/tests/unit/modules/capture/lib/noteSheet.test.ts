// The notes sheet's writers and its placing rule (lib/noteSheet.ts), pure. The person's lines stay hers, in her order,
// never moved; every entry another writer saved is placed right after the last of her lines (in her order) opened in
// the entry's own minute or earlier, a line's time being when it was opened. Entries placed after the same line go by
// time, then by the list of writers, then by their order in their file; an entry with no time goes after the last line.
// The assistants are the one writer today: each saved note becomes one entry on the meeting's start day (the next
// calendar day for a time earlier than the start's minute) unless the note names its day. A second writer is one more
// row in the list; the placing rule reads only an entry's time, precision and source.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NOTE_SOURCES, assistantEntries, weave, type SheetEntry, type SourceKey } from "@/modules/capture/lib/noteSheet";
import type { LiveNote } from "@/modules/capture/lib/liveNotes";
import { makeT } from "@/shell/services";

const at = (day: number, h: number, m: number, s = 0) => new Date(2026, 11, day, h, m, s);
const line = (id: string, h: number, m: number, s = 0, text = id) => ({ id, at: at(17, h, m, s), text });
function entry(n: number, h: number | null, m = 0, over: Partial<SheetEntry> = {}): SheetEntry {
  return {
    source: "assistant", key: `assistant:${n}`, at: h === null ? null : at(17, h, m).getTime(), precision: "minute",
    name: "Claude", heading: `Note ${n}`, text: `Text ${n}`, refs: null, ...over,
  };
}
/** A writer that exists only in this file: a second source needs no change in weave. */
const OTHER = "decision" as SourceKey;
/** The page from top to bottom: the entries before the first line, then each line and the entries placed after it.
 *  Every entry must be placed exactly once. */
function page(lines: readonly { id: string; at: Date }[], entries: readonly SheetEntry[]): string[] {
  const { head, after } = weave(lines, entries);
  const out = [...head.map((e) => e.key), ...lines.flatMap((l) => [l.id, ...(after[l.id] ?? []).map((e) => e.key)])];
  expect(out.filter((k) => entries.some((e) => e.key === k)).sort()).toEqual(entries.map((e) => e.key).sort());
  return out;
}

describe("the list of writers", () => {
  it("holds one writer today, the assistants: their own file, the word shown when a note has no name, and the box", () => {
    expect(NOTE_SOURCES).toEqual([{ key: "assistant", file: "assistant-notes.txt", word: "capture.sheet.assistant", look: "box" }]);
    expect([makeT("en")(NOTE_SOURCES[0].word), makeT("nb")(NOTE_SOURCES[0].word)]).toEqual(["Assistant", "Assistent"]);
  });

  it("no two writers share a key or a file, and no writer's file is the person's notes.txt, the one file anyone edits", () => {
    const files = NOTE_SOURCES.map((s) => s.file.toLowerCase());
    expect(new Set(files).size).toBe(files.length);
    expect(new Set(NOTE_SOURCES.map((s) => s.key)).size).toBe(NOTE_SOURCES.length);
    expect(files.filter((f) => f === "notes.txt" || f.endsWith("/notes.txt"))).toEqual([]);
  });
});

describe("assistantEntries: each saved note becomes one entry", () => {
  const PRICE: LiveNote = {
    day: null, time: "10:06", assistant: "Claude", heading: "Research: prices for a two-year term",
    text: "Two similar suppliers charge 3 900–4 600 kr a month.\nBoth add a start fee.", sources: "the two suppliers' price pages",
  };
  const LETTER: LiveNote = { day: null, time: "10:12", assistant: "Codex", heading: "Draft: customer letter opening", text: "Dear Fjordlys,", sources: null };
  const BARE: LiveNote = { day: null, time: "10:14", assistant: null, heading: "Next meeting", text: "Thursday 10:00.", sources: null };
  const HAND: LiveNote = { day: null, time: null, assistant: null, heading: null, text: "Remember the contract", sources: null };

  it("in file order, keyed by its place in the file, its time to the minute on the start's day, its writer's name, heading, text and sources", () => {
    expect(assistantEntries([PRICE, LETTER, BARE], at(17, 10, 0))).toEqual([
      {
        source: "assistant", key: "assistant:0", at: at(17, 10, 6).getTime(), precision: "minute", name: "Claude",
        heading: "Research: prices for a two-year term", text: "Two similar suppliers charge 3 900–4 600 kr a month.\nBoth add a start fee.",
        refs: "the two suppliers' price pages",
      },
      { source: "assistant", key: "assistant:1", at: at(17, 10, 12).getTime(), precision: "minute", name: "Codex", heading: "Draft: customer letter opening", text: "Dear Fjordlys,", refs: null },
      { source: "assistant", key: "assistant:2", at: at(17, 10, 14).getTime(), precision: "minute", name: null, heading: "Next meeting", text: "Thursday 10:00.", refs: null },
    ]);
  });

  it("sets neither of the two fields kept for later writers", () => {
    for (const e of assistantEntries([PRICE, HAND], at(17, 10, 0))) {
      expect(Object.keys(e).sort()).toEqual(["at", "heading", "key", "name", "precision", "refs", "source", "text"]);
    }
  });

  it("a hand-edited part of the file is an entry with no time, no name and no heading", () => {
    expect(assistantEntries([HAND], at(17, 10, 0))).toEqual([
      { source: "assistant", key: "assistant:0", at: null, precision: "minute", name: null, heading: null, text: "Remember the contract", refs: null },
    ]);
  });

  it("a note that names its day (saved while its meeting was not the running one) is on that day", () => {
    expect(assistantEntries([{ ...PRICE, day: "2026-12-18", time: "09:15" }], at(17, 10, 0))[0].at).toBe(at(18, 9, 15).getTime());
  });

  it("a note without a day whose time is earlier than the start's minute is on the next calendar day: started 23:40, a note at 00:10", () => {
    expect(assistantEntries([{ ...PRICE, time: "00:10" }], at(17, 23, 40))[0].at).toBe(at(18, 0, 10).getTime());
    expect(assistantEntries([{ ...PRICE, time: "23:41" }], at(17, 23, 40))[0].at).toBe(at(17, 23, 41).getTime());
  });

  it("a note in the start's own minute is the same day: started 10:06:40, a note written 10:06", () => {
    expect(assistantEntries([PRICE], at(17, 10, 6, 40))[0].at).toBe(at(17, 10, 6).getTime());
  });

  it("with no start known, a note without a day has no time; one with a day keeps it", () => {
    expect(assistantEntries([PRICE, { ...PRICE, day: "2026-12-18" }], null).map((e) => e.at)).toEqual([null, at(18, 10, 6).getTime()]);
  });
});

describe("weave: where each entry goes; the person's lines never move", () => {
  it("right after the last line opened in the entry's minute or earlier: 10:02, 10:04, a note at 10:06, then 10:07", () => {
    expect(page([line("a", 10, 2), line("b", 10, 4), line("c", 10, 7)], [entry(0, 10, 6)])).toEqual(["a", "b", "assistant:0", "c"]);
  });

  it("no line that early: before the first line", () => {
    expect(page([line("a", 10, 7), line("b", 10, 9)], [entry(0, 10, 6)])).toEqual(["assistant:0", "a", "b"]);
  });

  it("no lines at all: every entry comes first, by time, the ones with no time last", () => {
    const { head, after } = weave([], [entry(0, 10, 7), entry(1, null), entry(2, 10, 6)]);
    expect(head.map((e) => e.key)).toEqual(["assistant:2", "assistant:0", "assistant:1"]);
    expect(Object.values(after).flat()).toEqual([]);
  });

  it("several entries after one line: by time, then by the list of writers, then by their order in their file", () => {
    const entries = [entry(0, 10, 6), { ...entry(0, 10, 5), source: OTHER, key: "decision:0" }, entry(1, 10, 5), entry(2, 10, 6)];
    expect(page([line("a", 10, 4), line("b", 10, 30)], entries)).toEqual(["a", "assistant:1", "decision:0", "assistant:0", "assistant:2", "b"]);
  });

  it("an entry with no time goes after the last line, in file order", () => {
    expect(page([line("a", 10, 4), line("b", 10, 7)], [entry(0, null), entry(1, 10, 5), entry(2, null)]))
      .toEqual(["a", "assistant:1", "b", "assistant:0", "assistant:2"]);
  });

  it("an entry on a later day (a note saved after the meeting) goes after the last line", () => {
    expect(page([line("a", 10, 4), line("b", 23, 59)], [{ ...entry(0, null), at: at(18, 9, 15).getTime() }])).toEqual(["a", "b", "assistant:0"]);
  });

  it("a line inserted later keeps its place and its own time: Enter at 10:20 on the 10:04 line shows the new line under the 10:06 box, and the 10:07 line stays", () => {
    expect(page([line("x", 10, 4), line("new", 10, 20), line("y", 10, 7)], [entry(0, 10, 6)])).toEqual(["x", "assistant:0", "new", "y"]);
    // A note at 10:25 goes after the last line in her order (10:07), not under the line with the latest time (10:20).
    expect(page([line("x", 10, 4), line("new", 10, 20), line("y", 10, 7)], [entry(1, 10, 25)])).toEqual(["x", "new", "y", "assistant:1"]);
  });

  it("a line inserted far up with a late time pulls no box towards it", () => {
    expect(page([line("a", 10, 2), line("late", 10, 20), line("b", 10, 4), line("c", 10, 8)], [entry(0, 10, 6)]))
      .toEqual(["a", "late", "b", "assistant:0", "c"]);
  });

  it("a new line in the same minute as an entry: the entry moves to after it, because the same minute counts as earlier", () => {
    const before = [line("a", 10, 4), line("s", 10, 6, 10)];
    expect(page(before, [entry(0, 10, 6)])).toEqual(["a", "s", "assistant:0"]);
    expect(page([...before, line("t", 10, 6, 50)], [entry(0, 10, 6)])).toEqual(["a", "s", "t", "assistant:0"]);
  });

  it("a line counts from when it was opened, whatever is typed in it later, and an empty line counts too", () => {
    expect(page([line("opened", 10, 5, 0, "Price still open"), line("next", 10, 9)], [entry(0, 10, 6)])).toEqual(["opened", "assistant:0", "next"]);
    expect(page([line("a", 10, 4), line("empty", 10, 5, 0, ""), line("b", 10, 9)], [entry(0, 10, 6)])).toEqual(["a", "empty", "assistant:0", "b"]);
  });

  it("when the line an entry sits after is deleted, the entry goes to the next earlier line", () => {
    const lines = [line("a", 10, 4), line("b", 10, 5), line("c", 10, 7)];
    expect(page(lines, [entry(0, 10, 6)])).toEqual(["a", "b", "assistant:0", "c"]);
    expect(page(lines.filter((l) => l.id !== "b"), [entry(0, 10, 6)])).toEqual(["a", "assistant:0", "c"]);
  });

  it("an entry with seconds is compared at the second", () => {
    const sharp: SheetEntry = { ...entry(0, null), at: at(17, 10, 6, 30).getTime(), precision: "second" };
    expect(page([line("a", 10, 6, 10), line("b", 10, 6, 50)], [sharp])).toEqual(["a", "assistant:0", "b"]);
  });

  it("a second writer needs no change: an entry of a writer that exists only in this test is placed by its time like an assistant's", () => {
    const other: SheetEntry = { ...entry(0, 10, 6), source: OTHER, key: "decision:0", name: null };
    expect(page([line("a", 10, 4), line("b", 10, 7)], [other])).toEqual(["a", "decision:0", "b"]);
  });

  it("reads only an entry's time, precision and source, hands back the same entry objects, and changes neither list", () => {
    const read = new Set<string>();
    const watched = [entry(0, 10, 6), entry(1, 10, 3)].map((e) => new Proxy(e, {
      get(target, prop, receiver) {
        if (typeof prop === "string") read.add(prop);
        return Reflect.get(target, prop, receiver);
      },
    }));
    const lines = Object.freeze([line("a", 10, 2), line("b", 10, 4)]);
    const { head, after } = weave(lines, Object.freeze([...watched]));
    expect([...read].filter((p) => !["at", "precision", "source"].includes(p))).toEqual([]);
    expect(head).toEqual([]);
    expect(after.a[0]).toBe(watched[1]);
    expect(after.b[0]).toBe(watched[0]);
  });
});

describe("the next day is a calendar day, not 24 hours (Europe/Oslo, the night the clocks go forward)", () => {
  // Pinned to one zone with a clock change, the way trace.test.tsx pins it: in a zone without one a calendar day and
  // 24 hours give the same answer, so the 24-hour mistake would pass. On 29 March 2026 Oslo's clocks go from 02:00 to
  // 03:00. Node reads TZ again when it is set; the ISO line proves the zone took effect. Every Date here is built inside
  // the test, after the zone is set, and the zone is put back after.
  const savedTz = process.env.TZ;
  beforeAll(() => { process.env.TZ = "Europe/Oslo"; });
  afterAll(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

  it("started 28 March 23:50, a note written 03:10 is 29 March 03:10 and sits between the 23:59 line and the 03:30 line", () => {
    const tenPast = new Date(2026, 2, 29, 3, 10);
    expect(tenPast.toISOString()).toBe("2026-03-29T01:10:00.000Z");
    const [e] = assistantEntries([{ day: null, time: "03:10", assistant: "Claude", heading: "Late", text: "x", sources: null }], new Date(2026, 2, 28, 23, 50));
    expect(e.at).toBe(tenPast.getTime());
    const lines = [{ id: "late", at: new Date(2026, 2, 28, 23, 59) }, { id: "early", at: new Date(2026, 2, 29, 3, 30) }];
    expect(page(lines, [e])).toEqual(["late", "assistant:0", "early"]);
  });
});
