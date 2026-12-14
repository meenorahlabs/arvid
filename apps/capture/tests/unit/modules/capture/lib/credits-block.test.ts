// The creation answer's `credits` block, read strictly: exactly the four keys
// left, minute, photo and limit, each a whole number in its range (left
// −1 000 000 000 to 1 000 000 000, may be below 0; minute and photo 1 to 1000;
// limit 0 to 100 000). Anything else is no block at all, never part of one:
// the meeting's line is then today's.
import { describe, expect, it } from "vitest";
import { readCreditsBlock } from "@/modules/capture/lib/credits";

const BLOCK = { left: 2170, minute: 10, photo: 10, limit: 600 };

describe("readCreditsBlock", () => {
  const ROWS: Array<[string, unknown, unknown]> = [
    ["the block as control serves it", BLOCK, BLOCK],
    ["left below 0", { ...BLOCK, left: -120 }, { ...BLOCK, left: -120 }],
    ["left 0", { ...BLOCK, left: 0 }, { ...BLOCK, left: 0 }],
    ["a never-paid account: limit 0", { ...BLOCK, limit: 0 }, { ...BLOCK, limit: 0 }],
    ["the ranges' ends", { left: -1_000_000_000, minute: 1, photo: 1000, limit: 100_000 }, { left: -1_000_000_000, minute: 1, photo: 1000, limit: 100_000 }],
    ["left 1 000 000 000", { ...BLOCK, left: 1_000_000_000 }, { ...BLOCK, left: 1_000_000_000 }],
    ["left past its range", { ...BLOCK, left: 1_000_000_001 }, null],
    ["left below its range", { ...BLOCK, left: -1_000_000_001 }, null],
    ["minute 0", { ...BLOCK, minute: 0 }, null],
    ["minute 1001", { ...BLOCK, minute: 1001 }, null],
    ["photo 0", { ...BLOCK, photo: 0 }, null],
    ["photo 1001", { ...BLOCK, photo: 1001 }, null],
    ["limit -1", { ...BLOCK, limit: -1 }, null],
    ["limit 100 001", { ...BLOCK, limit: 100_001 }, null],
    ["a float", { ...BLOCK, left: 2170.5 }, null],
    ["a string", { ...BLOCK, minute: "10" }, null],
    ["a boolean", { ...BLOCK, photo: true }, null],
    ["null in a key", { ...BLOCK, limit: null }, null],
    ["NaN", { ...BLOCK, left: Number.NaN }, null],
    ["Infinity", { ...BLOCK, left: Number.POSITIVE_INFINITY }, null],
    ["a key missing", { left: 2170, minute: 10, photo: 10 }, null],
    ["a key more", { ...BLOCK, low: 100 }, null],
    ["an array", [2170, 10, 10, 600], null],
    ["null", null, null],
    ["absent", undefined, null],
    ["a number", 2170, null],
  ];
  for (const [name, value, want] of ROWS) {
    it(`${name}`, () => { expect(readCreditsBlock(value)).toEqual(want); });
  }

  it("answers a fresh object with only the four keys, in their order, never the value it was given", () => {
    const given = { limit: 600, photo: 10, minute: 10, left: 2170 };
    const got = readCreditsBlock(given);
    expect(got).not.toBe(given);
    expect(Object.keys(got!)).toEqual(["left", "minute", "photo", "limit"]);
  });

  it("never throws, even on a getter that does", () => {
    const odd = Object.defineProperty({ ...BLOCK }, "left", { get() { throw new Error("boom"); }, enumerable: true });
    expect(() => readCreditsBlock(odd)).not.toThrow();
    expect(readCreditsBlock(odd)).toBeNull();
  });
});
