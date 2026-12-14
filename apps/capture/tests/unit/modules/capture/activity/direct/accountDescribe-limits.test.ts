// The open build's describer seam (pipelineSeam.open.ts → direct/accountDescribe.ts)
// hands the account describer's rejection on unchanged: a photo limit
// arrives at the caller as the VisionError's photoLimit, and a 429 never
// latches the account describer.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeDescribeImage, resetVisionLatch, visionDisabled } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { VisionError } from "@/modules/capture/lib/visionApi";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ID = "m-0123456789abcdef0123456789abcdef";
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const input = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-01-01T10:00:00Z") };

/** An account meeting with its event known, whose server answers `status` + `body` every time. */
function accountMeeting(status: number, body: unknown) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  const invoke = vi.fn(async () => ({ text: "A cat." }));
  const describe = makeDescribeImage({
    baseUrl: "", token: "", lang: "en",
    context: () => ({ history: [] }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    encode: async () => wire,
    invoke: invoke as never,
  });
  beginAccountMeeting({ server: SERVER, key: KEY });
  setAccountEvent(ID, "acc-test");
  return { describe, fetchImpl, invoke };
}

beforeEach(() => { beginCloudMeeting(); resetVisionLatch(); });

describe("the open build's photo describer and the photo limits", () => {
  it("the hour's 429 from the account's route reaches the caller as a VisionError with photoLimit {hour, minutes}", async () => {
    const { describe: d, fetchImpl, invoke } = accountMeeting(429, { error: "photos used this hour", reason: "hour_used", limit: 40, retryAfterS: 600 });
    const err = await d(input).catch((e: unknown) => e) as VisionError;
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "http", status: 429, error: "photos used this hour" });
    expect(err.photoLimit).toEqual({ kind: "hour", minutes: 10 });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(`${SERVER}/api/events/${ID}/describe`);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("the trial's 429 reaches the caller with photoLimit {trial, limit}", async () => {
    const { describe: d } = accountMeeting(429, { error: "trial photos used", reason: "trial_used", limit: 20 });
    const err = await d(input).catch((e: unknown) => e) as VisionError;
    expect(err).toMatchObject({ reason: "http", status: 429, error: "trial photos used" });
    expect(err.photoLimit).toEqual({ kind: "trial", limit: 20 });
  });

  it("a limit never latches the account describer: the next photo posts again", async () => {
    const { describe: d, fetchImpl } = accountMeeting(429, { error: "photos used this hour", reason: "hour_used", limit: 40 });
    await d(input).catch(() => {});
    expect(visionDisabled()).toBe(false);
    await d(input).catch(() => {});
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
