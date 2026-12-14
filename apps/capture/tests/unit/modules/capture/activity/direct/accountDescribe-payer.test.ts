// The refusal photos_used on a paid-for meeting (its creation answer's credits
// block named the account whose credits it uses) is that account's balance at
// the minus limit: the open describer hands the caller `photoLimit {credits,
// limit, payer}`, so the photo's line names the account and offers no Top up.
// An own meeting's is today's `{credits, limit}`, with no payer key. The name
// never reaches the describe's trace.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeDescribeImage, resetVisionLatch } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { _resetAccountBalanceForTests, readCreateAnswer } from "@/modules/capture/activity/direct/accountBalance";
import { VisionError } from "@/modules/capture/lib/visionApi";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const NAME = "Kari Nordmann";
const CREDITS = { left: 2170, minute: 10, photo: 10, limit: 600 };
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const input = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-12-03T10:00:00Z") };
const USED = { error: "photos used", reason: "photos_used", left: 0 };

function refused(onTrace: (type: string, data?: unknown) => void): Promise<VisionError> {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(USED), { status: 429, headers: { "Content-Type": "application/json" } }));
  const d = makeDescribeImage({
    baseUrl: "", token: "", lang: "en", context: () => ({ history: [] }), onTrace,
    fetchImpl: fetchImpl as unknown as typeof fetch, encode: async () => wire, invoke: vi.fn() as never,
  });
  return d(input).then(() => { throw new Error("described"); }, (e: unknown) => e as VisionError);
}

function meeting(credits: Record<string, unknown>) {
  beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
  setAccountEvent(ID, "acc-test");
  readCreateAnswer({ id: ID, hours: { balance_min: 277, warning: false }, photos: { left: 277 }, credits }, Date.now());
}

beforeEach(() => { _resetAccountBalanceForTests(); beginCloudMeeting(); resetVisionLatch(); });

describe("photos_used on a paid-for meeting", () => {
  it("photoLimit {credits, limit, payer}, still today's VisionError; no trace line holds the name", async () => {
    meeting({ ...CREDITS, payer: NAME });
    const traces: unknown[] = [];
    const err = await refused((type, data) => { traces.push([type, data]); });
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "http", status: 429, error: "photos used" });
    expect(err.photoLimit).toEqual({ kind: "credits", limit: 600, payer: NAME });
    expect(traces.length).toBeGreaterThan(0);
    expect(JSON.stringify(traces)).not.toContain(NAME);
  });

  it("an own meeting: today's {credits, limit}, no payer key", async () => {
    meeting(CREDITS);
    const err = await refused(() => {});
    expect(err.photoLimit).toEqual({ kind: "credits", limit: 600 });
    expect(Object.keys(err.photoLimit!)).toEqual(["kind", "limit"]);
  });
});
