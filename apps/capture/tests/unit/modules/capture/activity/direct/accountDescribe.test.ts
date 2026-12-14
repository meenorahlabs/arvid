import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeDescribeImage, resetVisionLatch, visionDisabled } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ID = "m-0123456789abcdef0123456789abcdef";
const wire: WireImage = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const input = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-01-01T10:00:00Z") };

function make() {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ description: "A whiteboard." }), { status: 200, headers: { "Content-Type": "application/json" } }));
  const invoke = vi.fn(async () => ({ text: "A cat." }));
  const describe = makeDescribeImage({
    baseUrl: "", token: "", lang: "no",
    context: () => ({ history: [{ kind: "source", text: "We meet" }] }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    encode: async () => wire,
    invoke: invoke as never,
  });
  return { describe, fetchImpl, invoke };
}

beforeEach(() => { beginCloudMeeting(); resetVisionLatch(); });

describe("the open build's photo describer", () => {
  it("account mode posts to the account's describe route with the key and today's body", async () => {
    const { describe, fetchImpl, invoke } = make();
    beginAccountMeeting({ server: SERVER, key: KEY });
    setAccountEvent(ID, "acc-test");
    const out = await describe(input);
    expect(out.text).toBe("A whiteboard.");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${SERVER}/api/events/${ID}/describe`);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(init.body))).toMatchObject({ mime: "image/jpeg", image: "AQID", lang: "no", context: { transcriptTail: ["We meet"] } });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("cloud mode calls ai_describe_image and never fetches", async () => {
    const { describe, fetchImpl, invoke } = make();
    await describe(input);
    expect(invoke.mock.calls[0][0]).toBe("ai_describe_image");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a describer built BEFORE the event is known posts to the event's route when called after", async () => {
    const { describe, fetchImpl, invoke } = make();
    beginAccountMeeting({ server: SERVER, key: KEY });
    setAccountEvent(ID, "acc-test");   // after the describer was built
    await describe(input);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(`${SERVER}/api/events/${ID}/describe`);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("account mode with no event yet fails, and calls neither the server nor the Rust describer", async () => {
    const { describe, fetchImpl, invoke } = make();
    beginAccountMeeting({ server: SERVER, key: KEY });
    await expect(describe(input)).rejects.toThrow("unavailable");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("the latch is the account describer's in account mode, and a Start resets it", async () => {
    const { describe, fetchImpl } = make();
    fetchImpl.mockResolvedValueOnce(new Response("{}", { status: 403 }));
    beginAccountMeeting({ server: SERVER, key: KEY });
    setAccountEvent(ID, "acc-test");
    await expect(describe(input)).rejects.toThrow();
    expect(visionDisabled()).toBe(true);
    resetVisionLatch();
    expect(visionDisabled()).toBe(false);
    beginCloudMeeting();
    expect(visionDisabled()).toBe(false);
  });
});
