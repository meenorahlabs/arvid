// The minutes a credits figure stands for: the credits divided by the
// minute's rate (the creation answer's `minute`, never a fixed 10), rounded
// down, toward minus infinity below 0 too. The meeting line shows them only
// as help after the credits ("about 217 min", at one minute's worth or
// more); "more" is the minutes left before the minus limit ("recording goes
// on for up to 48 min more"). No minutes-over figure is shown, so the helper
// has none.
import { describe, expect, it } from "vitest";
import * as credits from "@/modules/capture/lib/credits";
import { minutesMore, minutesShown } from "@/modules/capture/lib/credits";

describe("minutesShown: floor(credits ÷ rate)", () => {
  // At one minute's worth or more these are the help's minutes; the account
  // pages' help rounds the same way (the shared cases).
  const ROWS: Array<[credits: number, rate: number, want: number]> = [
    [1750, 10, 175],
    [1755, 10, 175],
    [1759, 10, 175],
    [1760, 10, 176],
    [1749, 10, 174],
    [10, 10, 1],
    [9, 10, 0],
    [5, 10, 0],
    [1, 10, 0],
    [0, 10, 0],
    [-1, 10, -1],
    [-5, 10, -1],
    [-10, 10, -1],
    [-11, 10, -2],
    [-120, 10, -12],
    [-125, 10, -13],
    [-600, 10, -60],
    [600, 10, 60],
    [2000, 10, 200],
    [1_000_000, 10, 100_000],
    [1750, 12, 145],
    [-125, 12, -11],
    [600, 12, 50],
    [30, 12, 2],
    [-30, 12, -3],
    [-35, 12, -3],
    [2114, 7, 302],
    [7, 1, 7],
    [1000, 1000, 1],
    [999, 1000, 0],
  ];
  for (const [credits, rate, want] of ROWS) {
    it(`${credits} credits at ${rate} a minute → ${want}`, () => {
      expect(minutesShown(credits, rate)).toBe(want);
    });
  }
});

describe("minutesOver is gone: the line shows no minutes over", () => {
  it("lib/credits.ts no longer exports it", () => {
    expect("minutesOver" in credits).toBe(false);
  });
});

describe("minutesMore: floor((credits + limit) ÷ rate), the minutes before the limit", () => {
  const ROWS: Array<[credits: number, limit: number, rate: number, want: number]> = [
    [-125, 600, 10, 47],
    [-120, 600, 10, 48],
    [-590, 600, 10, 1],
    [-591, 600, 10, 0],
    [-595, 600, 10, 0],
    [-600, 600, 10, 0],
    [0, 600, 10, 60],
    [5, 600, 10, 60],
    [9, 0, 10, 0],
    [5, 0, 10, 0],
    [1750, 600, 10, 235],
    [-30, 600, 12, 47],
  ];
  for (const [credits, limit, rate, want] of ROWS) {
    it(`${credits} credits, limit ${limit}, at ${rate} a minute → ${want} more`, () => {
      expect(minutesMore(credits, limit, rate)).toBe(want);
    });
  }
});

describe("never −0", () => {
  it("0, a part of a minute and the limit itself answer a plain 0", () => {
    expect(Object.is(minutesShown(0, 10), 0)).toBe(true);
    expect(Object.is(minutesShown(5, 10), 0)).toBe(true);
    expect(Object.is(minutesMore(-600, 600, 10), 0)).toBe(true);
    expect(Object.is(minutesMore(-595, 600, 10), 0)).toBe(true);
  });
});

describe("minutesMore: never below 0, past the limit too", () => {
  it("credits below −limit answer a plain 0", () => {
    expect(Object.is(minutesMore(-601, 600, 10), 0)).toBe(true);
    expect(Object.is(minutesMore(-700, 600, 10), 0)).toBe(true);
    expect(Object.is(minutesMore(-11, 0, 10), 0)).toBe(true);
  });
});
