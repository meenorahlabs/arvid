// The describe body for a screenshot (Ruling 11): today's body with
// "kind": "screenshot" added; a photo's body is exactly today's, with no kind
// key. The answer keeps its shape (`description` holds the reading, line breaks
// and all). "invalid kind" is one of the route's known errors (a 400, which
// gives the slot back on the server and latches nothing here). The trace says
// a screenshot was described and never carries its text.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VisionError, _resetVisionStateForTests, makeDescribeImage, visionDisabled } from "@/modules/capture/lib/visionApi";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const TAKEN = new Date("2026-09-08T10:31:04.000Z");
const PHOTO = { bytes: PNG, mime: "image/png", takenAt: TAKEN };
const SHOT = { ...PHOTO, kind: "screenshot" as const };
const READING = "A spreadsheet of Q3 prices by product.\nProduct | Q3 | Q4\nBasic | 420 | 450";
const OK = { description: READING, vendor: "vertex_vision", region: "europe-west1", model: "gemini-test", latencyMs: 912 };

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function build(answer: () => Response) {
  const fetchImpl = vi.fn(async () => answer());
  const onTrace = vi.fn();
  const describe = makeDescribeImage({
    baseUrl: "https://gw.example.test", token: "tok-test", lang: "en",
    path: "/api/events/m-0123456789abcdef0123456789abcdef/describe",
    context: () => ({ history: [{ kind: "source", text: "the price list" }], name: "Quarterly review" }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    encode: async (bytes, mime) => ({ bytes, mime, reencoded: false }),
    onTrace,
  });
  return { describe, fetchImpl, onTrace };
}
const bodyOf = (f: ReturnType<typeof vi.fn>) => JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
const visionLines = (onTrace: ReturnType<typeof vi.fn>) =>
  onTrace.mock.calls.filter(([t]) => t === "vision").map(([, d]) => d as Record<string, unknown>);

beforeEach(() => { _resetVisionStateForTests(); });

describe("the describe body", () => {
  it("a screenshot's body is the photo's body with kind 'screenshot' added; a photo's body has exactly today's four keys", async () => {
    const shot = build(() => respond(200, OK));
    const photo = build(() => respond(200, OK));
    await shot.describe(SHOT);
    await photo.describe(PHOTO);
    const photoBody = bodyOf(photo.fetchImpl);
    expect(Object.keys(photoBody).sort()).toEqual(["context", "image", "lang", "mime"]);
    expect(bodyOf(shot.fetchImpl)).toEqual({ ...photoBody, kind: "screenshot" });
  });

  it("the reading comes back as the server wrote it, line breaks and all", async () => {
    const b = build(() => respond(200, OK));
    await expect(b.describe(SHOT)).resolves.toEqual({ text: READING, model: "gemini-test" });
  });
});

describe("400 invalid kind", () => {
  it("rejects with a VisionError naming the known error; the trace names it; nothing latches", async () => {
    const b = build(() => respond(400, { error: "invalid kind" }));
    const err = await b.describe(SHOT).then(() => null, (e: unknown) => e as VisionError);
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "http", status: 400, error: "invalid kind" });
    expect(visionLines(b.onTrace)).toEqual([expect.objectContaining({ at: "error", status: 400, error: "invalid kind" })]);
    expect(visionDisabled()).toBe(false);
  });
});

describe("the trace", () => {
  it("a screenshot's lines say kind 'screenshot' and never carry the reading", async () => {
    const b = build(() => respond(200, OK));
    await b.describe(SHOT);
    expect(visionLines(b.onTrace)).toEqual([expect.objectContaining({ at: "ok", status: 200, kind: "screenshot" })]);
    expect(JSON.stringify(b.onTrace.mock.calls)).not.toContain("Basic | 420");
  });

  it("a photo's lines have no kind key", async () => {
    const b = build(() => respond(200, OK));
    await b.describe(PHOTO);
    const [line] = visionLines(b.onTrace);
    expect("kind" in line).toBe(false);
  });
});
