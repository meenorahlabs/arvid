// The meeting's running credit figure and how it is written. The figure is the
// creation answer's `left`, less `minute` for each whole minute the meeting has
// run (the count today's minutes line uses), less `photo` for each photo the
// meeting's photos left went down by, plus `photo` for each photo a raise
// added, plus the shift a refusal at the limit set; never below −limit.
// Numbers are written in the locale's grouping (en "2,170", nb "2 170") with
// "−" (U+2212) for a minus.
import { describe, expect, it } from "vitest";
import { NEAR_LIMIT, creditsFigure, formatCredits, nearLimit } from "@/modules/capture/lib/credits";

const AT = Date.UTC(2026, 10, 26, 9, 0, 0);
const MIN = 60_000;
const C = { left: 2170, minute: 10, photo: 10, limit: 600, photosAtStart: 277, photosSeen: 277, shift: 0 };

describe("creditsFigure", () => {
  const ROWS: Array<[string, Partial<typeof C>, number, number]> = [
    ["at the start", {}, 0, 2170],
    ["59.999 s in: no whole minute yet", {}, MIN - 1, 2170],
    ["one minute in", {}, MIN, 2160],
    ["61 minutes 59 s in", {}, 61 * MIN + 59_000, 1560],
    ["three photos taken", { photosSeen: 274 }, 0, 2140],
    ["three photos and two minutes", { photosSeen: 274 }, 2 * MIN, 2120],
    ["two photos, then a pack's raise of 200 photos", { photosSeen: 475 }, 0, 4150],
    ["other rates: 7 a minute, 3 a photo", { minute: 7, photo: 3, photosSeen: 270 }, 5 * MIN, 2114],
    ["below 0", { left: 10 }, 13 * MIN, -120],
    ["exactly −limit", { left: 10 }, 61 * MIN, -600],
    ["never below −limit: minutes", { left: 10 }, 90 * MIN, -600],
    ["never below −limit: photos", { left: 10, photosSeen: 0 }, 0, -600],
    ["a never-paid account (limit 0) stops at 0, never −0", { left: 10, limit: 0 }, 5 * MIN, 0],
    ["a start below 0", { left: -120 }, 0, -120],
    ["after a refusal at the limit (shift −595)", { left: 25, photosAtStart: 62, photosSeen: 61, shift: -595 }, 2 * MIN, -600],
    ["a raise of 199 photos after that refusal", { left: 25, photosAtStart: 62, photosSeen: 260, shift: -595 }, 2 * MIN, 1390],
    ["the clock set back: no minute is taken", {}, -5 * MIN, 2170],
  ];
  for (const [name, change, elapsed, want] of ROWS) {
    it(`${name} → ${want}`, () => {
      expect(creditsFigure({ ...C, ...change }, AT, AT + elapsed)).toBe(want);
    });
  }
});

describe("nearLimit: within NEAR_LIMIT credits of −limit", () => {
  it("NEAR_LIMIT is 100", () => { expect(NEAR_LIMIT).toBe(100); });
  const ROWS: Array<[number, number, boolean]> = [
    [-499, 600, false], [-500, 600, true], [-520, 600, true], [-600, 600, true],
    [-120, 600, false], [0, 600, false], [-1, 50, true], [-50, 50, true], [100, 0, true], [101, 0, false],
  ];
  for (const [figure, limit, want] of ROWS) {
    it(`${figure} with limit ${limit} → ${want}`, () => { expect(nearLimit(figure, limit)).toBe(want); });
  }
});

describe("formatCredits", () => {
  const ROWS: Array<[number, string, string]> = [
    [2170, "en", "2,170"],
    [2170, "nb", "2 170"],
    [999, "en", "999"],
    [0, "en", "0"],
    [1, "nb", "1"],
    [-120, "en", "−120"],
    [-120, "nb", "−120"],
    [-600, "en", "−600"],
    [-100_000, "en", "−100,000"],
    [-100_000, "nb", "−100 000"],
    [1_000_000_000, "en", "1,000,000,000"],
  ];
  for (const [n, locale, want] of ROWS) {
    it(`${n} in ${locale} → ${JSON.stringify(want)}`, () => { expect(formatCredits(n, locale)).toBe(want); });
  }
  it("never writes a hyphen for a minus", () => {
    expect(formatCredits(-1, "en")).not.toContain("-");
    expect(formatCredits(-1, "nb")).not.toContain("-");
  });
});
