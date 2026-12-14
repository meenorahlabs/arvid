import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DESCRIBE_RACE_MS, makeDescribeImage, resetVisionLatch, visionDisabled } from "@/modules/capture/activity/direct/describe";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SECRET = "A cat on a desk";
const wire: WireImage = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const input = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date("2026-01-01T10:00:00Z") };

function make(over: { invoke?: (c: string, a?: unknown) => Promise<unknown>; history?: Array<{ kind: string; text: string; speaker?: "you" | "them" }> } = {}) {
  const traces: Array<{ type: string; data: Record<string, unknown> }> = [];
  const invoke = vi.fn(over.invoke ?? (async () => ({ text: SECRET })));
  const describe = makeDescribeImage({
    baseUrl: "", token: "", lang: "no-NB",
    context: () => ({ history: over.history ?? [{ kind: "source", text: "We meet", speaker: "you" }], name: "Standup", topic: "Plan" }),
    onTrace: (type, data) => traces.push({ type, data }),
    encode: async () => wire,
    invoke: invoke as never,
  });
  return { describe, invoke, traces };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("the direct describer", () => {
  it("sends the photo, the language name, the details and the transcript tail to ai_describe_image", async () => {
    const { describe, invoke } = make();
    const out = await describe(input);
    expect(out).toEqual({ text: SECRET });
    const [cmd, args] = invoke.mock.calls[0] as [string, { req: Record<string, unknown> }];
    expect(cmd).toBe("ai_describe_image");
    expect(args.req).toEqual({
      imageBase64: "AQID", mime: "image/jpeg", langName: "Norwegian",
      name: "Standup", topic: "Plan", transcriptTail: ["YOU: We meet"],
    });
  });

  it("tags the tail lines YOU/THEM in a dual meeting, like the full build's", async () => {
    const { describe, invoke } = make({ history: [
      { kind: "source", text: "a", speaker: "you" }, { kind: "source", text: "b", speaker: "them" }, { kind: "translation", text: "c" },
    ] });
    await describe(input);
    const req = (invoke.mock.calls[0][1] as { req: { transcriptTail: string[] } }).req;
    expect(req.transcriptTail).toEqual(["YOU: a", "THEM: b"]);
  });

  it("fails after DESCRIBE_RACE_MS when the call never answers, and drops the late answer", async () => {
    let answer!: (v: unknown) => void;
    const { describe, traces } = make({ invoke: () => new Promise((res) => { answer = res; }) });
    const p = describe(input).then(() => "ok", (e: Error) => e.message);
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(DESCRIBE_RACE_MS - 1);
    let settled = false; void p.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await p).toMatch(/timeout/);
    answer({ text: SECRET });   // too late: nothing to deliver it to, and no throw
    await vi.advanceTimersByTimeAsync(0);
    expect(traces.some((t) => t.data.reason === "timeout")).toBe(true);
  });

  it("fails on an error and never traces the error text or the description", async () => {
    const { describe, traces } = make({ invoke: async () => { throw "Vertex said: private words"; } });
    await expect(describe(input)).rejects.toThrow();
    const t = JSON.stringify(traces);
    expect(t).not.toContain("private words");
    expect(t).toContain("error");
  });

  it("never traces the description on success", async () => {
    const { describe, traces } = make();
    await describe(input);
    expect(JSON.stringify(traces)).not.toContain(SECRET);
    expect(traces.at(-1)!.data.at).toBe("ok");
  });

  it("fails on a reply with no text", async () => {
    const { describe } = make({ invoke: async () => ({}) });
    await expect(describe(input)).rejects.toThrow();
  });

  it("has no latch: the latch functions do nothing", () => {
    expect(visionDisabled()).toBe(false);
    expect(resetVisionLatch()).toBeUndefined();
    expect(visionDisabled()).toBe(false);
  });
});
