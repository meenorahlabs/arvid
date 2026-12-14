// Own-cloud Arvid Open's describer (`ai_describe_image`) and a screenshot
// (Rulings 13 and 30 (4)): the request carries kind "screenshot" so Rust reads
// it with the extract prompt, and the call is raced against 95 s for photos and
// screenshots alike, 5 s past the Rust budget of 90 s (provider.rs
// DESCRIBE_BUDGET), so the app is never the first to give up. A photo's request
// is exactly today's.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESCRIBE_RACE_MS, makeDescribeImage } from "@/modules/capture/activity/direct/describe";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const READING = "A spreadsheet of Q3 prices by product.\nProduct | Q3 | Q4\nBasic | 420 | 450";
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const PHOTO = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-01-01T10:00:00Z") };
const SHOT = { ...PHOTO, kind: "screenshot" as const };

function make(invoke: (cmd: string, args?: unknown) => Promise<unknown>) {
  const traces: Array<Record<string, unknown>> = [];
  const call = vi.fn(invoke);
  const describe = makeDescribeImage({
    baseUrl: "", token: "", lang: "en",
    context: () => ({ history: [{ kind: "source", text: "the price list" }], name: "Quarterly review" }),
    onTrace: (_type, data) => traces.push(data),
    encode: async () => wire,
    invoke: call as never,
  });
  return { describe, call, traces };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("the own-cloud race", () => {
  it("is 95 s: 5 s past the Rust budget of 90 s", () => {
    expect(DESCRIBE_RACE_MS).toBe(95_000);
  });

  for (const [label, input] of [["a photo", PHOTO], ["a screenshot", SHOT]] as const) {
    it(`${label}: an answer at 94.999 s is taken`, async () => {
      let answer!: (v: unknown) => void;
      const { describe } = make(() => new Promise((res) => { answer = res; }));
      const p = describe(input);
      p.catch(() => {});
      await vi.advanceTimersByTimeAsync(94_999);
      answer({ text: READING });
      await expect(p).resolves.toEqual({ text: READING });
    });

    it(`${label}: no answer by 95 s is a timeout, never earlier, and a later answer is dropped`, async () => {
      let answer!: (v: unknown) => void;
      const { describe, traces } = make(() => new Promise((res) => { answer = res; }));
      let settled = false;
      const p = describe(input).then(() => "ok", (e: Error) => e.message);
      void p.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(94_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toMatch(/timeout/);
      answer({ text: READING });
      await vi.advanceTimersByTimeAsync(0);
      expect(traces.filter((t) => t.reason === "timeout")).toHaveLength(1);
    });
  }
});

describe("the request", () => {
  it("a screenshot's request is the photo's with kind 'screenshot' added; a photo's has no kind key", async () => {
    const shot = make(async () => ({ text: READING }));
    const photo = make(async () => ({ text: "A whiteboard." }));
    await shot.describe(SHOT);
    await photo.describe(PHOTO);
    const reqOf = (c: typeof shot.call) => (c.mock.calls[0][1] as { req: Record<string, unknown> }).req;
    expect(shot.call.mock.calls[0][0]).toBe("ai_describe_image");
    expect(Object.keys(reqOf(photo.call)).sort()).toEqual(["imageBase64", "langName", "mime", "name", "transcriptTail"]);
    expect(reqOf(shot.call)).toEqual({ ...reqOf(photo.call), kind: "screenshot" });
  });

  it("a screenshot's reading comes back with its line breaks, and the trace never carries it", async () => {
    const { describe, traces } = make(async () => ({ text: READING }));
    await expect(describe(SHOT)).resolves.toEqual({ text: READING });
    expect(JSON.stringify(traces)).not.toContain("Basic | 420");
  });
});
