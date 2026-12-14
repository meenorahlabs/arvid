// Arvid Open on an Arvid account and a screenshot (Rulings 11 and 30 (3)): the
// open build's describer hands the screenshot's kind on to the account's
// /api/events/<id>/describe, and the app's call sets no timeout and no abort
// of its own: the meeting server waits up to 90 s for Google and answers
// (a 504 "vision timeout" is its answer), so nothing in the app ends the call
// first.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeDescribeImage, resetVisionLatch } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { _resetAccountBalanceForTests } from "@/modules/capture/activity/direct/accountBalance";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const READING = "A slide.\nQ3 plan | Ann";
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const PHOTO = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-01-01T10:00:00Z") };
const SHOT = { ...PHOTO, kind: "screenshot" as const };
const ok = () => new Response(JSON.stringify({ description: READING, vendor: "vertex_vision", region: "r", model: "m", latencyMs: 5 }), {
  status: 200, headers: { "Content-Type": "application/json" },
});

function describer(fetchImpl: ReturnType<typeof vi.fn>) {
  const invoke = vi.fn(async () => ({ text: "never" }));
  const describe = makeDescribeImage({
    baseUrl: "", token: "", lang: "en",
    context: () => ({ history: [] }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    encode: async () => wire,
    invoke: invoke as never,
  });
  return { describe, invoke };
}
const initOf = (f: ReturnType<typeof vi.fn>, i = 0) => (f.mock.calls[i] as unknown as [string, RequestInit])[1];

beforeEach(() => {
  _resetAccountBalanceForTests();
  resetVisionLatch();
  beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
  setAccountEvent(ID, "acc-test");
});
afterEach(() => { beginCloudMeeting(); vi.useRealTimers(); });

describe("a screenshot in an account meeting", () => {
  it("reaches the meeting's describe route with kind 'screenshot'; a photo's body has no kind", async () => {
    const fetchImpl = vi.fn(async () => ok());
    const { describe, invoke } = describer(fetchImpl);
    await expect(describe(SHOT)).resolves.toMatchObject({ text: READING });
    await describe(PHOTO);
    expect(String(fetchImpl.mock.calls[0][0])).toBe(`${SERVER}/api/events/${ID}/describe`);
    expect(JSON.parse(String(initOf(fetchImpl, 0).body)).kind).toBe("screenshot");
    expect("kind" in JSON.parse(String(initOf(fetchImpl, 1).body))).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the account call keeps no limit of its own", () => {
  it("passes exactly method, headers and body: no signal, no timeout field", async () => {
    const fetchImpl = vi.fn(async () => ok());
    const { describe } = describer(fetchImpl);
    await describe(SHOT);
    await describe(PHOTO);
    for (const i of [0, 1]) expect(Object.keys(initOf(fetchImpl, i)).sort()).toEqual(["body", "headers", "method"]);
  });

  it("an answer after 120 s is still taken, for a screenshot and a photo", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(() => new Promise<Response>((res) => { setTimeout(() => res(ok()), 120_000); }));
    const { describe } = describer(fetchImpl);
    for (const input of [SHOT, PHOTO]) {
      const p = describe(input);
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(p).resolves.toMatchObject({ text: READING });
    }
  });
});
