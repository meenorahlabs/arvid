import { describe, it, expect } from "vitest";
import { formatNoteLine, serializeNotes, parseNotesFile } from "@arvid/core/lib/transcript";

describe("formatNoteLine", () => {
  it("formats a timestamped line, no speaker prefix", () => {
    const at = new Date(2026, 5, 24, 16, 14, 43); // local 16:14:43
    expect(formatNoteLine("call Hans at Acme", at)).toBe("[16:14:43] call Hans at Acme\n");
  });
  it("trims surrounding whitespace", () => {
    const at = new Date(2026, 5, 24, 9, 5, 2);
    expect(formatNoteLine("  spaced  ", at)).toBe("[09:05:02] spaced\n");
  });
});

// serializeNotes renders the WHOLE notes body from the block array. The
// on-disk format is byte-identical to the old append-per-line writer — this is
// what keeps notes.txt inside meeting-sync's NAME_RE whitelist and readable by
// everything downstream.
describe("serializeNotes", () => {
  it("concatenates one formatNoteLine per entry, in array order", () => {
    const body = serializeNotes([
      { at: new Date(2026, 5, 24, 16, 15, 0), text: "one" },
      { at: new Date(2026, 5, 24, 16, 16, 0), text: "two" },
    ]);
    expect(body).toBe("[16:15:00] one\n[16:16:00] two\n");
  });

  it("skips whitespace-only entries without disturbing the rest", () => {
    const body = serializeNotes([
      { at: new Date(2026, 5, 24, 16, 15, 0), text: "one" },
      { at: new Date(2026, 5, 24, 16, 15, 30), text: "   " },
      { at: new Date(2026, 5, 24, 16, 16, 0), text: "two" },
    ]);
    expect(body).toBe("[16:15:00] one\n[16:16:00] two\n");
  });

  it("returns '' for an empty array — the never-empty guard keys on this", () => {
    expect(serializeNotes([])).toBe("");
  });

  it("returns '' when every entry is blank", () => {
    expect(serializeNotes([
      { at: new Date(2026, 5, 24, 16, 15, 0), text: "" },
      { at: new Date(2026, 5, 24, 16, 16, 0), text: "  \t " },
    ])).toBe("");
  });
});

// parseNotesFile is the pure inverse of serializeNotes — used both to adopt a
// holding-file draft into React state at launch and (in tests) to prove the
// round trip. The date component isn't in the on-disk format, so callers
// supply `day`; the stamp's job is intra-meeting ordering, not date recovery.
describe("parseNotesFile", () => {
  const day = new Date(2026, 5, 24);

  it("round-trips serializeNotes output exactly", () => {
    const original = [
      { at: new Date(2026, 5, 24, 16, 15, 0), text: "one" },
      { at: new Date(2026, 5, 24, 16, 16, 30), text: "two" },
    ];
    const body = serializeNotes(original);
    expect(parseNotesFile(body, day)).toEqual(original);
  });

  it("tolerates a trailing newline", () => {
    expect(parseNotesFile("[16:15:00] one\n", day)).toEqual([
      { at: new Date(2026, 5, 24, 16, 15, 0), text: "one" },
    ]);
  });

  it("tolerates no trailing newline at all", () => {
    expect(parseNotesFile("[16:15:00] one", day)).toEqual([
      { at: new Date(2026, 5, 24, 16, 15, 0), text: "one" },
    ]);
  });

  it("folds continuation lines into the previous entry (multi-line safety)", () => {
    const parsed = parseNotesFile(
      "[16:15:00] one\nsecond line\n[16:16:00] two\n", day,
    );
    expect(parsed).toEqual([
      { at: new Date(2026, 5, 24, 16, 15, 0), text: "one\nsecond line" },
      { at: new Date(2026, 5, 24, 16, 16, 0), text: "two" },
    ]);
  });

  it("drops leading garbage before the first stamp", () => {
    const parsed = parseNotesFile(
      "stray line before any stamp\n[16:15:00] one\n", day,
    );
    expect(parsed).toEqual([{ at: new Date(2026, 5, 24, 16, 15, 0), text: "one" }]);
  });

  it("returns [] for empty input", () => {
    expect(parseNotesFile("", day)).toEqual([]);
  });

  it("returns [] for garbage input with no timestamp lines at all", () => {
    expect(parseNotesFile("hello\nworld\n", day)).toEqual([]);
  });
});
