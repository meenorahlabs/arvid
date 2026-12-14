// The open build's describer and the meeting's photo count: a described
// photo's photosLeft reaches the holder as an answer (the count moves), and
// the refusal photos_used reaches it as a refusal (today's photos 0, the count
// stays): the refusal's 0 is not a photo taken. Without a credits block the
// holder's figures are what balg's accountDescribe-photos test pins.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeDescribeImage, resetVisionLatch } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { _resetAccountBalanceForTests, getBalance, readCreateAnswer } from "@/modules/capture/activity/direct/accountBalance";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const AT = Date.UTC(2026, 10, 26, 9, 0, 0);
const CREDITS = { left: 2170, minute: 10, photo: 10, limit: 600 };
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const input = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-01-01T10:00:00Z") };
const USED = { error: "photos used", reason: "photos_used", left: 0 };

/** A describer whose calls get the given answers in order. */
function describer(...answers: Array<[number, unknown]>) {
  const queue = [...answers];
  const fetchImpl = vi.fn(async () => {
    const [status, body] = queue.shift()!;
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  });
  return makeDescribeImage({
    baseUrl: "", token: "", lang: "en", context: () => ({ history: [] }),
    fetchImpl: fetchImpl as unknown as typeof fetch, encode: async () => wire, invoke: vi.fn() as never,
  });
}
const ok = (photosLeft: number): [number, unknown] => [200, { description: "A whiteboard.", model: "m", photosLeft }];

function creditsMeeting() {
  beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
  setAccountEvent(ID, "acc-test");
  readCreateAnswer({ id: ID, hours: { balance_min: 277, warning: false }, photos: { left: 277 }, credits: CREDITS }, Date.now());
}

beforeEach(() => { _resetAccountBalanceForTests(); beginCloudMeeting(); resetVisionLatch(); });

describe("the describer and the photo count of a credits meeting", () => {
  it("two described photos move the count by two", async () => {
    creditsMeeting();
    const d = describer(ok(276), ok(275));
    await d(input);
    await d(input);
    expect(getBalance()).toMatchObject({ photos: 275, credits: { photosAtStart: 277, photosSeen: 275 } });
  });

  it("the refusal photos_used: today's photos 0, the count where the last answer left it", async () => {
    creditsMeeting();
    const d = describer(ok(276), [429, USED]);
    await d(input);
    await d(input).catch(() => {});
    expect(getBalance()).toMatchObject({ photos: 0, credits: { photosAtStart: 277, photosSeen: 276 } });
    expect(getBalance()!.credits!.shift).toBeLessThan(0);
  });

  it("after a refusal, a raise's answer is counted from the last answer, not from the refusal's 0", async () => {
    creditsMeeting();
    const d = describer(ok(276), [429, USED], ok(475));
    await d(input);
    await d(input).catch(() => {});
    await d(input);
    expect(getBalance()?.credits).toMatchObject({ photosAtStart: 277, photosSeen: 475 });
  });

  it("an answer with no photosLeft, a failed describe and the hour's 429 leave the count alone", async () => {
    creditsMeeting();
    const d = describer(
      [200, { description: "A cat.", model: "m" }],
      [502, { error: "bad gateway" }],
      [429, { error: "photos used this hour", reason: "hour_used", limit: 40, retryAfterS: 60 }],
    );
    await d(input);
    await d(input).catch(() => {});
    await d(input).catch(() => {});
    expect(getBalance()).toMatchObject({ photos: 277, credits: { photosSeen: 277, shift: 0 } });
  });
});
