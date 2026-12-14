// The creation answer's `credits` block may carry `payer`: the shown name of
// the account whose credits the meeting uses, sent only when that is not the
// account itself. It is a name when it is a string of 1 to PAYER_MAX (200)
// characters that is not only spaces and holds no control character; the
// block is then the four numbers plus `payer`, last. A `payer` that is not a
// name makes the whole value no block, so the meeting's line is today's
// minutes line and never another account's figure with "Top up" beside it.
// Without `payer` the block is today's four keys. `stopAtLimit` hands the
// name on to the end note.
import { describe, expect, it } from "vitest";
import { PAYER_MAX, readCreditsBlock, readPayerName, stopAtLimit } from "@/modules/capture/lib/credits";

const BLOCK = { left: 2170, minute: 10, photo: 10, limit: 600 };
const NAME = "Kari Nordmann";
const AT = Date.UTC(2026, 11, 3, 9, 0, 0);
const MIN = 60_000;

describe("readPayerName", () => {
  const ROWS: Array<[string, unknown, string | null]> = [
    ["a name", NAME, NAME],
    ["letters beyond English", "Åse Ødegård", "Åse Ødegård"],
    ["one letter", "K", "K"],
    ["200 characters", "K".repeat(200), "K".repeat(200)],
    ["201 characters", "K".repeat(201), null],
    ["empty", "", null],
    ["spaces only", "   ", null],
    ["a line break", "Kari\nNordmann", null],
    ["a tab", "Kari\tNordmann", null],
    ["a delete character", "Kari\u007f", null],
    ["a number", 42, null],
    ["true", true, null],
    ["null", null, null],
    ["absent", undefined, null],
    ["an object", { name: NAME }, null],
    ["an array", [NAME], null],
    ["spaces around a name are kept", " Kari Nordmann ", " Kari Nordmann "],
  ];
  for (const [name, value, want] of ROWS) {
    it(`${name}`, () => { expect(readPayerName(value)).toBe(want); });
  }

  it("the longest name is 200 characters", () => {
    expect(PAYER_MAX).toBe(200);
  });
});

describe("readCreditsBlock with a payer", () => {
  const ROWS: Array<[string, unknown, unknown]> = [
    ["the four numbers and a name", { ...BLOCK, payer: NAME }, { ...BLOCK, payer: NAME }],
    ["a name with letters beyond English", { ...BLOCK, payer: "Åse Ødegård" }, { ...BLOCK, payer: "Åse Ødegård" }],
    ["below 0, with a name", { ...BLOCK, left: -120, payer: NAME }, { ...BLOCK, left: -120, payer: NAME }],
    ["a payer that is empty", { ...BLOCK, payer: "" }, null],
    ["a payer of spaces", { ...BLOCK, payer: "  " }, null],
    ["a payer of 201 characters", { ...BLOCK, payer: "K".repeat(201) }, null],
    ["a payer with a line break", { ...BLOCK, payer: "Kari\nNordmann" }, null],
    ["a payer that is a number", { ...BLOCK, payer: 7 }, null],
    ["a payer that is null", { ...BLOCK, payer: null }, null],
    ["a payer and a key more", { ...BLOCK, payer: NAME, low: 100 }, null],
    ["a payer, a number missing", { left: 2170, minute: 10, photo: 10, payer: NAME }, null],
    ["a payer, a number out of range", { ...BLOCK, minute: 0, payer: NAME }, null],
    ["a payer, credits that are not whole", { ...BLOCK, left: 2170.5, payer: NAME }, null],
    ["without a payer: today's block", BLOCK, BLOCK],
  ];
  for (const [name, value, want] of ROWS) {
    it(`${name}`, () => { expect(readCreditsBlock(value)).toEqual(want); });
  }

  it("answers a fresh object, the name last; without a payer exactly today's four keys", () => {
    const given = { payer: NAME, limit: 600, photo: 10, minute: 10, left: 2170 };
    const got = readCreditsBlock(given);
    expect(got).not.toBe(given);
    expect(Object.keys(got!)).toEqual(["left", "minute", "photo", "limit", "payer"]);
    expect(Object.keys(readCreditsBlock({ ...BLOCK })!)).toEqual(["left", "minute", "photo", "limit"]);
  });
});

describe("stopAtLimit hands the name on", () => {
  const figures = (extra: Record<string, unknown> = {}) =>
    ({ at: AT, credits: { ...BLOCK, left: 10, photosAtStart: 277, photosSeen: 277, shift: 0, ...extra } }) as Parameters<typeof stopAtLimit>[0];

  it("ended at the limit on a paid-for meeting: { limit, minute, payer }", () => {
    expect(stopAtLimit(figures({ payer: NAME }), "max_duration", AT + 61 * MIN)).toEqual({ limit: 600, minute: 10, payer: NAME });
  });

  it("ended at the limit on an own meeting: today's { limit, minute }, no payer key", () => {
    const got = stopAtLimit(figures(), "max_duration", AT + 61 * MIN);
    expect(got).toEqual({ limit: 600, minute: 10 });
    expect(Object.keys(got!)).toEqual(["limit", "minute"]);
  });

  it("not at the limit, or another end, on a paid-for meeting: null as today", () => {
    expect(stopAtLimit(figures({ payer: NAME }), "max_duration", AT + 5 * MIN)).toBeNull();
    expect(stopAtLimit(figures({ payer: NAME }), "idle", AT + 61 * MIN)).toBeNull();
  });
});
