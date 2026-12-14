// @vitest-environment jsdom
// The meeting page lets go of everything it takes, counted end to end: the real MeetingsScreen over the fake client, a
// fake reader, the real observeNear on a counting stand-in for IntersectionObserver, and the real shrinker queue over
// stand-in image elements and canvases that count live pixels (fakeShrink.ts), so every preview is a small copy. After
// the page is gone, every URL made (each decode's, each preview's and each full view's original) was revoked exactly
// once and none that was never made, every image element had its src removed once, every canvas is 0 × 0, no pixel is
// live and never more than one full decode plus one small canvas was held at once, every queue holds nothing, every
// observer made is disconnected, and every keydown listener added to the document was removed (the same function).
// This holds after opening and leaving the same meeting again and again, a block going near and far again and again,
// the full view opened and closed again and again (one read and one URL of its own per opening, also with its block far
// meanwhile, and Back while it is open), switching between meetings, leaving while reads wait (only the running job was
// read; its answer, or failure, later makes no preview and no "could not be read" line), a block going in and out
// quickly while its reads wait, a full read answering after its view closed or after Back, a full view closed and
// opened again while its first read waits (only the second read's answer makes a URL), a picture past its limit (shown
// as before, from the original, without holding up the next block), and under React.StrictMode, which runs every effect
// twice.
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { FAR_MARGIN, NEAR_MARGIN, observeNear } from "@/modules/meetings/lib/near";
import { JOB_LIMIT_MS, makeShrinkQueue, type ShrinkQueue } from "@/modules/meetings/lib/shrink";
import { renderInShell } from "../../../helpers/renderInShell";
import { ONE_4K_JOB, fakeShrink } from "./fakeShrink";
import { FJORDLYS, WEEKLY, fakeIndex, linesOf } from "./fakeIndex";

const K = 4;
const N = 5;
const VISUAL = [
  "[00:10:00] photo_01.jpg: A whiteboard with three boxes.",
  "[00:20:00] photo_02.png: A spreadsheet of prices.",
  "[00:30:00] photo_03.jpg: A slide with a chart.",
  "[00:40:00] photo_04.png: A sketch of the stage.",
];
const BYTES = new Uint8Array([1, 2, 3]);
const MISSING = "This picture could not be read from the meeting folder.";

type Entry = { target: Element; isIntersecting: boolean };
class FakeObserver {
  static made: FakeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  constructor(public cb: (entries: Entry[], o: FakeObserver) => void, public options?: { rootMargin?: string }) {
    FakeObserver.made.push(this);
  }
  observe(el: Element) { this.observed.push(el); }
  unobserve() {}
  disconnect() { this.disconnected = true; }
  takeRecords() { return []; }
}

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

let f: ReturnType<typeof fakeIndex>;
let s: ReturnType<typeof fakeShrink>;
let queues: ShrinkQueue[];
let read: ReturnType<typeof vi.fn>;
let made: string[];
let previews: string[];
let revoked: string[];
let added: EventListenerOrEventListenerObject[];
let removed: EventListenerOrEventListenerObject[];
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
const realAdd = document.addEventListener.bind(document);
const realRemove = document.removeEventListener.bind(document);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  f.answers.lines = (p: { file: string }) =>
    (p.file === "visual.txt" ? linesOf(p.file, { lines: VISUAL, to: VISUAL.length, total: VISUAL.length }) : linesOf(p.file));
  read = vi.fn(async (_id: string, _name: string): Promise<Uint8Array | null> => BYTES);
  s = fakeShrink();
  queues = [];
  FakeObserver.made = [];
  made = [];
  previews = [];
  revoked = [];
  added = [];
  removed = [];
  // A URL made from a blob the stand-in canvas encoded is a preview's; every other one is made from the original bytes
  // (a decode's, or a full view's).
  URL.createObjectURL = vi.fn((b: Blob) => {
    const url = `blob:test/${made.length + 1}`;
    made.push(url);
    if (s.small.includes(b)) previews.push(url);
    return url;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn((url: string) => { revoked.push(url); }) as typeof URL.revokeObjectURL;
  vi.spyOn(document, "addEventListener").mockImplementation(((type: string, l: EventListenerOrEventListenerObject, o?: unknown) => {
    if (type === "keydown") added.push(l);
    realAdd(type, l, o as AddEventListenerOptions);
  }) as typeof document.addEventListener);
  vi.spyOn(document, "removeEventListener").mockImplementation(((type: string, l: EventListenerOrEventListenerObject, o?: unknown) => {
    if (type === "keydown") removed.push(l);
    realRemove(type, l, o as EventListenerOptions);
  }) as typeof document.removeEventListener);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  vi.restoreAllMocks();
});

const watch = () => observeNear(() => FakeObserver as unknown as typeof IntersectionObserver);
const click = async (el: Element) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};
const open = (row: number) => click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[row]);
async function mount(strict = false, row = 0) {
  const shrink = makeShrinkQueue(s.deps);
  queues.push(shrink);
  const screenEl = <MeetingsScreen client={f.client} openFolder={() => {}} pictures={{ read, readPreview: read, watch: watch(), shrink }} />;
  renderInShell(strict ? <StrictMode>{screenEl}</StrictMode> : screenEl);
  await flush();
  await open(row);
}
const article = () => screen.getByRole("article");
const images = () => within(article()).getByRole("region", { name: "Images" });
const block = (n: number) => images().querySelector<HTMLElement>(`[data-line="${n}"]`)!;
const img = (n: number) => block(n).querySelector("img");
const back = () => click(within(article()).getByRole("button", { name: "Back" }));
const preview = (name: string) => screen.getByRole("button", { name: `Show ${name} at full size` });

// A block going near or far: the edge that reports it, on every observer of it that is still connected.
async function edge(n: number, near: boolean) {
  const el = block(n);
  const margin = near ? NEAR_MARGIN : FAR_MARGIN;
  await act(async () => {
    for (const o of FakeObserver.made) {
      if (!o.disconnected && o.options?.rootMargin === margin && o.observed.includes(el)) o.cb([{ target: el, isIntersecting: near }], o);
    }
  });
  await flush();
}
const allNear = async () => { for (let n = 1; n <= K; n += 1) await edge(n, true); };
const escape = async () => {
  await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); });
  await flush();
};
const closeDialog = () => within(screen.getByRole("dialog")).getByRole("button", { name: "Close" });

function expectBalanced() {
  expect([...revoked].sort()).toEqual([...made].sort());
  expect(new Set(revoked).size).toBe(revoked.length);
  for (const o of FakeObserver.made) expect(o.disconnected).toBe(true);
  expect(new Set(added).size).toBe(added.length);
  expect([...removed].sort()).toEqual([...added].sort());
  for (const l of added) expect(removed).toContain(l);
  for (const i of s.images) expect(i.removed).toBe(1);
  for (const c of s.canvases) expect([c.width, c.height]).toEqual([0, 0]);
  expect(s.live).toBe(0);
  expect(s.peak).toBeLessThanOrEqual(ONE_4K_JOB);
  for (const q of queues) expect(q.pending()).toBe(0);
}

// Reads that wait until the test answers them.
function holdReads() {
  const waiting: Array<{ resolve: (b: Uint8Array | null) => void; reject: (e: Error) => void }> = [];
  read.mockImplementation(() => new Promise<Uint8Array | null>((resolve, reject) => { waiting.push({ resolve, reject }); }));
  return waiting;
}

describe("the meeting page lets go of everything it takes", () => {
  it("opening and leaving the same meeting again and again, every block near each time: every URL revoked, every decode and canvas let go, every observer disconnected", async () => {
    for (let i = 1; i <= N; i += 1) {
      await mount();
      await allNear();
      expect(previews).toHaveLength(K * i);
      expect(made).toHaveLength(2 * K * i);
      expect(s.live).toBe(0);
      await back();
      expect(revoked).toHaveLength(2 * K * i);
      cleanup();
    }
    expect(read).toHaveBeenCalledTimes(K * N);
    expect(s.images).toHaveLength(K * N);
    expect(s.canvases).toHaveLength(K * N);
    expect(FakeObserver.made).toHaveLength(2 * K * N);
    expectBalanced();
  });

  it("a block near, far, near again and again: one live preview per near block, its decode already let go; every far revokes; Back balances", async () => {
    await mount();
    for (let i = 1; i <= N; i += 1) {
      await allNear();
      expect(previews).toHaveLength(K * i);
      for (let n = 1; n <= K; n += 1) expect(img(n)).not.toBeNull();
      expect(made.filter((u) => !revoked.includes(u))).toEqual(previews.slice(-K));
      expect(s.live).toBe(0);
      for (let n = 1; n <= K; n += 1) await edge(n, false);
      expect(revoked).toHaveLength(2 * K * i);
      for (let n = 1; n <= K; n += 1) expect(img(n)).toBeNull();
    }
    expect(read).toHaveBeenCalledTimes(K * N);
    await allNear();
    await back();
    expectBalanced();
  });

  it("the full view opened and closed again and again: one read and one URL of its own per opening, revoked at its close; its key listener added and removed each time", async () => {
    await mount();
    await edge(1, true);
    const shown = previews[0];
    for (let i = 1; i <= N; i += 1) {
      await click(preview("photo_01.jpg"));
      expect(read).toHaveBeenCalledTimes(1 + i);
      const full = screen.getByRole("dialog").querySelector("img")!.getAttribute("src")!;
      expect(full).toBe(made.at(-1));
      expect(full).not.toBe(shown);
      expect(added).toHaveLength(i);
      expect(removed).toHaveLength(i - 1);
      if (i % 3 === 1) await escape();
      else if (i % 3 === 2) await click(closeDialog());
      else await click(screen.getByRole("dialog"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(revoked.at(-1)).toBe(full);
      expect(removed).toHaveLength(i);
      expect(removed[i - 1]).toBe(added[i - 1]);
    }
    expect(made).toHaveLength(2 + N);
    expect(revoked).toHaveLength(1 + N);
    expect(revoked).not.toContain(shown);
    expect(img(1)!.getAttribute("src")).toBe(shown);
    await back();
    expectBalanced();
  });

  it("the full view open while its block goes far: its own URL and then the preview's are revoked at close, every time", async () => {
    await mount();
    for (let i = 1; i <= N; i += 1) {
      await edge(1, true);
      expect(previews).toHaveLength(i);
      await click(preview("photo_01.jpg"));
      expect(made).toHaveLength(3 * i);
      await edge(1, false);
      expect(revoked).toHaveLength(3 * i - 2);
      await escape();
      expect(revoked).toHaveLength(3 * i);
      expect(revoked.slice(-2)).toEqual([made[3 * i - 1], previews[i - 1]]);
      expect(img(1)).toBeNull();
    }
    await back();
    expectBalanced();
  });

  it("Back with the full view open revokes its URL and the preview's; a full read that answers after its view closed, or after Back, makes no URL", async () => {
    await mount();
    await edge(1, true);
    await click(preview("photo_01.jpg"));
    const full = made.at(-1)!;
    await back();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(revoked).toEqual(expect.arrayContaining([full, previews[0]]));
    expectBalanced();

    await open(0);
    await edge(1, true);
    let answer: (b: Uint8Array | null) => void = () => {};
    read.mockImplementationOnce(() => new Promise<Uint8Array | null>((resolve) => { answer = resolve; }));
    await click(preview("photo_01.jpg"));
    const before = made.length;
    await escape();
    await act(async () => { answer(BYTES); });
    await flush();
    expect(made).toHaveLength(before);

    read.mockImplementationOnce(() => new Promise<Uint8Array | null>((resolve) => { answer = resolve; }));
    await click(preview("photo_01.jpg"));
    await back();
    await act(async () => { answer(BYTES); });
    await flush();
    expect(made).toHaveLength(before);
    expectBalanced();
  });

  it("a full view closed and opened again while its first read waits: the first read's answer makes no URL, the second one's is shown and revoked at close", async () => {
    await mount();
    await edge(1, true);
    const shown = previews[0];
    const view = () => screen.getByRole("dialog").querySelector("img")!.getAttribute("src");
    const late: Array<(b: Uint8Array | null) => void> = [];
    read.mockImplementationOnce(() => new Promise<Uint8Array | null>((resolve) => { late.push(resolve); }));
    await click(preview("photo_01.jpg"));
    await escape();
    read.mockImplementationOnce(() => new Promise<Uint8Array | null>((resolve) => { late.push(resolve); }));
    await click(preview("photo_01.jpg"));
    expect(late).toHaveLength(2);
    const before = made.length;
    await act(async () => { late[0](BYTES); });
    await flush();
    expect(made).toHaveLength(before);
    expect(view()).toBe(shown);
    await act(async () => { late[1](BYTES); });
    await flush();
    expect(made).toHaveLength(before + 1);
    expect(view()).toBe(made.at(-1));
    await escape();
    expect(revoked.at(-1)).toBe(made.at(-1));
    await back();
    expectBalanced();
  });

  it("a picture past its limit is shown as before, from the original, and holds up nothing; far and near again reads it again", async () => {
    s.how.decode = "hold";
    await mount();
    await edge(1, true);
    s.how.decode = "ok";
    await edge(2, true);
    expect(img(2)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS); });
    await flush();
    const first = img(1)!.getAttribute("src")!;
    expect(made).toContain(first);
    expect(previews).not.toContain(first);
    expect(img(2)!.getAttribute("src")).toBe(previews[0]);
    expect(s.live).toBe(0);
    const count = made.length;
    s.held.shift()!();
    await flush();
    expect(made).toHaveLength(count);
    expect(img(1)!.getAttribute("src")).toBe(first);
    await edge(1, false);
    expect(revoked).toContain(first);
    await edge(1, true);
    expect(read).toHaveBeenCalledTimes(3);
    expect(previews).toContain(img(1)!.getAttribute("src"));
    await back();
    expectBalanced();

    // The read is what stalls: the next block gets its copy at the limit; the late bytes are shown as the original.
    let answer: (b: Uint8Array | null) => void = () => {};
    read.mockImplementationOnce(() => new Promise<Uint8Array | null>((resolve) => { answer = resolve; }));
    await open(0);
    await edge(1, true);
    await edge(2, true);
    const copies = previews.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS); });
    await flush();
    expect(img(1)).toBeNull();
    expect(previews).toHaveLength(copies + 1);
    expect(img(2)!.getAttribute("src")).toBe(previews.at(-1));
    const waited = made.length;
    await act(async () => { answer(BYTES); });
    await flush();
    expect(made).toHaveLength(waited + 1);
    expect(img(1)!.getAttribute("src")).toBe(made.at(-1));
    expect(previews).not.toContain(made.at(-1));
    await back();
    expectBalanced();
  });

  it("switching between meetings again and again: each meeting's URLs are revoked when it closes", async () => {
    for (let i = 1; i <= N; i += 1) {
      if (i === 1) await mount();
      else await open(i % 2);
      await allNear();
      expect(made).toHaveLength(2 * K * i);
      await back();
      expect(revoked).toHaveLength(2 * K * i);
    }
    expect(read.mock.calls.map((c: unknown[]) => c[0])).toEqual(
      Array.from({ length: N }, (_, i) => (i === 0 ? FJORDLYS.id : (i + 1) % 2 === 1 ? WEEKLY.id : FJORDLYS.id)).flatMap((id) => Array(K).fill(id)),
    );
    expectBalanced();
  });

  it("leaving while reads wait: only the running job was read, the others never; its answer, or failure, later makes no preview and no line anywhere", async () => {
    const waiting = holdReads();
    await mount();
    await allNear();
    expect(waiting).toHaveLength(1);
    expect(queues[0].pending()).toBe(K);
    await back();
    expect(queues[0].pending()).toBe(1);
    for (const w of waiting) w.resolve(BYTES);
    await flush();
    expect(waiting).toHaveLength(1);
    expect(previews).toEqual([]);
    expectBalanced();

    waiting.length = 0;
    await open(0);
    await allNear();
    expect(waiting).toHaveLength(1);
    await back();
    for (const w of waiting) w.reject(new Error("gone"));
    await flush();
    expect(previews).toEqual([]);
    expect(screen.queryByText(MISSING)).toBeNull();

    waiting.length = 0;
    await open(0);
    await allNear();
    cleanup();
    for (const w of waiting) w.resolve(BYTES);
    await flush();
    expect(previews).toEqual([]);
    expect(document.body.textContent).not.toContain(MISSING);
    expect(read).toHaveBeenCalledTimes(3);
    expectBalanced();
  });

  it("a block in and out again and again while its reads wait: one read at a time, a waiting job dropped unread, no URL for a dropped read, one preview at most", async () => {
    const waiting = holdReads();
    await mount();
    for (let i = 0; i < N; i += 1) {
      await edge(1, true);
      await edge(1, false);
    }
    expect(waiting).toHaveLength(1);
    expect(queues[0].pending()).toBe(1);
    waiting[0].resolve(BYTES);
    await flush();
    expect(previews).toEqual([]);
    expect(img(1)).toBeNull();
    expect(queues[0].pending()).toBe(0);

    waiting.length = 0;
    for (let i = 0; i < N; i += 1) {
      await edge(1, true);
      await edge(1, false);
    }
    await edge(1, true);
    expect(waiting).toHaveLength(1);
    expect(queues[0].pending()).toBe(2);
    waiting[0].resolve(BYTES);
    await flush();
    expect(previews).toEqual([]);
    expect(waiting).toHaveLength(2);
    waiting[1].resolve(BYTES);
    await flush();
    expect(read).toHaveBeenCalledTimes(3);
    expect(previews).toHaveLength(1);
    expect(img(1)!.getAttribute("src")).toBe(previews[0]);
    await back();
    expectBalanced();
  });

  it("under React.StrictMode: leaving and returning, the full view, and leaving while reads wait all balance", async () => {
    // Leaving and returning, every block near each time.
    for (let i = 1; i <= 2; i += 1) {
      await mount(true);
      await allNear();
      await back();
      cleanup();
    }
    expect(previews).toHaveLength(2 * K);
    expect(made).toHaveLength(4 * K);
    expectBalanced();

    // The full view, opened and closed, then Back: one read of its own per opening.
    await mount(true);
    await edge(1, true);
    for (let i = 0; i < 3; i += 1) {
      await click(preview("photo_01.jpg"));
      if (i === 1) await click(closeDialog());
      else await escape();
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(read).toHaveBeenCalledTimes(2 * K + 1 + 3);
    await back();
    cleanup();
    expectBalanced();

    // Leaving while reads wait.
    const before = previews.length;
    const waiting = holdReads();
    await mount(true);
    await allNear();
    expect(waiting).toHaveLength(1);
    await back();
    for (const w of waiting) w.resolve(BYTES);
    await flush();
    expect(previews).toHaveLength(before);
    cleanup();
    expect(FakeObserver.made.every((o) => o.disconnected)).toBe(true);
    expectBalanced();
  });
});
