// A photo refused at a photo limit, as visual.txt records it: "(not added — no
// credits left)" when the account's credits or photos ran out, "(not added —
// photo limit reached)" for the hour's, the meeting's and the trial's limits.
// Any other failure is still "(no description — failed)"; meeting.json keeps
// failure "failed" and never the limit; the meetings page reads the new line
// with its time and name like any other.
import { describe, expect, it } from "vitest";
import { formatVisualLine, serializeVisuals, visualsProvenance, type PhotoLimit, type VisualEntry } from "@/modules/capture/lib/visualContext";
import { parseVisualLine } from "@/modules/meetings/lib/visualLine";

const AT = new Date(2026, 11, 1, 9, 8, 33);
const entry = (over: Partial<VisualEntry> = {}): VisualEntry => ({
  id: "v3", file: "photo_03.png", takenAt: AT, source: "paste", status: "failed", failure: "failed", ...over,
});
const NO_CREDITS = "[09:08:33] photo_03.png: (not added — no credits left)\n";
const LIMIT = "[09:08:33] photo_03.png: (not added — photo limit reached)\n";

describe("visual.txt: a photo refused at a limit", () => {
  const ROWS: Array<[PhotoLimit, string]> = [
    [{ kind: "credits", limit: 0 }, NO_CREDITS],
    [{ kind: "credits", limit: 600 }, NO_CREDITS],
    [{ kind: "photos" }, NO_CREDITS],
    [{ kind: "hour", minutes: 25 }, LIMIT],
    [{ kind: "meeting" }, LIMIT],
    [{ kind: "trial", limit: 20 }, LIMIT],
  ];
  for (const [photoLimit, line] of ROWS) {
    it(`${JSON.stringify(photoLimit)} → ${line.trim()}`, () => {
      expect(formatVisualLine(entry({ photoLimit }))).toBe(line);
    });
  }

  it("a failure with no limit is still 'no description — failed'; unavailable and pending are today's", () => {
    expect(formatVisualLine(entry())).toBe("[09:08:33] photo_03.png: (no description — failed)\n");
    expect(formatVisualLine(entry({ failure: "unavailable" }))).toBe("[09:08:33] photo_03.png: (no description — unavailable)\n");
    expect(formatVisualLine(entry({ status: "pending", failure: undefined }))).toBe("[09:08:33] photo_03.png: (description pending)\n");
  });

  it("a described photo with a limit left on it reads its description", () => {
    expect(formatVisualLine(entry({ status: "described", failure: undefined, text: "A whiteboard.", photoLimit: { kind: "credits", limit: 0 } })))
      .toBe("[09:08:33] photo_03.png: A whiteboard.\n");
  });

  it("the file between two others: each line its own, in order", () => {
    const body = serializeVisuals([
      entry({ id: "v2", file: "photo_02.png", status: "described", failure: undefined, text: "A slide." }),
      entry({ photoLimit: { kind: "credits", limit: 0 } }),
      entry({ id: "v4", file: "photo_04.png" }),
    ]);
    expect(body).toBe(
      "[09:08:33] photo_02.png: A slide.\n" + NO_CREDITS + "[09:08:33] photo_04.png: (no description — failed)\n",
    );
  });

  it("meeting.json keeps failure 'failed' and never the limit", () => {
    const e = entry({ photoLimit: { kind: "credits", limit: 0 } });
    expect(visualsProvenance([e])).toEqual([
      { file: "photo_03.png", takenAt: AT.toISOString(), source: "paste", status: "failed", failure: "failed" },
    ]);
  });

  it("the meetings page reads the new line with its time and name", () => {
    expect(parseVisualLine(NO_CREDITS.trimEnd())).toEqual({
      time: "09:08:33", name: "photo_03.png", lead: "(not added — no credits left)", text: [], look: null,
    });
    expect(parseVisualLine(LIMIT.trimEnd()).lead).toBe("(not added — photo limit reached)");
  });
});
