// The reading of a describe route's 429 body, in its own file (it was inside
// visionApi.ts until that file reached 298 lines). What it reads is exactly
// what visionApi.ts read: the three limit words of `reason`, and the typed
// photo limit of the four known bodies; anything else is none. The
// describer's own tests (visionApi-limits, visionApi-photos, the photo-limits
// chain) prove the describer still hands these on unchanged.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isInt, limitReasonOf, photoLimitOf429 } from "@/modules/capture/lib/visionLimits";

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../src/modules/capture/lib");
const HOUR = { error: "photos used this hour", reason: "hour_used", limit: 40 };
const TRIAL = { error: "trial photos used", reason: "trial_used", limit: 20 };
const USED = { error: "photos used", reason: "photos_used", left: 0 };

describe("photoLimitOf429", () => {
  const ROWS: Array<[string, Record<string, unknown> | null, unknown]> = [
    ["the account's photos used", USED, { kind: "photos" }],
    ["photos used with left 1", { ...USED, left: 1 }, undefined],
    ["photos used with left \"0\"", { ...USED, left: "0" }, undefined],
    ["photos used with left false", { ...USED, left: false }, undefined],
    ["photos used without its reason", { error: "photos used", left: 0 }, undefined],
    ["the hour's, 1500 s to wait", { ...HOUR, retryAfterS: 1500 }, { kind: "hour", minutes: 25 }],
    ["the hour's, 1 s to wait", { ...HOUR, retryAfterS: 1 }, { kind: "hour", minutes: 1 }],
    ["the hour's, 3600 s to wait", { ...HOUR, retryAfterS: 3600 }, { kind: "hour", minutes: 60 }],
    ["the hour's, 3601 s", { ...HOUR, retryAfterS: 3601 }, undefined],
    ["the hour's, 0 s", { ...HOUR, retryAfterS: 0 }, undefined],
    ["the hour's, 1.5 s", { ...HOUR, retryAfterS: 1.5 }, undefined],
    ["the hour's with no wait: the meeting's", HOUR, { kind: "meeting" }],
    ["the hour's with retryAfterS undefined: the meeting's", { ...HOUR, retryAfterS: undefined }, { kind: "meeting" }],
    ["the trial's", TRIAL, { kind: "trial", limit: 20 }],
    ["the trial's, limit 0", { ...TRIAL, limit: 0 }, undefined],
    ["the trial's, limit 1001", { ...TRIAL, limit: 1001 }, undefined],
    ["the trial's, limit \"20\"", { ...TRIAL, limit: "20" }, undefined],
    ["the hour's error with the trial's reason", { ...HOUR, reason: "trial_used" }, undefined],
    ["the team server's rate limit", { error: "rate limited" }, undefined],
    ["no body", null, undefined],
  ];
  for (const [name, body, want] of ROWS) {
    it(`${name}`, () => { expect(photoLimitOf429(body)).toEqual(want); });
  }
});

describe("limitReasonOf", () => {
  it("answers exactly the three limit words, and nothing for anything else", () => {
    expect(limitReasonOf({ reason: "hour_used" })).toBe("hour_used");
    expect(limitReasonOf({ reason: "trial_used" })).toBe("trial_used");
    expect(limitReasonOf({ reason: "photos_used" })).toBe("photos_used");
    expect(limitReasonOf({ reason: "rate_limited" })).toBeUndefined();
    expect(limitReasonOf({ reason: 1 })).toBeUndefined();
    expect(limitReasonOf({})).toBeUndefined();
    expect(limitReasonOf(null)).toBeUndefined();
  });
});

describe("isInt", () => {
  it("a whole number in range only; never a boolean, a string or a float", () => {
    expect(isInt(0, 0, 10)).toBe(true);
    expect(isInt(10, 0, 10)).toBe(true);
    expect(isInt(11, 0, 10)).toBe(false);
    expect(isInt(-1, 0, 10)).toBe(false);
    expect(isInt(1.5, 0, 10)).toBe(false);
    expect(isInt("1", 0, 10)).toBe(false);
    expect(isInt(true, 0, 10)).toBe(false);
  });
});

describe("where the reading lives", () => {
  const read = (f: string) => fs.readFileSync(path.join(LIB, f), "utf8");
  it("visionApi.ts imports it and defines none of the three itself", () => {
    const api = read("visionApi.ts");
    expect(api).toMatch(/from "\.\/visionLimits"/);
    expect(api).not.toMatch(/function (limitReasonOf|photoLimitOf429)\b/);
    expect(api).not.toMatch(/const isInt\b/);
  });
  it("visionLimits.ts reaches nothing of Tauri and imports visualContext for its type only", () => {
    const limits = read("visionLimits.ts");
    expect(limits).not.toMatch(/@tauri-apps\//);
    expect(limits.match(/^import .*$/gm) ?? []).toEqual([expect.stringMatching(/^import type \{ PhotoLimit \} from "\.\/visualContext";$/)]);
  });
});
