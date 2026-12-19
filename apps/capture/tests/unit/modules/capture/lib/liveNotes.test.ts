// The reader of a meeting's assistant notes (lib/liveNotes.ts): it turns the text Rust's `assistant_notes_read`
// answers into entries for the "Assistant notes" tab. The door writes each note as a first line
// `HH:MM · <assistant> · <heading>` or `HH:MM · <heading>` (the day first, `YYYY-MM-DD HH:MM`, for a meeting that is
// not running), the text's lines, an optional last line `Sources: …`, then a line with nothing on it. An entry starts
// at the file's first line or after such a line; the assistant is exactly Claude or Codex, and the rest, joined again
// with " · ", is the heading. A part that does not match (a hand edit) is one entry with no time and no heading, its
// lines as text. The reader only splits text: nothing in it is markup or a link.
import { describe, expect, it } from "vitest";
import { readLiveNotes, type LiveNote } from "@/modules/capture/lib/liveNotes";

const note = (over: Partial<LiveNote>): LiveNote =>
  ({ day: null, time: null, assistant: null, heading: null, text: "", sources: null, ...over });

describe("readLiveNotes", () => {
  it("reads a note with its assistant, its text and its sources", () => {
    expect(readLiveNotes("10:14 · Claude · Price agreed\nFjordlys pays 4 200 kr a month from January, two-year term.\nSources: transcript 10:12\n\n"))
      .toEqual([note({ time: "10:14", assistant: "Claude", heading: "Price agreed",
        text: "Fjordlys pays 4 200 kr a month from January, two-year term.", sources: "transcript 10:12" })]);
  });

  it("reads a note without an assistant and without sources, with its text lines in order", () => {
    expect(readLiveNotes("10:20 · Next meeting\nThursday 10:00.\nKari books the room.\n\n"))
      .toEqual([note({ time: "10:20", heading: "Next meeting", text: "Thursday 10:00.\nKari books the room." })]);
  });

  it("names Codex too, and only Claude or Codex exactly; a heading may itself hold \" · \"", () => {
    const got = readLiveNotes([
      "10:01 · Codex · Plan · step two", "Text.", "",
      "10:02 · claude · Lower case", "Text.", "",
      "10:03 · Claude Code · Not a name", "Text.", "",
      "10:04 · Claude", "Only a heading.", "", ""].join("\n"));
    expect(got.map((n) => [n.assistant, n.heading])).toEqual([
      ["Codex", "Plan · step two"],
      [null, "claude · Lower case"],
      [null, "Claude Code · Not a name"],
      [null, "Claude"],
    ]);
  });

  it("reads the day form a note asked for after the meeting gets", () => {
    expect(readLiveNotes("2026-12-17 11:05 · Claude · Summary\nThree points.\n\n"))
      .toEqual([note({ day: "2026-12-17", time: "11:05", assistant: "Claude", heading: "Summary", text: "Three points." })]);
  });

  it("splits entries at every line with nothing on it, however many, and keeps them oldest first", () => {
    const got = readLiveNotes("10:14 · Claude · One\nA.\n\n\n\n10:20 · Two\nB.\n\n10:31 · Codex · Three\nC.\n\n");
    expect(got.map((n) => n.heading)).toEqual(["One", "Two", "Three"]);
  });

  it("reads line ends written as CRLF the same", () => {
    expect(readLiveNotes("10:14 · Claude · One\r\nA.\r\nSources: x\r\n\r\n10:20 · Two\r\nB.\r\n\r\n")).toEqual([
      note({ time: "10:14", assistant: "Claude", heading: "One", text: "A.", sources: "x" }),
      note({ time: "10:20", heading: "Two", text: "B." }),
    ]);
  });

  it("an empty file, or one of empty lines only, holds no note", () => {
    for (const file of ["", "\n", "\n\n\n", "\r\n\r\n"]) expect(readLiveNotes(file), JSON.stringify(file)).toEqual([]);
  });

  it("a part someone edited by hand is one note with no time and no heading, every line of it as text", () => {
    expect(readLiveNotes("Remember the contract\nSources: my head\n\n10:14 · Claude · One\nA.\n\n1014 · Not a time\nB.\n\n")).toEqual([
      note({ text: "Remember the contract\nSources: my head" }),
      note({ time: "10:14", assistant: "Claude", heading: "One", text: "A." }),
      note({ text: "1014 · Not a time\nB." }),
    ]);
  });

  it("a note of a heading alone has no text; a Sources line right under the heading is its sources", () => {
    expect(readLiveNotes("10:14 · Claude · Only a heading\n\n10:15 · Two\nSources: a, b\n\n")).toEqual([
      note({ time: "10:14", assistant: "Claude", heading: "Only a heading" }),
      note({ time: "10:15", heading: "Two", sources: "a, b" }),
    ]);
  });

  it("markup and addresses stay text: a tag, a script and two kinds of address come back exactly as written", () => {
    expect(readLiveNotes("10:14 · Claude · <b>Bold</b>\n<script>alert(1)</script>\nSources: javascript:alert(1), https://example.test/a?b=1\n\n"))
      .toEqual([note({ time: "10:14", assistant: "Claude", heading: "<b>Bold</b>", text: "<script>alert(1)</script>",
        sources: "javascript:alert(1), https://example.test/a?b=1" })]);
  });

  it("a 300-character source without a space is kept whole", () => {
    const long = `https://example.test/${"x".repeat(279)}`;
    expect(long).toHaveLength(300);
    expect(readLiveNotes(`10:14 · Claude · Long\nText.\nSources: ${long}\n\n`)[0].sources).toBe(long);
  });
});
