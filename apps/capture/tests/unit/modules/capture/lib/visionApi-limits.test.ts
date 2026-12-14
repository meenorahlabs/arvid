// The meeting server's two photo-limit answers (HTTP 429 from the describe
// route, routers/vision.py): what the describer reads from them and what it
// leaves alone. The limit travels as a typed value on the VisionError
// (`photoLimit`), never as error text; an answer the contract does not name
// exactly gives today's failure, and a 429 never turns photos off. Fake
// fetch and fake encoder; the live endpoint is never called.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  VisionError, _resetVisionStateForTests, makeDescribeImage, visionDisabled, type VisionDeps,
} from "@/modules/capture/lib/visionApi";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const TAKEN = new Date("2026-09-08T10:31:04.000Z");
const INPUT = { bytes: PNG, mime: "image/png", takenAt: TAKEN };

const HOUR = { error: "photos used this hour", reason: "hour_used", limit: 40, retryAfterS: 1500 };
const MEETING = { error: "photos used this hour", reason: "hour_used", limit: 40 };
const TRIAL = { error: "trial photos used", reason: "trial_used", limit: 20 };

function respond(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** A describer whose every call gets a fresh copy of the same answer. */
function build(answer: () => Response) {
  const fetchImpl = vi.fn(async () => answer());
  const onTrace = vi.fn();
  const deps: VisionDeps = {
    baseUrl: "https://gw.example.test", token: "tok-test", lang: "en",
    context: () => ({ history: [{ kind: "source", text: "the second slide" }], name: "Quarterly review", topic: "Budgets" }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    encode: async (bytes, mime) => ({ bytes, mime, reencoded: false }),
    onTrace,
  };
  return { describe: makeDescribeImage(deps), fetchImpl, onTrace };
}

async function refused(status: number, body: unknown, headers?: Record<string, string>) {
  const b = build(() => respond(status, body, headers));
  const err = await b.describe(INPUT).then(() => null, (e: unknown) => e);
  return { ...b, err: err as VisionError };
}

const errorLines = (onTrace: ReturnType<typeof vi.fn>) =>
  onTrace.mock.calls
    .filter(([t, d]) => t === "vision" && (d as { at: string }).at === "error")
    .map(([, d]) => d as Record<string, unknown>);

// The latch is module state: a 401/403/503 in one test would refuse every
// later photo in the file.
beforeEach(() => { _resetVisionStateForTests(); });

describe("the hour's answer", () => {
  it("429 hour_used with seconds: a VisionError http/429 with the known error string and photoLimit {hour, minutes}; photos stay on", async () => {
    const { err } = await refused(429, HOUR, { "Retry-After": "1500" });
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "http", status: 429, error: "photos used this hour" });
    expect(err.photoLimit).toEqual({ kind: "hour", minutes: 25 });
    expect(visionDisabled()).toBe(false);
  });

  // minutes = ceil(seconds / 60): computed once, here, and at least 1 over the whole range.
  const MINUTES: Array<[seconds: number, minutes: number]> = [
    [1, 1], [59, 1], [60, 1], [61, 2], [119, 2], [120, 2], [121, 3], [3599, 60], [3600, 60],
  ];
  for (const [seconds, minutes] of MINUTES) {
    it(`retryAfterS ${seconds} → ${minutes} minute${minutes === 1 ? "" : "s"}`, async () => {
      const { err } = await refused(429, { ...HOUR, retryAfterS: seconds });
      expect(err.photoLimit).toEqual({ kind: "hour", minutes });
    });
  }

  it("429 hour_used without seconds (the meeting ends before its next hour): photoLimit {meeting}", async () => {
    const { err } = await refused(429, MEETING);
    expect(err).toMatchObject({ reason: "http", status: 429, error: "photos used this hour" });
    expect(err.photoLimit).toEqual({ kind: "meeting" });
  });

  it("the seconds are read from the body only: a Retry-After header without retryAfterS is still {meeting}", async () => {
    const { err } = await refused(429, MEETING, { "Retry-After": "600" });
    expect(err.photoLimit).toEqual({ kind: "meeting" });
  });
});

describe("the trial's answer", () => {
  it("429 trial_used: the known error string and photoLimit {trial, limit}; photos stay on", async () => {
    const { err } = await refused(429, TRIAL);
    expect(err).toMatchObject({ reason: "http", status: 429, error: "trial photos used" });
    expect(err.photoLimit).toEqual({ kind: "trial", limit: 20 });
    expect(visionDisabled()).toBe(false);
  });

  it("the range's edges: limit 1 and limit 1000 are read", async () => {
    expect((await refused(429, { ...TRIAL, limit: 1 })).err.photoLimit).toEqual({ kind: "trial", limit: 1 });
    expect((await refused(429, { ...TRIAL, limit: 1000 })).err.photoLimit).toEqual({ kind: "trial", limit: 1000 });
  });

  it("limit 0 (a zone whose trial has no photos) is outside 1-1000: today's failure, the error string still known", async () => {
    const { err } = await refused(429, { ...TRIAL, limit: 0 });
    expect(err).toMatchObject({ reason: "http", status: 429, error: "trial photos used" });
    expect(err.photoLimit).toBeUndefined();
  });
});

describe("anything the contract does not name exactly is today's failure", () => {
  const ODD: Array<[what: string, body: Record<string, unknown>]> = [
    ["retryAfterS 0", { ...HOUR, retryAfterS: 0 }],
    ["retryAfterS 3601", { ...HOUR, retryAfterS: 3601 }],
    ["retryAfterS -60", { ...HOUR, retryAfterS: -60 }],
    ["retryAfterS 1.5", { ...HOUR, retryAfterS: 1.5 }],
    ["retryAfterS \"60\"", { ...HOUR, retryAfterS: "60" }],
    ["retryAfterS null", { ...HOUR, retryAfterS: null }],
    ["hour limit 0", { ...HOUR, limit: 0 }],
    ["hour limit 1001", { ...HOUR, limit: 1001 }],
    ["hour limit \"40\"", { ...HOUR, limit: "40" }],
    ["hour limit missing", { error: "photos used this hour", reason: "hour_used", retryAfterS: 1500 }],
    ["trial limit 1001", { ...TRIAL, limit: 1001 }],
    ["trial limit 2.5", { ...TRIAL, limit: 2.5 }],
    ["trial limit true", { ...TRIAL, limit: true }],
    ["trial limit missing", { error: "trial photos used", reason: "trial_used" }],
    ["an unknown reason", { ...HOUR, reason: "minute_used" }],
    ["no reason", { error: "photos used this hour", limit: 40, retryAfterS: 1500 }],
    ["hour_used under the trial's error string", { ...HOUR, error: "trial photos used" }],
    ["trial_used under the hour's error string", { ...TRIAL, error: "photos used this hour" }],
  ];
  for (const [what, body] of ODD) {
    it(`429 with ${what}: no photoLimit, still http/429 with its known error string, photos stay on`, async () => {
      const { err } = await refused(429, body);
      expect(err).toBeInstanceOf(VisionError);
      expect(err).toMatchObject({ reason: "http", status: 429, error: body.error });
      expect(err.photoLimit).toBeUndefined();
      expect(visionDisabled()).toBe(false);
    });
  }

  it("a 429 whose body is not a JSON object (text, an array, null): no photoLimit", async () => {
    for (const body of ["Too Many Requests", [HOUR], null]) {
      const { err } = await refused(429, body);
      expect(err).toMatchObject({ reason: "http", status: 429 });
      expect(err.photoLimit).toBeUndefined();
    }
  });

  it("a limit body under any other status gives no photoLimit (400, 404, 413, 502, 504)", async () => {
    for (const status of [400, 404, 413, 502, 504]) {
      const { err } = await refused(status, HOUR);
      expect(err).toMatchObject({ reason: "http", status });
      expect(err.photoLimit).toBeUndefined();
    }
    expect(visionDisabled()).toBe(false);
  });
});

describe("the team build's answer — 429 {\"error\":\"rate limited\"} with no reason — is exactly today's", () => {
  it("the same VisionError, the same trace line, no latch, and the next photo is sent", async () => {
    const { describe: d, err, fetchImpl, onTrace } = await refused(429, { error: "rate limited" });
    expect(err).toMatchObject({ reason: "http", status: 429, error: "rate limited" });
    expect(err.photoLimit).toBeUndefined();
    expect(err.message).toBe("vision describe: http 429");
    expect(errorLines(onTrace)).toEqual([{
      at: "error", takenAt: TAKEN.toISOString(), bytes: PNG.byteLength, reason: "http", status: 429, error: "rate limited",
      wireBytes: PNG.byteLength, reencoded: false, tail: 1,
    }]);
    expect(visionDisabled()).toBe(false);
    await d(INPUT).catch(() => {});
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("the trace keeps the status, the known error string and the reason — nothing else from the body", () => {
  it("hour_used: one line with limitReason; no seconds, no figure, no minutes", async () => {
    const { onTrace } = await refused(429, HOUR, { "Retry-After": "1500" });
    expect(errorLines(onTrace)).toEqual([{
      at: "error", takenAt: TAKEN.toISOString(), bytes: PNG.byteLength, reason: "http", status: 429,
      error: "photos used this hour", limitReason: "hour_used",
      wireBytes: PNG.byteLength, reencoded: false, tail: 1,
    }]);
  });

  it("trial_used: the same line with limitReason trial_used", async () => {
    const { onTrace } = await refused(429, TRIAL);
    expect(errorLines(onTrace)).toEqual([{
      at: "error", takenAt: TAKEN.toISOString(), bytes: PNG.byteLength, reason: "http", status: 429,
      error: "trial photos used", limitReason: "trial_used",
      wireBytes: PNG.byteLength, reencoded: false, tail: 1,
    }]);
  });

  it("a known reason with an odd field is still traced by its reason, and the odd field is not", async () => {
    const { err, onTrace } = await refused(429, { ...HOUR, retryAfterS: 0 });
    expect(err.photoLimit).toBeUndefined();
    expect(errorLines(onTrace)[0]).toMatchObject({ status: 429, error: "photos used this hour", limitReason: "hour_used" });
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("retryAfterS");
  });

  it("an unknown reason and other body text never reach the trace or the error", async () => {
    for (const body of [{ ...HOUR, reason: "Quarterly review" }, { ...HOUR, note: "the second slide" }]) {
      _resetVisionStateForTests();
      const { err, onTrace } = await refused(429, body);
      const all = JSON.stringify(onTrace.mock.calls) + JSON.stringify({ ...err }) + err.message;
      expect(all).not.toContain("Quarterly review");
      expect(all).not.toContain("the second slide");
    }
    const { onTrace } = await refused(429, { ...HOUR, reason: "Quarterly review" });
    expect(errorLines(onTrace)[0]).not.toHaveProperty("limitReason");
  });

  it("the error's message carries no figure: 'vision describe: http 429' for both answers", async () => {
    expect((await refused(429, HOUR)).err.message).toBe("vision describe: http 429");
    expect((await refused(429, TRIAL)).err.message).toBe("vision describe: http 429");
  });
});

describe("the latch: a limit never, 401/403/503 still", () => {
  it("five limited photos in a row each reach the server", async () => {
    const b = build(() => respond(429, HOUR));
    for (let n = 0; n < 5; n++) await b.describe(INPUT).catch(() => {});
    expect(b.fetchImpl).toHaveBeenCalledTimes(5);
    expect(visionDisabled()).toBe(false);
  });

  for (const status of [401, 403, 503]) {
    it(`${status} still latches, even with a limit's body, and carries no photoLimit`, async () => {
      const b = build(() => respond(status, HOUR));
      const err = await b.describe(INPUT).catch((e: unknown) => e) as VisionError;
      expect(err).toMatchObject({ reason: "http", status });
      expect(err.photoLimit).toBeUndefined();
      expect(visionDisabled()).toBe(true);
      await expect(b.describe(INPUT)).rejects.toMatchObject({ reason: "latched", status });
      expect(b.fetchImpl).toHaveBeenCalledTimes(1);
    });
  }
});
