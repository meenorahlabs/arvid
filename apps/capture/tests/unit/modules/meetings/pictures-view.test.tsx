// @vitest-environment jsdom
// The Meetings page as Arvid mounts it (views/MeetingsView.tsx): a picture is read by lib/pictures.ts with plugin-fs's
// readFile in Ruling 4's one form when the window's own IntersectionObserver reports its block inside the near edge,
// and shown. The index client and readFile are fakes; IntersectionObserver is a fake put on the window after the
// module loaded, so the observer is looked up when a block is watched, not at import. The preview goes through the
// shrinker MeetingsView wires: with the browser's image decode and canvas there (stubbed on jsdom's prototypes), its URL
// is made from the small JPEG the canvas made; without them (jsdom as it is), from the original's bytes, as before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ client: null as unknown, readFile: vi.fn() }));
vi.mock("@/modules/meetings/lib/tauriIndex", () => ({ get indexClient() { return h.client; } }));
vi.mock("@tauri-apps/plugin-fs", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/plugin-fs")>()), readFile: h.readFile }));
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { BaseDirectory } from "@tauri-apps/plugin-fs";
import { MeetingsView } from "@/modules/meetings/views/MeetingsView";
import { MEETINGS_ROOT } from "@/modules/meetings/lib/root";
import { renderInShell } from "../../../helpers/renderInShell";
import { FJORDLYS, fakeIndex } from "./fakeIndex";

type Entry = { target: Element; isIntersecting: boolean };
const observers: FakeObserver[] = [];
class FakeObserver {
  observed: Element[] = [];
  constructor(public cb: (entries: Entry[], o: FakeObserver) => void, public options?: { rootMargin?: string }) {
    observers.push(this);
  }
  observe(el: Element) { this.observed.push(el); }
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
}

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  h.client = fakeIndex().client;
  h.readFile.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]));
  observers.length = 0;
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  URL.createObjectURL = vi.fn(() => "blob:test/1") as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

describe("the Meetings page in Arvid", () => {
  it("reads a picture near the view with plugin-fs's readFile in the one form, and shows it", async () => {
    renderInShell(<MeetingsView params={{}} />);
    await flush();
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]); });
    await flush();
    expect(h.readFile).not.toHaveBeenCalled();
    const el = within(screen.getByRole("article", { name: FJORDLYS.title })).getByRole("region", { name: "Images" }).querySelector('[data-line="1"]')!;
    const edges = observers.filter((o) => o.observed.includes(el));
    expect(new Set(edges.map((o) => o.options?.rootMargin))).toEqual(new Set(["100% 0px", "200% 0px"]));
    await act(async () => { for (const o of edges) o.cb([{ target: el, isIntersecting: true }], o); });
    await flush();
    expect(h.readFile.mock.calls).toStrictEqual([[`${MEETINGS_ROOT}/events/${FJORDLYS.id}/.thumbnails/photo_01.jpg.jpg`, { baseDir: BaseDirectory.Document }]]);
    expect(el.querySelector("img")!.getAttribute("src")).toBe("blob:test/1");
  });

  it("without a saved copy it reads the picture itself and shows it", async () => {
    h.readFile.mockReset().mockRejectedValueOnce(new Error("no copy")).mockResolvedValue(new Uint8Array([1, 2, 3]));
    renderInShell(<MeetingsView params={{}} />);
    await flush();
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]); });
    await flush();
    const el = within(screen.getByRole("article", { name: FJORDLYS.title })).getByRole("region", { name: "Images" }).querySelector('[data-line="1"]')!;
    await act(async () => { for (const o of observers.filter((x) => x.observed.includes(el))) o.cb([{ target: el, isIntersecting: true }], o); });
    await flush();
    expect(h.readFile.mock.calls).toStrictEqual([
      [`${MEETINGS_ROOT}/events/${FJORDLYS.id}/.thumbnails/photo_01.jpg.jpg`, { baseDir: BaseDirectory.Document }],
      [`${MEETINGS_ROOT}/events/${FJORDLYS.id}/photo_01.jpg`, { baseDir: BaseDirectory.Document }],
    ]);
    expect(el.querySelector("img")!.getAttribute("src")).toBe("blob:test/1");
  });
});

describe("the Meetings page in Arvid makes each preview through the shrinker it wires", () => {
  const SMALL = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
  const KEYS = ["decode", "naturalWidth", "naturalHeight"] as const;
  let saved: Partial<Record<(typeof KEYS)[number], PropertyDescriptor>>;
  let blobs: Blob[];
  let encoded: string[];
  beforeEach(() => {
    saved = {};
    for (const k of KEYS) {
      const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, k);
      if (d) saved[k] = d;
    }
    blobs = [];
    encoded = [];
    URL.createObjectURL = vi.fn((b: Blob) => {
      blobs.push(b);
      return `blob:test/${blobs.length}`;
    }) as typeof URL.createObjectURL;
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k]) Object.defineProperty(HTMLImageElement.prototype, k, saved[k]!);
      else delete (HTMLImageElement.prototype as unknown as Record<string, unknown>)[k];
    }
    vi.restoreAllMocks();
  });
  async function firstBlockNear() {
    renderInShell(<MeetingsView params={{}} />);
    await flush();
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]); });
    await flush();
    const el = within(screen.getByRole("article", { name: FJORDLYS.title })).getByRole("region", { name: "Images" }).querySelector('[data-line="1"]')!;
    await act(async () => { for (const o of observers.filter((x) => x.observed.includes(el))) o.cb([{ target: el, isIntersecting: true }], o); });
    await flush();
    return el;
  }

  it("with the browser's image decode and canvas there, the preview's URL is made from the small JPEG the canvas made", async () => {
    Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, writable: true, value: async () => {} });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => 3840 });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, get: () => 2160 });
    const ctx = { fillStyle: "", imageSmoothingEnabled: true, imageSmoothingQuality: "low", fillRect: () => {}, drawImage: () => {} };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, cb, type, quality) {
      encoded.push(`${type} ${quality} at ${this.width}x${this.height}`);
      cb(SMALL);
    });
    const el = await firstBlockNear();
    expect(encoded).toEqual(["image/jpeg 0.85 at 336x189"]);
    expect(blobs).toHaveLength(2);
    expect(blobs[0].size).toBe(3);
    expect(blobs[1]).toBe(SMALL);
    expect(el.querySelector("img")!.getAttribute("src")).toBe("blob:test/2");
  });

  it("without them (jsdom as it is), the preview's URL is made from the original's bytes, as before", async () => {
    const el = await firstBlockNear();
    expect(blobs).toHaveLength(1);
    expect(blobs[0].size).toBe(3);
    expect(blobs[0].type).toBe("image/jpeg");
    expect(el.querySelector("img")!.getAttribute("src")).toBe("blob:test/1");
  });
});
