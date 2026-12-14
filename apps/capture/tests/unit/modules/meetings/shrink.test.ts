// @vitest-environment jsdom
// The shrinker (lib/shrink.ts): a meeting picture's preview as a small copy made in the window. The copy fits inside
// 336 × 224, keeps its shape and is never larger (each side at least 1 px), JPEG at 0.85 on white, made from an <img>
// decode with one draw at the target size; a picture that already fits is its own preview. Every step lets go of what
// it made on every path (the image's src removed, the decode URL revoked, the canvas set to 0 × 0), counted as live
// pixels over stand-ins (fakeShrink.ts): 0 after every job, never more than one full decode plus the small canvas. A
// failure answers the original and logs nothing. Jobs run one at a time through a queue, in the order they came; a job
// dropped before its turn is never read and leaves at once, and dropping any other job changes nothing for the rest; a
// job past its limit is let go by the queue, answers once with the original (as today's preview; a stalled read answers
// when it comes back, never decoded) and never again, and the queue moves on. The browser's own parts are checked over
// jsdom's elements with the decode and canvas stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  JOB_LIMIT_MS, PREVIEW_HEIGHT, PREVIEW_QUALITY, PREVIEW_TYPE, PREVIEW_WIDTH,
  browserDeps, fitPreview, makeShrinkQueue, shrinkPicture, type Preview, type ShrinkQueue,
} from "@/modules/meetings/lib/shrink";
import { ONE_4K_JOB, fakeShrink } from "./fakeShrink";

const BYTES = new Uint8Array([1, 2, 3]);
const original = () => new Blob([BYTES], { type: "image/png" });

let f: ReturnType<typeof fakeShrink>;
let made: Array<{ url: string; blob: Blob }>;
let revoked: string[];
let spies: Array<ReturnType<typeof vi.spyOn>>;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;

beforeEach(() => {
  f = fakeShrink();
  made = [];
  revoked = [];
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:test/${made.length + 1}`;
    made.push({ url, blob });
    f.steps.push(`create ${url}`);
    return url;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
    f.steps.push(`revoke ${url}`);
  }) as typeof URL.revokeObjectURL;
  spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
});
afterEach(() => {
  vi.useRealTimers();
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  vi.restoreAllMocks();
});

const logged = () =>
  spies.flatMap((s) => s.mock.calls.flat()).map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ""}` : String(a))).join("\n");
const at = (step: string) => {
  const i = f.steps.indexOf(step);
  if (i < 0) throw new Error(`no step "${step}" in ${JSON.stringify(f.steps)}`);
  return i;
};
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
};
const micro = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};
// Everything made is let go: an image whose src was set had it removed exactly once, every decode URL is revoked
// exactly once, every canvas is 0 × 0, and no pixel is live.
function expectLetGo() {
  for (const img of f.images) {
    if (img.srcs.length > 0) expect(img.removed).toBe(1);
    else expect(img.removed).toBeLessThanOrEqual(1);
  }
  expect([...revoked].sort()).toEqual(made.map((m) => m.url).sort());
  expect(new Set(revoked).size).toBe(revoked.length);
  for (const c of f.canvases) expect([c.width, c.height]).toEqual([0, 0]);
  expect(f.live).toBe(0);
}

describe("the fit rule", () => {
  it("fits inside 336 × 224, keeps the shape and is never larger; every side is at least 1 px", () => {
    expect([PREVIEW_WIDTH, PREVIEW_HEIGHT, PREVIEW_TYPE, PREVIEW_QUALITY]).toEqual([336, 224, "image/jpeg", 0.85]);
    const cases: Array<[number, number, number, number]> = [
      [3840, 2160, 336, 189], [1080, 1920, 126, 224], [2880, 1800, 336, 210], [1000, 900, 249, 224],
      [300, 200, 300, 200], [336, 224, 336, 224], [337, 224, 336, 223], [20000, 10, 336, 1], [10, 20000, 1, 224], [1, 1, 1, 1],
    ];
    for (const [w, h, ew, eh] of cases) expect(fitPreview(w, h), `${w} × ${h}`).toEqual({ width: ew, height: eh });
  });
});

describe("one preview", () => {
  it("a 4K screenshot becomes a 336 × 189 JPEG at 0.85: one decode, a white canvas of that size, one draw at that size with high smoothing", async () => {
    const blob = original();
    const p = await shrinkPicture(blob, f.deps);
    expect(p.blob).toBe(f.small[0]);
    expect(p.blob.type).toBe("image/jpeg");
    expect(p.size).toEqual({ width: 3840, height: 2160 });
    expect(made).toHaveLength(1);
    expect(made[0].blob).toBe(blob);
    expect(f.images).toHaveLength(1);
    expect(f.images[0].srcs).toEqual([made[0].url]);
    expect(f.images[0].decodeCalls).toBe(1);
    expect(f.canvases).toHaveLength(1);
    const fill = at("fillRect 0,0,336,189 at 336x189");
    const draw = at("drawImage the image 0,0,336,189 at 336x189");
    expect(at("fillStyle #ffffff")).toBeLessThan(fill);
    expect(fill).toBeLessThan(draw);
    expect(at("quality high")).toBeLessThan(draw);
    expect(f.steps.filter((s) => s.startsWith("drawImage"))).toHaveLength(1);
    expect(f.steps.filter((s) => s.startsWith("toBlob"))).toEqual(["toBlob image/jpeg 0.85 at 336x189"]);
    expectLetGo();
  });

  it("the decode comes before any canvas; the image and its URL are let go before the encode, the canvas after it", async () => {
    await shrinkPicture(original(), f.deps);
    const encode = at("toBlob image/jpeg 0.85 at 336x189");
    expect(at("decode")).toBeLessThan(at("canvas made"));
    expect(at("drawImage the image 0,0,336,189 at 336x189")).toBeLessThan(at("src removed"));
    expect(at("src removed")).toBeLessThan(encode);
    expect(at("revoke blob:test/1")).toBeLessThan(encode);
    expect(at("width 0")).toBeGreaterThan(encode);
    expect(at("height 0")).toBeGreaterThan(encode);
  });

  it("live pixels: at most one full decode plus the small canvas while it runs, and 0 once it has answered", async () => {
    await shrinkPicture(original(), f.deps);
    expect(f.peak).toBe(ONE_4K_JOB);
    expect(f.peak).toBe(33_431_616);
    expect(f.live).toBe(0);
  });

  it("the portrait photo, 2880 × 1800 and 1000 × 900: the canvas, the draw and the encode take the fit size; the answer carries the original's size", async () => {
    const cases: Array<[number, number, number, number]> = [[1080, 1920, 126, 224], [2880, 1800, 336, 210], [1000, 900, 249, 224]];
    for (const [w, h, ew, eh] of cases) {
      f.sizes = [[w, h]];
      const p = await shrinkPicture(original(), f.deps);
      expect(p.size).toEqual({ width: w, height: h });
      expect(f.steps).toContain(`drawImage the image 0,0,${ew},${eh} at ${ew}x${eh}`);
      expect(f.steps).toContain(`toBlob image/jpeg 0.85 at ${ew}x${eh}`);
    }
    expect(f.canvases).toHaveLength(3);
    expectLetGo();
  });

  it("a picture that already fits is its own preview: no canvas, no encode, its decode let go", async () => {
    f.sizes = [[300, 200]];
    const blob = original();
    const p = await shrinkPicture(blob, f.deps);
    expect(p.blob).toBe(blob);
    expect(p.size).toBeNull();
    expect(f.images[0].decodeCalls).toBe(1);
    expect(f.canvases).toHaveLength(0);
    expect(f.small).toHaveLength(0);
    expectLetGo();
  });

  it("an image element without decode (jsdom) gives the original at once: no URL, no src, no canvas", async () => {
    f.how.decode = "missing";
    const blob = original();
    const p = await shrinkPicture(blob, f.deps);
    expect(p.blob).toBe(blob);
    expect(p.size).toBeNull();
    expect(made).toEqual([]);
    expect(f.images[0].srcs).toEqual([]);
    expect(f.canvases).toHaveLength(0);
    expectLetGo();
  });

  const FAILURES: Array<[string, () => void]> = [
    ["the image element has no decode", () => { f.how.decode = "missing"; }],
    ["decode() rejects", () => { f.how.decode = "reject"; }],
    ["there is no 2D context", () => { f.how.context = false; }],
    ["the draw throws", () => { f.how.draw = "throw"; }],
    ["toBlob answers null", () => { f.how.encode = "null"; }],
  ];
  for (const [what, set] of FAILURES) {
    it(`when ${what}, the preview is the original, everything made is let go, and nothing is logged`, async () => {
      set();
      const blob = original();
      const p = await shrinkPicture(blob, f.deps);
      expect(p.blob).toBe(blob);
      expect(p.size).toBeNull();
      expect(f.small).toHaveLength(0);
      expectLetGo();
      expect(logged()).toBe("");
    });
  }
});

describe("stopping a job", () => {
  it("stopped while its decode never answers: the decode is let go at once; a late answer makes no canvas and lets go of nothing twice", async () => {
    f.how.decode = "hold";
    const stop = new AbortController();
    const blob = original();
    const answer = shrinkPicture(blob, f.deps, stop.signal);
    await micro();
    expect(f.live).toBe(3840 * 2160 * 4);
    stop.abort();
    expect(f.images[0].removed).toBe(1);
    expect(revoked).toEqual([made[0].url]);
    expect(f.live).toBe(0);
    f.held.shift()!();
    const p = await answer;
    await micro();
    expect(p.blob).toBe(blob);
    expect(p.size).toBeNull();
    expect(f.canvases).toHaveLength(0);
    expectLetGo();
  });

  it("stopped while its encode waits: the canvas is zeroed at once; the late JPEG is not the answer", async () => {
    f.how.encode = "hold";
    const stop = new AbortController();
    const blob = original();
    const answer = shrinkPicture(blob, f.deps, stop.signal);
    await micro();
    expect(f.steps).toContain("toBlob image/jpeg 0.85 at 336x189");
    expect(f.images[0].removed).toBe(1);
    expect(f.live).toBe(336 * 189 * 4);
    stop.abort();
    expect([f.canvases[0].width, f.canvases[0].height]).toEqual([0, 0]);
    expect(f.live).toBe(0);
    f.held.shift()!();
    const p = await answer;
    await micro();
    expect(p.blob).toBe(blob);
    expect(p.size).toBeNull();
    expectLetGo();
  });
});

describe("the queue: one picture at a time", () => {
  let running: number;
  let most: number;
  let order: Job[];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    running = 0;
    most = 0;
    order = [];
  });
  type Job = {
    reads: number;
    answers: Array<Preview | null>;
    /** Live pixels at the moment of each answer. */
    liveAt: number[];
    release: (b: Uint8Array | null) => void;
    drop: () => void;
  };
  // One job: its read counts as running from its call until the job's answer; every answer is also put in `order`.
  function add(q: ShrinkQueue, how: { hold?: boolean; answer?: Uint8Array | null | "reject" } = {}): Job {
    const j: Job = { reads: 0, answers: [], liveAt: [], release: () => {}, drop: () => {} };
    j.drop = q.add(() => {
      j.reads += 1;
      running += 1;
      most = Math.max(most, running);
      if (how.hold) return new Promise<Uint8Array | null>((resolve) => { j.release = resolve; });
      if (how.answer === "reject") return Promise.reject(new Error("failed to open /Users/ann/Documents/Arvid/events/x/photo_07.png"));
      return Promise.resolve(how.answer === undefined ? BYTES : how.answer);
    }, "image/png", (p) => {
      running -= 1;
      j.answers.push(p);
      j.liveAt.push(f.live);
      order.push(j);
    });
    return j;
  }

  it("ten 4K pictures near at once: one job at a time in the order they came, never two decodes held; each a small JPEG with the original's size; nothing left", async () => {
    const q = makeShrinkQueue(f.deps);
    const jobs = Array.from({ length: 10 }, () => add(q));
    expect(q.pending()).toBe(10);
    await settle();
    expect(most).toBe(1);
    for (const j of jobs) {
      expect(j.reads).toBe(1);
      expect(j.answers).toHaveLength(1);
      expect(j.answers[0]!.blob.type).toBe("image/jpeg");
      expect(j.answers[0]!.size).toEqual({ width: 3840, height: 2160 });
    }
    expect(jobs.map((j) => j.answers[0]!.blob)).toEqual(f.small);
    expect(made).toHaveLength(10);
    expect(made.every((m) => m.blob.type === "image/png" && m.blob.size === BYTES.length)).toBe(true);
    expect(f.peak).toBe(ONE_4K_JOB);
    expect(q.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expectLetGo();
  });

  it("a job dropped before its turn is never read and leaves the queue when it is dropped", async () => {
    const q = makeShrinkQueue(f.deps);
    const a = add(q, { hold: true });
    const b = add(q);
    const c = add(q);
    await settle();
    expect([a.reads, b.reads, c.reads]).toEqual([1, 0, 0]);
    expect(q.pending()).toBe(3);
    b.drop();
    expect(q.pending()).toBe(2);
    a.release(BYTES);
    await settle();
    expect([a.reads, b.reads, c.reads]).toEqual([1, 0, 1]);
    expect(b.answers).toEqual([]);
    expect(c.answers).toHaveLength(1);
    expect(q.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expectLetGo();
  });

  it("Back: every job dropped; the running one still ends and answers, the others are never read; then the queue holds nothing and takes new jobs", async () => {
    const q = makeShrinkQueue(f.deps);
    const a = add(q, { hold: true });
    const others = [add(q), add(q), add(q)];
    await settle();
    for (const j of [a, ...others]) j.drop();
    expect(q.pending()).toBe(1);
    a.release(BYTES);
    await settle();
    expect(a.answers).toHaveLength(1);
    expect(others.map((j) => j.reads)).toEqual([0, 0, 0]);
    expect(others.map((j) => j.answers.length)).toEqual([0, 0, 0]);
    expect(q.pending()).toBe(0);
    others[0].drop();
    expect(q.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const later = add(q);
    await settle();
    expect(later.answers).toHaveLength(1);
    expect(q.pending()).toBe(0);
    expectLetGo();
  });

  it("dropping a job that is not waiting (finished, running, already dropped) changes nothing for the others", async () => {
    const q = makeShrinkQueue(f.deps);
    const done = add(q);
    await settle();
    expect(done.answers).toHaveLength(1);
    const a = add(q, { hold: true });
    const b = add(q);
    const c = add(q);
    await settle();
    expect(q.pending()).toBe(3);
    done.drop();
    expect(q.pending()).toBe(3);
    a.drop();
    expect(q.pending()).toBe(3);
    b.drop();
    expect(q.pending()).toBe(2);
    b.drop();
    expect(q.pending()).toBe(2);
    a.release(BYTES);
    await settle();
    expect([a.reads, b.reads, c.reads]).toEqual([1, 0, 1]);
    expect(a.answers).toHaveLength(1);
    expect(b.answers).toEqual([]);
    expect(c.answers).toHaveLength(1);
    expect(q.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expectLetGo();
  });

  it("a read that never answers: when the limit passes the next job runs; the late bytes are answered once as the original, never decoded", async () => {
    expect(JOB_LIMIT_MS).toBe(10_000);
    const q = makeShrinkQueue(f.deps);
    const a = add(q, { hold: true });
    const b = add(q);
    await settle();
    await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS - 1);
    await settle();
    expect(b.reads).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(b.reads).toBe(1);
    expect(b.answers).toHaveLength(1);
    expect(a.answers).toEqual([]);
    expect(q.pending()).toBe(0);
    a.release(BYTES);
    await settle();
    expect(a.answers).toHaveLength(1);
    expect(a.answers[0]!.blob.type).toBe("image/png");
    expect(a.answers[0]!.blob.size).toBe(BYTES.length);
    expect(a.answers[0]!.size).toBeNull();
    expect(f.images).toHaveLength(1);
    expect(made).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expectLetGo();
  });

  it("a read that never answers and then answers null: the job answers null once; dropping it after the limit changes nothing for the jobs behind", async () => {
    const q = makeShrinkQueue(f.deps);
    const a = add(q, { hold: true });
    const b = add(q, { hold: true });
    const c = add(q);
    await settle();
    await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS);
    await settle();
    expect([a.reads, b.reads, c.reads]).toEqual([1, 1, 0]);
    expect(q.pending()).toBe(2);
    a.drop();
    expect(q.pending()).toBe(2);
    a.release(null);
    await settle();
    expect(a.answers).toEqual([null]);
    expect(c.reads).toBe(0);
    b.release(BYTES);
    await settle();
    expect(c.reads).toBe(1);
    expect(c.answers).toHaveLength(1);
    expect(a.answers).toEqual([null]);
    expect(f.images).toHaveLength(2);
    expect(q.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expectLetGo();
  });

  it("a read that never answers and then fails: the job answers null once; the job running meanwhile is not taken for it and the next one still waits its turn", async () => {
    const q = makeShrinkQueue(f.deps);
    let fail: (e: Error) => void = () => {};
    const late: Array<Preview | null> = [];
    q.add(() => new Promise<Uint8Array | null>((_resolve, reject) => { fail = reject; }), "image/png", (p) => { late.push(p); });
    const b = add(q, { hold: true });
    const c = add(q);
    await settle();
    await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS);
    await settle();
    expect([b.reads, c.reads]).toEqual([1, 0]);
    expect(q.pending()).toBe(2);
    fail(new Error("failed to open /Users/ann/Documents/Arvid/events/x/photo_07.png"));
    await settle();
    expect(late).toEqual([null]);
    expect(c.reads).toBe(0);
    expect(q.pending()).toBe(2);
    b.release(BYTES);
    await settle();
    expect(c.reads).toBe(1);
    expect(c.answers).toHaveLength(1);
    expect(late).toEqual([null]);
    expect(most).toBe(1);
    expect(logged()).toBe("");
    expect(q.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expectLetGo();
  });

  it("a decode that never answers is let go by the queue when the limit passes, then the job answers once with the original before the next job runs; the late decode makes nothing, answers nothing and lets go of nothing twice", async () => {
    const q = makeShrinkQueue(f.deps);
    f.how.decode = "hold";
    const a = add(q);
    await settle();
    expect(f.live).toBe(3840 * 2160 * 4);
    f.how.decode = "ok";
    const b = add(q);
    await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS);
    await settle();
    const who = () => order.map((j) => (j === a ? "a" : j === b ? "b" : "another"));
    expect(who()).toEqual(["a", "b"]);
    expect(a.answers).toHaveLength(1);
    expect(a.answers[0]!.blob).toBe(made[0].blob);
    expect(a.answers[0]!.size).toBeNull();
    expect(a.liveAt).toEqual([0]);
    expect(f.images[0].removed).toBe(1);
    expect(revoked).toContain(made[0].url);
    expect(b.answers).toHaveLength(1);
    expect(f.live).toBe(0);
    expect(f.peak).toBe(ONE_4K_JOB);
    f.held.shift()!();
    await settle();
    expect(a.answers).toHaveLength(1);
    expect(who()).toEqual(["a", "b"]);
    expect(f.canvases).toHaveLength(1);
    expect(f.small).toHaveLength(1);
    expect(q.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expectLetGo();
  });

  it("a block far and near again while its job runs: a second job behind the first, read after it, never at once", async () => {
    const q = makeShrinkQueue(f.deps);
    const a = add(q, { hold: true });
    await settle();
    a.drop();
    const again = add(q);
    await settle();
    expect(again.reads).toBe(0);
    expect(q.pending()).toBe(2);
    a.release(BYTES);
    await settle();
    expect(again.reads).toBe(1);
    expect(a.answers).toHaveLength(1);
    expect(again.answers).toHaveLength(1);
    expect(most).toBe(1);
    expect(f.peak).toBe(ONE_4K_JOB);
    expect(q.pending()).toBe(0);
    expectLetGo();
  });

  it("a read that answers null or fails answers null; nothing is decoded for it and nothing logged names it; the Blob is the read's bytes with the given type", async () => {
    const q = makeShrinkQueue(f.deps);
    const a = add(q, { answer: null });
    const b = add(q, { answer: "reject" });
    const c = add(q);
    await settle();
    expect(a.answers).toEqual([null]);
    expect(b.answers).toEqual([null]);
    expect(c.answers[0]!.blob.type).toBe("image/jpeg");
    expect(f.images).toHaveLength(1);
    expect(made).toHaveLength(1);
    expect(made[0].blob.type).toBe("image/png");
    expect(made[0].blob.size).toBe(BYTES.length);
    expect(logged()).toBe("");
    expect(q.pending()).toBe(0);
    expectLetGo();
  });

  it("a job that has answered keeps nothing of its picture: neither the read's bytes nor the original's Blob live on through the drop its block still holds", async () => {
    const v8 = await import("node:v8");
    const vm = await import("node:vm");
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    const q = makeShrinkQueue(f.deps);
    let bytes: WeakRef<Uint8Array> | null = null;
    const answers: Array<Preview | null> = [];
    const drop = q.add(() => {
      const b = new Uint8Array([1, 2, 3]);
      bytes = new WeakRef(b);
      return Promise.resolve(b);
    }, "image/png", (p) => { answers.push(p); });
    await settle();
    expect(answers[0]!.blob).toBe(f.small[0]);
    const blob = new WeakRef(made[0].blob);
    made = [];
    vi.mocked(URL.createObjectURL).mockClear();
    for (let i = 0; i < 3; i += 1) {
      await settle();
      gc();
    }
    expect(bytes!.deref()).toBeUndefined();
    expect(blob.deref()).toBeUndefined();
    drop();
    expect(q.pending()).toBe(0);
  });
});

describe("the browser's own parts", () => {
  const SMALL = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
  const KEYS = ["decode", "naturalWidth", "naturalHeight"] as const;
  let saved: Partial<Record<(typeof KEYS)[number], PropertyDescriptor>>;
  let calls: string[];
  let drawn: unknown;
  let canvas: HTMLCanvasElement | null;
  beforeEach(() => {
    saved = {};
    for (const k of KEYS) {
      const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, k);
      if (d) saved[k] = d;
    }
    calls = [];
    drawn = null;
    canvas = null;
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k]) Object.defineProperty(HTMLImageElement.prototype, k, saved[k]!);
      else delete (HTMLImageElement.prototype as unknown as Record<string, unknown>)[k];
    }
  });
  function stubBrowser(width: number, height: number) {
    Object.defineProperty(HTMLImageElement.prototype, "decode", {
      configurable: true,
      writable: true,
      value: async function (this: HTMLImageElement) { calls.push(`decode ${this.getAttribute("src")}`); },
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => width });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, get: () => height });
    const ctx = {
      set fillStyle(v: string) { calls.push(`fillStyle ${v}`); },
      set imageSmoothingEnabled(v: boolean) { calls.push(`smoothing ${v}`); },
      set imageSmoothingQuality(v: string) { calls.push(`quality ${v}`); },
      fillRect: (...a: number[]) => { calls.push(`fillRect ${a.join(",")}`); },
      drawImage: (img: unknown, ...a: number[]) => {
        drawn = img;
        calls.push(`drawImage ${a.join(",")} at ${canvas!.width}x${canvas!.height}`);
      },
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      canvas = this;
      return ctx as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, cb, type, quality) {
      calls.push(`toBlob ${type} ${quality} at ${this.width}x${this.height}`);
      cb(SMALL);
    });
  }

  it("with the image decode and the canvas there: an <img> over the decode URL, a canvas of the fit size filled #ffffff, one draw of that image at that size with high smoothing, image/jpeg at 0.85; then the src removed and the canvas 0 × 0", async () => {
    stubBrowser(3840, 2160);
    const blob = original();
    const p = await shrinkPicture(blob);
    expect(p.blob).toBe(SMALL);
    expect(p.size).toEqual({ width: 3840, height: 2160 });
    expect(made.map((m) => m.blob)).toEqual([blob]);
    expect(calls).toContain(`decode ${made[0].url}`);
    expect(drawn).toBeInstanceOf(HTMLImageElement);
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(calls.filter((c) => !c.startsWith("smoothing"))).toEqual([
      `decode ${made[0].url}`,
      "fillStyle #ffffff",
      "fillRect 0,0,336,189",
      "quality high",
      "drawImage 0,0,336,189 at 336x189",
      "toBlob image/jpeg 0.85 at 336x189",
    ]);
    expect((drawn as HTMLImageElement).hasAttribute("src")).toBe(false);
    expect([canvas!.width, canvas!.height]).toEqual([0, 0]);
    expect(revoked).toEqual([made[0].url]);
    expect(browserDeps.image()).toBeInstanceOf(HTMLImageElement);
    expect(browserDeps.canvas()).toBeInstanceOf(HTMLCanvasElement);
  });

  it("under jsdom as it is (no image decode): the preview is the original, no URL is made, no canvas is asked for, nothing is logged", async () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    const blob = original();
    const p = await shrinkPicture(blob);
    expect(p.blob).toBe(blob);
    expect(p.size).toBeNull();
    expect(made).toEqual([]);
    expect(getContext).not.toHaveBeenCalled();
    expect(logged()).toBe("");
  });
});
