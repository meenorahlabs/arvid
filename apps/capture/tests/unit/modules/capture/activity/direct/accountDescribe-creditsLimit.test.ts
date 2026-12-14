// The refusal photos_used on a meeting whose creation answer carried a credits
// block is the balance reaching the minus limit (the meeting server refuses a
// photo or a screenshot there with today's body): the open build's describer
// hands the caller `photoLimit {credits, limit}` in place of `{photos}`, so
// the photo's line says "Your balance has reached −600 credits. …". Without a
// block, or with another event's figures, it is today's `{photos}`. Every
// other refusal is as today.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeDescribeImage, resetVisionLatch, visionDisabled } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { _resetAccountBalanceForTests, readCreateAnswer } from "@/modules/capture/activity/direct/accountBalance";
import { VisionError } from "@/modules/capture/lib/visionApi";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const OTHER = "m-fedcba9876543210fedcba9876543210";
const CREDITS = { left: 2170, minute: 10, photo: 10, limit: 600 };
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const input = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-01-01T10:00:00Z") };
const USED = { error: "photos used", reason: "photos_used", left: 0 };

/** One describe whose answer is the given refusal; the rejection it ends in. */
function refused(status: number, body: unknown): Promise<VisionError> {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  const d = makeDescribeImage({
    baseUrl: "", token: "", lang: "en", context: () => ({ history: [] }),
    fetchImpl: fetchImpl as unknown as typeof fetch, encode: async () => wire, invoke: vi.fn() as never,
  });
  return d(input).then(() => { throw new Error("described"); }, (e: unknown) => e as VisionError);
}

/** An account meeting on event ID; its creation answer (for `figuresOf`) with or without a block. */
function meeting(credits?: Record<string, number>, figuresOf = ID) {
  beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
  setAccountEvent(ID, "acc-test");
  readCreateAnswer({ id: figuresOf, hours: { balance_min: 277, warning: false }, photos: { left: 277 }, ...(credits ? { credits } : {}) }, Date.now());
}

beforeEach(() => { _resetAccountBalanceForTests(); beginCloudMeeting(); resetVisionLatch(); });

describe("photos_used on a credits meeting", () => {
  it("photoLimit {credits, limit 600}, still today's VisionError, never latched", async () => {
    meeting(CREDITS);
    const err = await refused(429, USED);
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "http", status: 429, error: "photos used" });
    expect(err.photoLimit).toEqual({ kind: "credits", limit: 600 });
    expect(visionDisabled()).toBe(false);
  });

  it("a never-paid account's meeting (limit 0): {credits, limit 0}", async () => {
    meeting({ ...CREDITS, left: 10, limit: 0 });
    expect((await refused(429, USED)).photoLimit).toEqual({ kind: "credits", limit: 0 });
  });

  it("without a block: today's {photos}", async () => {
    meeting();
    expect((await refused(429, USED)).photoLimit).toEqual({ kind: "photos" });
  });

  it("figures of another event: today's {photos}", async () => {
    meeting(CREDITS, OTHER);
    expect((await refused(429, USED)).photoLimit).toEqual({ kind: "photos" });
  });

  it("the hour's limit, the trial's, the team server's rate limit and a photos_used with left 1 are as today", async () => {
    meeting(CREDITS);
    expect((await refused(429, { error: "photos used this hour", reason: "hour_used", limit: 40, retryAfterS: 1500 })).photoLimit).toEqual({ kind: "hour", minutes: 25 });
    expect((await refused(429, { error: "trial photos used", reason: "trial_used", limit: 20 })).photoLimit).toEqual({ kind: "trial", limit: 20 });
    expect((await refused(429, { error: "rate limited" })).photoLimit).toBeUndefined();
    expect((await refused(429, { ...USED, left: 1 })).photoLimit).toBeUndefined();
  });
});
