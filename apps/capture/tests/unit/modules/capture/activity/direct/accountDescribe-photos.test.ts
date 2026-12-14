// The open build's describer (pipelineSeam.open.ts → direct/accountDescribe.ts)
// hands each answer's photos left to the holder of the meeting's figures, for
// the meeting's own event: `photosLeft` of a described photo, and 0 for the
// refusal `photos_used`, which reaches the caller as the VisionError's
// `photoLimit {photos}` and never latches. A cloud meeting's describer is
// Direct mode's and touches no figure.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeDescribeImage, resetVisionLatch, visionDisabled } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { _resetAccountBalanceForTests, getBalance, readCreateAnswer } from "@/modules/capture/activity/direct/accountBalance";
import { VisionError } from "@/modules/capture/lib/visionApi";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const AT = Date.UTC(2026, 10, 25, 9, 0, 0);
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const input = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-01-01T10:00:00Z") };

function describer(status: number, body: unknown) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  const invoke = vi.fn(async () => ({ text: "A cat." }));
  const describe = makeDescribeImage({
    baseUrl: "", token: "", lang: "en",
    context: () => ({ history: [] }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    encode: async () => wire,
    invoke: invoke as never,
  });
  return { describe, fetchImpl, invoke };
}

/** An account meeting whose event is known and whose creation answer gave 80 photos. */
function accountMeeting() {
  beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
  setAccountEvent(ID, "acc-test");
  readCreateAnswer({ id: ID, hours: { balance_min: 142, warning: false }, photos: { left: 80 } }, AT);
}

beforeEach(() => { _resetAccountBalanceForTests(); beginCloudMeeting(); resetVisionLatch(); });

describe("the open build's describer and the meeting's photos left", () => {
  it("a described photo's photosLeft becomes the meeting's photos left", async () => {
    accountMeeting();
    const { describe: d, fetchImpl } = describer(200, { description: "A whiteboard.", vendor: "vertex_vision", region: "r", model: "m", latencyMs: 5, photosLeft: 79 });
    await expect(d(input)).resolves.toMatchObject({ text: "A whiteboard." });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(`${SERVER}/api/events/${ID}/describe`);
    expect(getBalance()).toEqual({ eventId: ID, balanceMin: 142, at: AT, photos: 79 });
  });

  it("the refusal photos_used: photoLimit {photos} to the caller, the meeting's photos left 0, no latch, the next photo posts", async () => {
    accountMeeting();
    const { describe: d, fetchImpl } = describer(429, { error: "photos used", reason: "photos_used", left: 0 });
    const err = await d(input).catch((e: unknown) => e) as VisionError;
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "http", status: 429, error: "photos used" });
    expect(err.photoLimit).toEqual({ kind: "photos" });
    expect(getBalance()?.photos).toBe(0);
    expect(visionDisabled()).toBe(false);
    await d(input).catch(() => {});
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("an answer without photosLeft, or with an odd one, leaves the photos left as they were", async () => {
    accountMeeting();
    await describer(200, { description: "A cat.", model: "m" }).describe(input);
    await describer(200, { description: "A cat.", model: "m", photosLeft: "79" }).describe(input);
    await describer(429, { error: "photos used", reason: "photos_used", left: 3 }).describe(input).catch(() => {});
    expect(getBalance()?.photos).toBe(80);
  });

  it("a photo's answer that lands after the next Start leaves the new meeting's photos left alone", async () => {
    accountMeeting();
    let answer!: (r: Response) => void;
    const fetchImpl = vi.fn(() => new Promise<Response>((r) => { answer = r; }));
    const d = makeDescribeImage({
      baseUrl: "", token: "", lang: "en", context: () => ({ history: [] }),
      fetchImpl: fetchImpl as unknown as typeof fetch, encode: async () => wire, invoke: vi.fn() as never,
    });
    const pending = d(input);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const next = "m-fedcba9876543210fedcba9876543210";
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(next, "acc-test");
    readCreateAnswer({ id: next, hours: { balance_min: 142, warning: false }, photos: { left: 50 } }, AT);
    answer(new Response(JSON.stringify({ description: "A cat.", model: "m", photosLeft: 3 }), { status: 200, headers: { "Content-Type": "application/json" } }));
    await pending;
    expect(getBalance()).toEqual({ eventId: next, balanceMin: 142, at: AT, photos: 50 });
  });

  it("a cloud meeting's photo goes to Direct mode's describer and touches no figure", async () => {
    readCreateAnswer({ id: ID, hours: { balance_min: 142, warning: false }, photos: { left: 80 } }, AT);
    const { describe: d, fetchImpl, invoke } = describer(200, { description: "x", photosLeft: 1 });
    await d(input);
    expect(invoke).toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(getBalance()?.photos).toBe(80);
  });
});
