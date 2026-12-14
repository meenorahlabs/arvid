// The describer behind the DescribeImage seam (MEE-214 slice 2): one POST to
// /api/vision/describe on the meeting server, through the gateway, with the
// image re-encoded for the wire and the meeting's transcript tail as context.
// The request and response shapes here ARE the wire contract with
// routers/vision.py — its fixed error strings included. Tested against a fake
// fetch and a fake encoder; the live endpoint is never called.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FIELD_MAX_CHARS, NAME_MAX_CHARS, TAIL_MAX_CHARS, TAIL_MAX_LINES, VISION_PATH, VisionError,
  _resetVisionStateForTests, makeDescribeImage, resetVisionLatch, transcriptTail, visionDisabled, wireLang,
  type VisionDeps,
} from "@/modules/capture/lib/visionApi";
import { WIRE_IMAGE_BUDGET_BYTES, GATEWAY_MAX_BODY_BYTES, type WireImage } from "@/modules/capture/lib/imageWire";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TAKEN = new Date("2026-09-08T10:31:04.000Z");
const TOKEN = "tok-secret-9f8e";
const BASE = "https://gw.example.test/some/path?x=1#frag";

const okBody = { description: "A whiteboard with three boxes.", vendor: "gemini", region: "europe-west4", model: "vision-test", latencyMs: 812 };

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A describer over fakes. `encode` defaults to pass-through. */
function build(over: Partial<VisionDeps> = {}) {
  const fetchImpl = vi.fn(async () => respond(200, okBody));
  const onTrace = vi.fn();
  const deps: VisionDeps = {
    baseUrl: BASE, token: TOKEN, lang: "no",
    context: () => ({ history: [{ kind: "source", text: "hello there" }, { kind: "source", text: "second line" }] }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    encode: async (bytes, mime) => ({ bytes, mime, reencoded: false }),
    onTrace,
    ...over,
  };
  return { describe: makeDescribeImage(deps), fetchImpl, onTrace, deps };
}
const lastCall = (f: ReturnType<typeof vi.fn>) => {
  const [url, init] = f.mock.calls.at(-1)! as unknown as [string, RequestInit];
  return { url, init, body: JSON.parse(String(init.body)) };
};
const traced = (onTrace: ReturnType<typeof vi.fn>, at: string) =>
  onTrace.mock.calls.filter(([t, d]) => t === "vision" && (d as { at: string }).at === at).map(([, d]) => d as Record<string, unknown>);
const INPUT = { bytes: PNG, mime: "image/png", takenAt: TAKEN };

// The latch is module state: a 401/403/503 in one test would refuse every
// later photo in the file.
beforeEach(() => { _resetVisionStateForTests(); });

describe("the caps are the server's numbers (routers/vision.py)", () => {
  it("TAIL_MAX_LINES 20, TAIL_MAX_CHARS 500, NAME_MAX_CHARS 200 — a drift here is a 400 for every photo, and every other test would still pass", () => {
    expect([TAIL_MAX_LINES, TAIL_MAX_CHARS, NAME_MAX_CHARS]).toEqual([20, 500, 200]);
  });
});

describe("the route", () => {
  it("without a path the URL is still /api/vision/describe, and a path replaces it", async () => {
    const plain = build();
    await plain.describe(INPUT);
    expect(lastCall(plain.fetchImpl).url).toBe(`https://gw.example.test${VISION_PATH}`);
    const routed = build({ path: "/api/events/m-1/describe" });
    await routed.describe(INPUT);
    expect(lastCall(routed.fetchImpl).url).toBe("https://gw.example.test/api/events/m-1/describe");
  });
});

describe("the request", () => {
  it("POSTs to /api/vision/describe on the gateway (path replaced, query and hash dropped) with the Bearer token and the contract body", async () => {
    const { describe: d, fetchImpl } = build();
    await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN });
    const { url, init, body } = lastCall(fetchImpl);
    expect(url).toBe(`https://gw.example.test${VISION_PATH}`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" });
    expect(body).toEqual({
      mime: "image/png",
      image: btoa(String.fromCharCode(...PNG)),
      lang: "no",
      context: { transcriptTail: ["hello there", "second line"] },
    });
  });

  it("reads the context at CALL time — the tail as of the photo, not as of the describer's construction", async () => {
    let history = [{ kind: "source", text: "first" }];
    const { describe: d, fetchImpl } = build({ context: () => ({ history }) });
    await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN });
    expect(lastCall(fetchImpl).body.context.transcriptTail).toEqual(["first"]);
    history = [...history, { kind: "source", text: "later" }];
    await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN });
    expect(lastCall(fetchImpl).body.context.transcriptTail).toEqual(["first", "later"]);
  });

  it("carries name and topic when given, trimmed and capped at NAME_MAX_CHARS; omits them when blank", async () => {
    const long = "n".repeat(NAME_MAX_CHARS + 50);
    const { describe: d, fetchImpl } = build({ context: () => ({ history: [], name: `  ${long}  `, topic: "O-rings" }) });
    await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN });
    expect(lastCall(fetchImpl).body.context).toEqual({ transcriptTail: [], name: "n".repeat(NAME_MAX_CHARS), topic: "O-rings" });

    const blank = build({ context: () => ({ history: [], name: "   ", topic: "" }) });
    await blank.describe({ bytes: PNG, mime: "image/png", takenAt: TAKEN });
    expect(lastCall(blank.fetchImpl).body.context).toEqual({ transcriptTail: [] });
  });

  it("sends the RE-ENCODED bytes and mime on the wire, hands the encoder the original, and leaves the original untouched", async () => {
    const wire: WireImage = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mime: "image/jpeg", reencoded: true, width: 1600, height: 900 };
    const encode = vi.fn(async () => wire);
    const original = new Uint8Array(PNG);
    const { describe: d, fetchImpl } = build({ encode });
    await d({ bytes: original, mime: "image/png", takenAt: TAKEN });
    expect(encode).toHaveBeenCalledWith(original, "image/png");
    const { body } = lastCall(fetchImpl);
    expect(body.mime).toBe("image/jpeg");
    expect(body.image).toBe(btoa(String.fromCharCode(...wire.bytes)));
    expect(original).toEqual(PNG);
  });

  it("a budget-sized image with the largest allowed context, at JSON's worst byte class, stays under the gateway's body limit", async () => {
    // JSON.stringify's most expensive code point is a C0 control (or a lone
    // surrogate): `\uXXXX`, 6 bytes. A 4-byte emoji model understates by
    // ~21 KB. trim() leaves U+0001 alone, so every slot is filled.
    const worst = "\u0001";
    const big = new Uint8Array(WIRE_IMAGE_BUDGET_BYTES).fill(0xab);
    const line = worst.repeat(TAIL_MAX_CHARS);
    const history = Array.from({ length: TAIL_MAX_LINES }, () => ({ kind: "source", text: line }));
    const { describe: d, fetchImpl } = build({
      context: () => ({ history, name: worst.repeat(NAME_MAX_CHARS), topic: worst.repeat(NAME_MAX_CHARS) }),
    });
    await d({ bytes: big, mime: "image/png", takenAt: TAKEN });
    const { init, body } = lastCall(fetchImpl);
    expect(body.context.transcriptTail).toHaveLength(TAIL_MAX_LINES);
    const bytes = new TextEncoder().encode(String(init.body)).byteLength;
    // Non-vacuous: the escaped tail alone is 60 000 bytes on top of the base64.
    expect(bytes).toBeGreaterThan(Math.ceil(WIRE_IMAGE_BUDGET_BYTES / 3) * 4 + TAIL_MAX_LINES * TAIL_MAX_CHARS * 6);
    expect(bytes).toBeLessThan(GATEWAY_MAX_BODY_BYTES);
  });

  it("a wire image the gateway would refuse never leaves the machine: body-too-large, no fetch — the client's own copy of the 900 000 limit", async () => {
    // An encoder that ignores the budget (or a future budget bump past the
    // gateway limit): the body would be ~955 KB.
    const encode = vi.fn(async () => ({ bytes: new Uint8Array(700 * 1024).fill(1), mime: "image/jpeg", reencoded: true }));
    const { describe: d, fetchImpl, onTrace } = build({ encode });
    const err = await d(INPUT).catch((e) => e);
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "encode", error: "body-too-large" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(traced(onTrace, "error")).toEqual([expect.objectContaining({ reason: "encode", error: "body-too-large", wireBytes: 700 * 1024 })]);
  });
});

describe("the response", () => {
  it("maps description → text and model → model, and traces the outcome classified — never the text", async () => {
    const { describe: d, onTrace } = build();
    const out = await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN });
    expect(out).toEqual({ text: "A whiteboard with three boxes.", model: "vision-test" });
    expect(traced(onTrace, "ok")).toEqual([{
      at: "ok", takenAt: TAKEN.toISOString(), status: 200,
      latencyMs: 812,
      bytes: PNG.byteLength, wireBytes: PNG.byteLength, reencoded: false, tail: 2,
    }]);
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("whiteboard");
  });

  it("the model is a server-supplied string, capped at FIELD_MAX_CHARS; vendor, region and model never reach the trace", async () => {
    const long = "m".repeat(FIELD_MAX_CHARS + 40);
    const { describe: d, onTrace } = build({ fetchImpl: vi.fn(async () => respond(200, { ...okBody, vendor: long, region: long, model: long })) as unknown as typeof fetch });
    const out = await d(INPUT);
    expect(out.model).toBe("m".repeat(FIELD_MAX_CHARS));
    expect(["vendor", "region", "model"].filter((k) => k in traced(onTrace, "ok")[0])).toEqual([]);
  });

  it("no model in the answer: no model key (the hook records the field only when present)", async () => {
    const { describe: d } = build({ fetchImpl: vi.fn(async () => respond(200, { description: "Text.", model: "" })) as unknown as typeof fetch });
    const out = await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN });
    expect(out).toEqual({ text: "Text." });
    expect("model" in out).toBe(false);   // toEqual alone would accept `model: undefined`
  });

  it("a 200 without a string description — or not JSON at all — is bad-response, not a blank description", async () => {
    const noDesc = build({ fetchImpl: vi.fn(async () => respond(200, { vendor: "gemini" })) as unknown as typeof fetch });
    await expect(noDesc.describe({ bytes: PNG, mime: "image/png", takenAt: TAKEN }))
      .rejects.toMatchObject({ reason: "bad-response", status: 200 });
    const html = build({ fetchImpl: vi.fn(async () => new Response("<html>gateway</html>", { status: 200 })) as unknown as typeof fetch });
    await expect(html.describe({ bytes: PNG, mime: "image/png", takenAt: TAKEN }))
      .rejects.toMatchObject({ reason: "bad-response", status: 200 });
    expect(traced(html.onTrace, "error")).toEqual([expect.objectContaining({ reason: "bad-response", status: 200 })]);
  });
});

describe("the server's error statuses (routers/vision.py)", () => {
  const CASES: Array<[status: number, body: unknown, error: string | undefined, extra?: Record<string, unknown>]> = [
    [401, { error: "customer token required" }, "customer token required"],   // server_app/auth.py require_customer
    [403, { error: "vision capability required" }, "vision capability required"],
    [503, { error: "vision not configured" }, "vision not configured"],
    [503, { error: "vision credentials missing" }, "vision credentials missing"],
    [429, { error: "rate limited" }, "rate limited"],
    [400, { error: "invalid mime" }, "invalid mime"],
    [400, { error: "invalid image" }, "invalid image"],
    [400, { error: "invalid lang" }, "invalid lang"],
    [400, { error: "invalid context" }, "invalid context"],
    [413, { error: "image too large", maxBytes: 614400 }, "image too large", { maxBytes: 614400 }],
    [413, { error: "body too large" }, "body too large"],
    [502, { error: "vision vendor error" }, "vision vendor error"],
    [504, { error: "vision timeout" }, "vision timeout"],
    [404, "Not Found", undefined],   // a server without the route yet — not JSON
  ];
  for (const [status, body, error, extra] of CASES) {
    it(`${status} ${JSON.stringify(body)} → VisionError http/${status}${error ? ` "${error}"` : ""}`, async () => {
      const fetchImpl = vi.fn(async () => typeof body === "string"
        ? new Response(body, { status }) : respond(status, body));
      const { describe: d, onTrace } = build({ fetchImpl: fetchImpl as unknown as typeof fetch });
      const err = await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN }).catch((e) => e);
      expect(err).toBeInstanceOf(VisionError);
      expect(err).toMatchObject({ reason: "http", status, ...(error ? { error } : {}), ...(extra ?? {}) });
      if (!error) expect(err.error).toBeUndefined();
      const [line] = traced(onTrace, "error");
      expect(line).toEqual({
        at: "error", takenAt: TAKEN.toISOString(), reason: "http", status,
        ...(error ? { error } : {}), ...(extra ?? {}),
        bytes: PNG.byteLength, wireBytes: PNG.byteLength, reencoded: false, tail: 2,
        // 401/403/503 also trip the session latch, and the line says so.
        ...([401, 403, 503].includes(status) ? { latched: true } : {}),
      });
      expect(visionDisabled()).toBe([401, 403, 503].includes(status));
    });
  }

  it("a 503 'vision not configured' and a 502 'vision vendor error' are DIFFERENT lines in the trace — the server has no vendor vs the vendor failed", async () => {
    const notConfigured = build({ fetchImpl: vi.fn(async () => respond(503, { error: "vision not configured" })) as unknown as typeof fetch });
    const vendorFailed = build({ fetchImpl: vi.fn(async () => respond(502, { error: "vision vendor error" })) as unknown as typeof fetch });
    // 502 first: the 503 latches the session, and a latched second call would
    // be refused before it could produce its own line.
    await vendorFailed.describe({ bytes: PNG, mime: "image/png", takenAt: TAKEN }).catch(() => {});
    await notConfigured.describe({ bytes: PNG, mime: "image/png", takenAt: TAKEN }).catch(() => {});
    const a = traced(notConfigured.onTrace, "error")[0];
    const b = traced(vendorFailed.onTrace, "error")[0];
    expect(a).toMatchObject({ status: 503, error: "vision not configured" });
    expect(b).toMatchObject({ status: 502, error: "vision vendor error" });
    expect(a.status).not.toBe(b.status);
    expect(a.error).not.toBe(b.error);
  });

  it("an error string the contract does not name never reaches the trace or the thrown message — only the status does", async () => {
    const leak = "Traceback: /srv/app/vision.py line 12 key=AIza-secret";
    const { describe: d, onTrace } = build({ fetchImpl: vi.fn(async () => respond(500, { error: leak })) as unknown as typeof fetch });
    const err = await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN }).catch((e) => e);
    expect(err).toMatchObject({ reason: "http", status: 500 });
    expect(err.error).toBeUndefined();
    expect(String(err.message)).not.toContain("secret");
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("secret");
  });

  it("a fetch that throws is 'network'; no line ever carries the URL or the token", async () => {
    const { describe: d, onTrace } = build({ fetchImpl: vi.fn(async () => { throw new TypeError(`fetch failed ${BASE} ${TOKEN}`); }) as unknown as typeof fetch });
    const err = await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN }).catch((e) => e);
    expect(err).toBeInstanceOf(VisionError);
    expect(err.reason).toBe("network");
    expect(err.status).toBeUndefined();
    expect(String(err.message)).not.toContain("gw.example.test");
    expect(String(err.message)).not.toContain(TOKEN);
    expect(traced(onTrace, "error")).toEqual([expect.objectContaining({ reason: "network" })]);
    const all = JSON.stringify(onTrace.mock.calls);
    expect(all).not.toContain("gw.example.test");
    expect(all).not.toContain(TOKEN);
  });

  it("an image that cannot be made to fit never leaves the machine: 'encode', with the wire reason, and no fetch", async () => {
    const { WireImageError } = await import("@/modules/capture/lib/imageWire");
    const { describe: d, fetchImpl, onTrace } = build({ encode: async () => { throw new WireImageError("too-large"); } });
    const err = await d({ bytes: PNG, mime: "image/png", takenAt: TAKEN }).catch((e) => e);
    expect(err).toBeInstanceOf(VisionError);
    expect(err).toMatchObject({ reason: "encode", error: "too-large" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(traced(onTrace, "error")).toEqual([{
      at: "error", takenAt: TAKEN.toISOString(), reason: "encode", error: "too-large", bytes: PNG.byteLength,
    }]);
  });
});

describe("the session latch — 401/403/503 judge the credentials or the server, not the photo (sync-api's shape)", () => {
  // vision.py reads and parses the whole body (a Depends) BEFORE the
  // capability check, so without a latch a customer whose token lacks
  // `vision` — the rollout window before it is granted — uploads every
  // photo in full to earn a 403 each time. A 401 short-circuits on the
  // server, but is the same verdict on the token.
  for (const [status, error] of [[401, "customer token required"], [403, "vision capability required"], [503, "vision not configured"]] as const) {
    it(`${status} latches: the next photo is refused before encoding or fetching — reason latched, with the status that tripped it`, async () => {
      const fetchImpl = vi.fn(async () => respond(status, { error }));
      const encode = vi.fn(async (bytes: Uint8Array, mime: string) => ({ bytes, mime, reencoded: false }));
      const { describe: d, onTrace } = build({ fetchImpl: fetchImpl as unknown as typeof fetch, encode });
      await expect(d(INPUT)).rejects.toMatchObject({ reason: "http", status, error });
      expect(visionDisabled()).toBe(true);
      expect(traced(onTrace, "error")[0]).toMatchObject({ reason: "http", status, latched: true });

      const err = await d(INPUT).catch((e) => e);
      expect(err).toBeInstanceOf(VisionError);
      expect(err).toMatchObject({ reason: "latched", status });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(encode).toHaveBeenCalledTimes(1);
      expect(traced(onTrace, "error")[1]).toEqual({ at: "error", takenAt: TAKEN.toISOString(), bytes: PNG.byteLength, reason: "latched", status });
    });
  }

  it("429, 400, 413, 502, 504, 404, a network failure and a bad response do NOT latch — the next photo is tried", async () => {
    const answers = [
      respond(429, { error: "rate limited" }), respond(400, { error: "invalid image" }),
      respond(413, { error: "image too large", maxBytes: 614400 }), respond(502, { error: "vision vendor error" }),
      respond(504, { error: "vision timeout" }), new Response("Not Found", { status: 404 }),
      null, new Response("<html/>", { status: 200 }),
    ];
    let i = 0;
    const fetchImpl = vi.fn(async () => { const a = answers[i++]; if (a === null) throw new TypeError("fetch failed"); return a; });
    const { describe: d } = build({ fetchImpl: fetchImpl as unknown as typeof fetch });
    for (let n = 0; n < answers.length; n++) {
      await d(INPUT).catch(() => {});
      expect(visionDisabled()).toBe(false);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(answers.length);
  });

  it("the latch is session-wide — a describer built later is refused too — and resetVisionLatch retires it (a credential edit)", async () => {
    const first = build({ fetchImpl: vi.fn(async () => respond(403, { error: "vision capability required" })) as unknown as typeof fetch });
    await first.describe(INPUT).catch(() => {});
    const second = build();   // fresh settings, same session
    await expect(second.describe(INPUT)).rejects.toMatchObject({ reason: "latched", status: 403 });
    expect(second.fetchImpl).not.toHaveBeenCalled();
    resetVisionLatch();
    expect(visionDisabled()).toBe(false);
    await expect(second.describe(INPUT)).resolves.toMatchObject({ text: okBody.description });
    expect(second.fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("wireLang — the server's [a-z]{2,3}", () => {
  it("lowercases the primary subtag; anything the regex would refuse becomes 'en' rather than a 400", () => {
    expect(wireLang("no")).toBe("no");
    expect(wireLang("NO")).toBe("no");
    expect(wireLang("nb-NO")).toBe("nb");
    expect(wireLang("zh-Hans")).toBe("zh");
    expect(wireLang("ast")).toBe("ast");
    expect(wireLang("")).toBe("en");
    expect(wireLang("x")).toBe("en");
    expect(wireLang("abcd")).toBe("en");
    expect(wireLang("n0")).toBe("en");
  });
});

describe("transcriptTail — what the describer is told was being said", () => {
  it("takes SOURCE lines only (translations are the model's own output), the last TAIL_MAX_LINES, blank lines dropped", () => {
    const history = [
      { kind: "translation", text: "hallo der", lang: "no" },
      ...Array.from({ length: TAIL_MAX_LINES + 5 }, (_, i) => ({ kind: "source", text: `line ${i}` })),
      { kind: "source", text: "   " },
      { kind: "translation", text: "never", lang: "en" },
    ];
    const tail = transcriptTail(history);
    expect(tail).toHaveLength(TAIL_MAX_LINES);
    expect(tail[0]).toBe("line 5");
    expect(tail.at(-1)).toBe(`line ${TAIL_MAX_LINES + 4}`);
    expect(tail.join("\n")).not.toContain("hallo");
    expect(tail.join("\n")).not.toContain("never");
  });

  it("prefixes YOU: / THEM: in a dual meeting — the transcript.txt convention — and trims each line", () => {
    expect(transcriptTail([
      { kind: "source", text: " we should order the seal ", speaker: "you" },
      { kind: "source", text: "which size?", speaker: "them" },
      { kind: "source", text: "no tag" },
    ])).toEqual(["YOU: we should order the seal", "THEM: which size?", "no tag"]);
  });

  it("caps each line at TAIL_MAX_CHARS code points — a surrogate pair is never split", () => {
    const emoji = "\u{1F600}";
    const line = emoji.repeat(TAIL_MAX_CHARS + 3);
    const [out] = transcriptTail([{ kind: "source", text: line }]);
    expect(Array.from(out)).toHaveLength(TAIL_MAX_CHARS);
    expect(out).toBe(emoji.repeat(TAIL_MAX_CHARS));
    // With the prefix counted: the SERVER measures the whole string.
    const [tagged] = transcriptTail([{ kind: "source", text: "a".repeat(TAIL_MAX_CHARS + 10), speaker: "you" }]);
    expect(Array.from(tagged)).toHaveLength(TAIL_MAX_CHARS);
    expect(tagged.startsWith("YOU: ")).toBe(true);
  });
});
