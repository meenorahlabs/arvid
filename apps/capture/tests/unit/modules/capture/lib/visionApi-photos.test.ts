// The meeting server's account photo answers (the describe route on an Arvid
// account's meeting server): each successful answer's `photosLeft`, and the
// refusal `429 {"error":"photos used","reason":"photos_used","left":0}` when
// the account's photos are used. What the describer reads from them, what it
// hands on (`onPhotosLeft`, the typed `photoLimit`) and what it leaves alone.
// The hour's and the trial's answers (`hour_used`, `trial_used`) and the team build's `429 rate limited` stay exactly as
// they are. Fake fetch and fake encoder; the live endpoint is never called.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  VisionError, _resetVisionStateForTests, makeDescribeImage, visionDisabled, type VisionDeps,
} from "@/modules/capture/lib/visionApi";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const TAKEN = new Date("2026-09-08T10:31:04.000Z");
const INPUT = { bytes: PNG, mime: "image/png", takenAt: TAKEN };

const USED = { error: "photos used", reason: "photos_used", left: 0 };
const OK = { description: "A whiteboard with three boxes.", vendor: "vertex_vision", region: "europe-west1", model: "gemini-test", latencyMs: 812 };

function respond(status: number, body: unknown): Response {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, { status, headers: { "Content-Type": "application/json" } });
}

/** A describer whose every call gets a fresh copy of the same answer, with an onPhotosLeft sink. */
function build(answer: () => Response, withSink = true) {
  const fetchImpl = vi.fn(async () => answer());
  const onTrace = vi.fn();
  const onPhotosLeft = vi.fn();
  const deps: VisionDeps = {
    baseUrl: "https://gw.example.test", token: "tok-test", lang: "en",
    path: "/api/events/m-0123456789abcdef0123456789abcdef/describe",
    context: () => ({ history: [{ kind: "source", text: "the second slide" }], name: "Quarterly review", topic: "Budgets" }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    encode: async (bytes, mime) => ({ bytes, mime, reencoded: false }),
    onTrace,
    ...(withSink ? { onPhotosLeft } : {}),
  };
  return { describe: makeDescribeImage(deps), fetchImpl, onTrace, onPhotosLeft };
}

async function refused(status: number, body: unknown) {
  const b = build(() => respond(status, body));
  const err = await b.describe(INPUT).then(() => null, (e: unknown) => e);
  return { ...b, err: err as VisionError };
}

const linesAt = (onTrace: ReturnType<typeof vi.fn>, at: string) =>
  onTrace.mock.calls
    .filter(([t, d]) => t === "vision" && (d as { at: string }).at === at)
    .map(([, d]) => d as Record<string, unknown>);

beforeEach(() => { _resetVisionStateForTests(); });

describe("each successful answer's photosLeft", () => {
  for (const left of [0, 1, 77, 1_000_000_000]) {
    it(`photosLeft ${left} is handed to onPhotosLeft once; the description is today's`, async () => {
      const b = build(() => respond(200, { ...OK, photosLeft: left }));
      await expect(b.describe(INPUT)).resolves.toEqual({ text: OK.description, model: "gemini-test" });
      expect(b.onPhotosLeft.mock.calls).toEqual([[left]]);
    });
  }

  const ODD: Array<[what: string, value: unknown]> = [
    ["-1", -1], ["1.5", 1.5], ["\"77\"", "77"], ["true", true], ["null", null], ["1000000001", 1_000_000_001],
  ];
  for (const [what, value] of ODD) {
    it(`photosLeft ${what} is not handed on; the description is still today's`, async () => {
      const b = build(() => respond(200, { ...OK, photosLeft: value }));
      await expect(b.describe(INPUT)).resolves.toEqual({ text: OK.description, model: "gemini-test" });
      expect(b.onPhotosLeft).not.toHaveBeenCalled();
    });
  }

  it("an answer without photosLeft (a meeting without an account cap) calls nothing", async () => {
    const b = build(() => respond(200, OK));
    await b.describe(INPUT);
    expect(b.onPhotosLeft).not.toHaveBeenCalled();
  });

  it("the trace line of a described photo is exactly today's: no photosLeft in it", async () => {
    const b = build(() => respond(200, { ...OK, photosLeft: 77 }));
    await b.describe(INPUT);
    expect(linesAt(b.onTrace, "ok")).toEqual([{
      at: "ok", takenAt: TAKEN.toISOString(), bytes: PNG.byteLength, status: 200,
      latencyMs: 812,
      wireBytes: PNG.byteLength, reencoded: false, tail: 1,
    }]);
    expect(JSON.stringify(b.onTrace.mock.calls)).not.toContain("photosLeft");
  });

  it("a describer built without onPhotosLeft (the team build's) describes as before", async () => {
    const b = build(() => respond(200, { ...OK, photosLeft: 77 }), false);
    await expect(b.describe(INPUT)).resolves.toEqual({ text: OK.description, model: "gemini-test" });
  });

  it("an onPhotosLeft that throws never breaks the describe", async () => {
    const b = build(() => respond(200, { ...OK, photosLeft: 77 }));
    b.onPhotosLeft.mockImplementation(() => { throw new Error("boom"); });
    await expect(b.describe(INPUT)).resolves.toEqual({ text: OK.description, model: "gemini-test" });
  });
});

describe("the refusal 429 photos_used", () => {
  it("a VisionError http/429 with the known error string and photoLimit {photos}; onPhotosLeft(0); photos stay on", async () => {
    const { err, onPhotosLeft } = await refused(429, USED);
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "http", status: 429, error: "photos used" });
    expect(err.photoLimit).toEqual({ kind: "photos" });
    expect(err.message).toBe("vision describe: http 429");
    expect(onPhotosLeft.mock.calls).toEqual([[0]]);
    expect(visionDisabled()).toBe(false);
  });

  it("the trace keeps the status, the error string and limitReason photos_used, nothing else from the body", async () => {
    const { onTrace } = await refused(429, USED);
    expect(linesAt(onTrace, "error")).toEqual([{
      at: "error", takenAt: TAKEN.toISOString(), bytes: PNG.byteLength, reason: "http", status: 429,
      error: "photos used", limitReason: "photos_used",
      wireBytes: PNG.byteLength, reencoded: false, tail: 1,
    }]);
  });

  const ODD: Array<[what: string, body: unknown]> = [
    ["left 1", { ...USED, left: 1 }],
    ["left -1", { ...USED, left: -1 }],
    ["left 0.5", { ...USED, left: 0.5 }],
    ["left \"0\"", { ...USED, left: "0" }],
    ["left false", { ...USED, left: false }],
    ["left null", { ...USED, left: null }],
    ["left missing", { error: "photos used", reason: "photos_used" }],
    ["no reason", { error: "photos used", left: 0 }],
    ["photos_used under the hour's error string", { ...USED, error: "photos used this hour" }],
    ["the hour's reason under photos used", { ...USED, reason: "hour_used", limit: 40 }],
  ];
  for (const [what, body] of ODD) {
    it(`429 with ${what}: no photoLimit, onPhotosLeft not called, photos stay on`, async () => {
      const { err, onPhotosLeft } = await refused(429, body);
      expect(err).toMatchObject({ reason: "http", status: 429 });
      expect(err.photoLimit).toBeUndefined();
      expect(onPhotosLeft).not.toHaveBeenCalled();
      expect(visionDisabled()).toBe(false);
    });
  }

  it("the photos_used body under another status gives no photoLimit and no onPhotosLeft (400, 404, 413, 502, 504)", async () => {
    for (const status of [400, 404, 413, 502, 504]) {
      const { err, onPhotosLeft } = await refused(status, USED);
      expect(err).toMatchObject({ reason: "http", status });
      expect(err.photoLimit).toBeUndefined();
      expect(onPhotosLeft).not.toHaveBeenCalled();
    }
  });

  it("five refused photos in a row each reach the server: a 429 never latches", async () => {
    const b = build(() => respond(429, USED));
    for (let n = 0; n < 5; n++) await b.describe(INPUT).catch(() => {});
    expect(b.fetchImpl).toHaveBeenCalledTimes(5);
    expect(b.onPhotosLeft).toHaveBeenCalledTimes(5);
    expect(visionDisabled()).toBe(false);
  });

  for (const status of [401, 403, 503]) {
    it(`${status} still latches, even with the photos_used body, and carries no photoLimit and no onPhotosLeft`, async () => {
      const b = build(() => respond(status, USED));
      const err = await b.describe(INPUT).catch((e: unknown) => e) as VisionError;
      expect(err).toMatchObject({ reason: "http", status });
      expect(err.photoLimit).toBeUndefined();
      expect(b.onPhotosLeft).not.toHaveBeenCalled();
      expect(visionDisabled()).toBe(true);
      await expect(b.describe(INPUT)).rejects.toMatchObject({ reason: "latched", status });
      expect(b.fetchImpl).toHaveBeenCalledTimes(1);
    });
  }
});

describe("the hour's and the trial's answers (`hour_used`, `trial_used`) are still read, and the team build's 429 is today's", () => {
  it("the hour's 429 still gives {hour, minutes} and the trial's {trial, limit}; neither calls onPhotosLeft", async () => {
    const hour = await refused(429, { error: "photos used this hour", reason: "hour_used", limit: 200, retryAfterS: 1500 });
    expect(hour.err.photoLimit).toEqual({ kind: "hour", minutes: 25 });
    expect(hour.onPhotosLeft).not.toHaveBeenCalled();
    const meeting = await refused(429, { error: "photos used this hour", reason: "hour_used", limit: 200 });
    expect(meeting.err.photoLimit).toEqual({ kind: "meeting" });
    const trial = await refused(429, { error: "trial photos used", reason: "trial_used", limit: 20 });
    expect(trial.err.photoLimit).toEqual({ kind: "trial", limit: 20 });
    expect(trial.onPhotosLeft).not.toHaveBeenCalled();
  });

  it("429 {\"error\":\"rate limited\"}: the same VisionError, the same trace line, no latch, no onPhotosLeft, the next photo sent", async () => {
    const { describe: d, err, fetchImpl, onTrace, onPhotosLeft } = await refused(429, { error: "rate limited" });
    expect(err).toMatchObject({ reason: "http", status: 429, error: "rate limited" });
    expect(err.photoLimit).toBeUndefined();
    expect(err.message).toBe("vision describe: http 429");
    expect(linesAt(onTrace, "error")).toEqual([{
      at: "error", takenAt: TAKEN.toISOString(), bytes: PNG.byteLength, reason: "http", status: 429, error: "rate limited",
      wireBytes: PNG.byteLength, reencoded: false, tail: 1,
    }]);
    expect(onPhotosLeft).not.toHaveBeenCalled();
    expect(visionDisabled()).toBe(false);
    await d(INPUT).catch(() => {});
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
