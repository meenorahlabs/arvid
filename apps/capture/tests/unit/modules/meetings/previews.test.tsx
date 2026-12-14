// @vitest-environment jsdom
// The pictures beside their blocks (Rulings 4 and 11) over the fake client, a fake reader and a fake "near the view":
// a picture is read only when its block comes near, at most once while it stays near (also while its read is still
// waiting), and shown as a blob URL of its type in an <img decoding="async">, in a frame that is one box whatever it
// holds; far again, its URL is revoked and the empty frame comes back; near again, it is read again. A reader that
// never answers leaves the empty frame and the text; an answer that comes after its block went far or the page closed
// makes no URL, even when the block has come near again and a new read waits. A picture that cannot be read says so in
// one line and keeps its text, is not read again until its block has been far, and nothing logged names it or the
// meeting. Back and leaving the screen revoke every URL made, each once, and nothing else; another meeting reads its
// own pictures. Every read goes through the shrinker's queue (here over jsdom's own image element, which has no decode,
// so the preview is the original, as before; with a decode, the preview's URL is made from the small JPEG only), one
// picture at a time, so a block near again while its first read waits gets its second read after it. A click reads the
// original once more and shows it at full size in a URL of its own, revoked when the view closes; Esc, a click or Close
// closes it and the focus goes back to the preview; the preview is kept while its block is far and the view is open,
// and let go at the close, or kept unread when its block came near again meanwhile.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { makeShrinkQueue, type ShrinkDeps } from "@/modules/meetings/lib/shrink";
import { fakeShrink } from "./fakeShrink";
import { renderInShell } from "../../../helpers/renderInShell";
import { FJORDLYS, WEEKLY, fakeIndex, linesOf } from "./fakeIndex";

const VISUAL = [
  "[00:20:00] photo_01.jpg: A whiteboard with three boxes.",
  "[00:31:10] photo_02.png: A spreadsheet of prices ¶ Basic 49 ¶ Two columns, the second in bold.",
  "Written by hand",
];
const BYTES = new Uint8Array([1, 2, 3]);
const MISSING = "This picture could not be read from the meeting folder.";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

let f: ReturnType<typeof fakeIndex>;
let read: ReturnType<typeof vi.fn>;
let watch: ReturnType<typeof vi.fn>;
let watched: Map<Element, (near: boolean) => void>;
let made: Array<{ url: string; type: string }>;
let revoked: string[];
let blobs: Blob[];
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  f.answers.lines = (p: { file: string }) =>
    (p.file === "visual.txt" ? linesOf(p.file, { lines: VISUAL, to: VISUAL.length, total: VISUAL.length }) : linesOf(p.file));
  read = vi.fn(async (_id: string, _name: string): Promise<Uint8Array | null> => BYTES);
  watched = new Map();
  watch = vi.fn((el: Element, on: (near: boolean) => void) => {
    watched.set(el, on);
    return () => { if (watched.get(el) === on) watched.delete(el); };
  });
  made = [];
  revoked = [];
  blobs = [];
  URL.createObjectURL = vi.fn((b: Blob) => {
    const url = `blob:test/${made.length + 1}`;
    made.push({ url, type: b.type });
    blobs.push(b);
    return url;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn((url: string) => { revoked.push(url); }) as typeof URL.revokeObjectURL;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  vi.restoreAllMocks();
});

const click = async (el: Element) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};
const open = (row: number) => click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[row]);
async function mount(deps?: ShrinkDeps) {
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} pictures={{ read, readPreview: read, watch, shrink: makeShrinkQueue(deps) }} />);
  await flush();
  await open(0);
}
const article = () => screen.getByRole("article", { name: FJORDLYS.title });
const images = () => within(article()).getByRole("region", { name: "Images" });
const block = (n: number) => images().querySelector<HTMLElement>(`[data-line="${n}"]`)!;
const img = (n: number) => block(n).querySelector("img");
const frame = (n: number) => block(n).querySelector("[data-preview]")?.getAttribute("data-preview") ?? null;
const box = (n: number) => {
  const el = block(n).querySelector("[data-preview]");
  return el ? `${el.className}|${el.getAttribute("style") ?? ""}` : null;
};
const preview = (name: string) => screen.getByRole("button", { name: `Show ${name} at full size` });
const reads = () => read.mock.calls.map((c: unknown[]) => c.slice(0, 2));
const back = () => click(within(article()).getByRole("button", { name: "Back" }));
const escape = async () => {
  await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); });
  await flush();
};
async function near(n: number, on: boolean) {
  const el = [...watched.keys()].find((e) => e.getAttribute("data-line") === String(n));
  if (!el) throw new Error(`block ${n} is not watched`);
  await act(async () => { watched.get(el)!(on); });
  await flush();
}
function holdNextRead() {
  const late: { answer: (b: Uint8Array | null) => void } = { answer: () => {} };
  read.mockImplementationOnce(() => new Promise<Uint8Array | null>((resolve) => { late.answer = resolve; }));
  return late;
}

describe("the pictures beside their blocks", () => {
  it("nothing is read before a block comes near; near, its picture is read once and shown as a blob of its type", async () => {
    await mount();
    expect(read).not.toHaveBeenCalled();
    expect([...watched.keys()].map((e) => e.getAttribute("data-line")).sort()).toEqual(["1", "2"]);
    expect(frame(1)).toBe("empty");
    expect(img(1)).toBeNull();
    expect(frame(3)).toBeNull();
    await near(1, true);
    expect(reads()).toEqual([[FJORDLYS.id, "photo_01.jpg"]]);
    expect(made).toEqual([{ url: "blob:test/1", type: "image/jpeg" }]);
    expect(frame(1)).toBe("shown");
    expect(img(1)!.getAttribute("src")).toBe("blob:test/1");
    expect(img(1)!.getAttribute("decoding")).toBe("async");
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(1);
    await near(2, true);
    expect(reads()).toEqual([[FJORDLYS.id, "photo_01.jpg"], [FJORDLYS.id, "photo_02.png"]]);
    expect(made[1]).toEqual({ url: "blob:test/2", type: "image/png" });
  });

  it("the frame is one box in its three states, so a read never moves the text", async () => {
    read.mockImplementation(async (_id: string, name: string) => (name === "photo_02.png" ? null : BYTES));
    await mount();
    expect(frame(1)).toBe("empty");
    const first = box(1);
    await near(1, true);
    await near(2, true);
    expect([frame(1), frame(2)]).toEqual(["shown", "missing"]);
    expect([box(1), box(2)]).toEqual([first, first]);
  });

  it("far from the view, its URL is revoked and the empty frame comes back; near again, it is read again", async () => {
    await mount();
    await near(1, true);
    await near(1, false);
    expect(revoked).toEqual(["blob:test/1"]);
    expect(frame(1)).toBe("empty");
    expect(img(1)).toBeNull();
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(img(1)!.getAttribute("src")).toBe("blob:test/2");
    expect(revoked).toEqual(["blob:test/1"]);
    cleanup();
    expect(revoked).toEqual(["blob:test/1", "blob:test/2"]);
  });

  it("a read that never answers leaves the empty frame and the text; its answer after Back makes no URL", async () => {
    const late = holdNextRead();
    await mount();
    await near(1, true);
    expect(frame(1)).toBe("empty");
    expect(block(1).textContent).toContain("A whiteboard with three boxes.");
    await back();
    await act(async () => { late.answer(BYTES); });
    await flush();
    expect(made).toEqual([]);
    expect(revoked).toEqual([]);
  });

  it("an answer that comes after its block went far makes no URL; near again, it is read again", async () => {
    const late = holdNextRead();
    await mount();
    await near(1, true);
    await near(1, false);
    await act(async () => { late.answer(BYTES); });
    await flush();
    expect(made).toEqual([]);
    expect(frame(1)).toBe("empty");
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(made).toHaveLength(1);
    expect(revoked).toEqual([]);
  });

  it("near again while its read is still waiting starts no second read; the one answer makes one URL", async () => {
    const late = holdNextRead();
    await mount();
    await near(1, true);
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { late.answer(BYTES); });
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(made).toEqual([{ url: "blob:test/1", type: "image/jpeg" }]);
    expect(frame(1)).toBe("shown");
    cleanup();
    expect(revoked).toEqual(["blob:test/1"]);
  });

  it("a dropped read's answer makes no URL even when its block has come near again; the new read comes after it, and only its answer is shown", async () => {
    const first = holdNextRead();
    await mount();
    await near(1, true);
    await near(1, false);
    const second = holdNextRead();
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { first.answer(BYTES); });
    await flush();
    expect(made).toEqual([]);
    expect(frame(1)).toBe("empty");
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { second.answer(BYTES); });
    await flush();
    expect(made).toHaveLength(1);
    expect(frame(1)).toBe("shown");
    expect(img(1)!.getAttribute("src")).toBe(made[0].url);
    cleanup();
    expect(revoked).toEqual([made[0].url]);
  });

  it("a picture that cannot be read says so in one line and keeps its text; nothing logged names it or the meeting", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    read.mockResolvedValueOnce(null);
    read.mockRejectedValueOnce(new Error(`failed to open file at path: /Users/ann/Documents/Arvid/events/${FJORDLYS.id}/photo_02.png`));
    await mount();
    await near(1, true);
    await near(2, true);
    for (const n of [1, 2]) {
      expect(frame(n)).toBe("missing");
      expect(within(block(n)).getAllByText(MISSING)).toHaveLength(1);
      expect(img(n)).toBeNull();
    }
    expect(block(1).textContent).toContain("A whiteboard with three boxes.");
    expect(block(2).textContent).toContain("Basic 49");
    expect(made).toEqual([]);
    const logged = spies.flatMap((s) => s.mock.calls.flat()).map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ""}` : String(a))).join("\n");
    for (const s of [FJORDLYS.id, "photo_0", "/Users/ann"]) expect(logged, s).not.toContain(s);
  });

  it("a picture that could not be read is not read again while its block stays near; far and near again, it is read again", async () => {
    read.mockResolvedValueOnce(null);
    await mount();
    await near(1, true);
    expect(frame(1)).toBe("missing");
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(frame(1)).toBe("missing");
    await near(1, false);
    expect(frame(1)).toBe("empty");
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(frame(1)).toBe("shown");
    expect(made).toHaveLength(1);
    const late = holdNextRead();
    await near(1, false);
    await near(1, true);
    await near(1, false);
    await act(async () => { late.answer(null); });
    await flush();
    expect(frame(1)).toBe("empty");
    let fail: (e: Error) => void = () => {};
    read.mockImplementationOnce(() => new Promise<Uint8Array | null>((_resolve, reject) => { fail = reject; }));
    await near(1, true);
    await near(1, false);
    await act(async () => { fail(new Error("gone")); });
    await flush();
    expect(frame(1)).toBe("empty");
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(5);
    expect(frame(1)).toBe("shown");
  });

  it("Back revokes every URL made, each once, and nothing that was never made; another meeting reads its own", async () => {
    await mount();
    await near(1, true);
    await near(2, true);
    await back();
    expect([...revoked].sort()).toEqual(made.map((m) => m.url).sort());
    expect(revoked).toHaveLength(2);
    await open(1);
    await near(1, true);
    expect(reads().at(-1)).toEqual([WEEKLY.id, "photo_01.jpg"]);
  });

  it("leaving the screen revokes every URL made and stops watching every block", async () => {
    await mount();
    await near(1, true);
    await near(2, true);
    cleanup();
    expect([...revoked].sort()).toEqual(["blob:test/1", "blob:test/2"]);
    expect(watched.size).toBe(0);
  });

  it("a click reads the original once more and shows it at full size in a URL of its own; Esc closes it, that URL is revoked and the focus goes back", async () => {
    await mount();
    await near(1, true);
    await click(preview("photo_01.jpg"));
    const dialog = screen.getByRole("dialog", { name: "photo_01.jpg" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(reads()).toEqual([[FJORDLYS.id, "photo_01.jpg"], [FJORDLYS.id, "photo_01.jpg"]]);
    expect(made).toEqual([{ url: "blob:test/1", type: "image/jpeg" }, { url: "blob:test/2", type: "image/jpeg" }]);
    expect(dialog.querySelector("img")!.getAttribute("src")).toBe("blob:test/2");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
    await escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(preview("photo_01.jpg"));
    expect(revoked).toEqual(["blob:test/2"]);
    expect(img(1)!.getAttribute("src")).toBe("blob:test/1");
    const backButton = within(article()).getByRole("button", { name: "Back" });
    backButton.focus();
    await escape();
    expect(document.activeElement).toBe(backButton);
    await click(preview("photo_01.jpg"));
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("dialog").querySelector("img")!.getAttribute("src")).toBe("blob:test/3");
    cleanup();
    expect([...revoked].sort()).toEqual(["blob:test/1", "blob:test/2", "blob:test/3"]);
  });

  it("a click on the full view, or on Close, closes it; each opening reads once and its URL is revoked at its close", async () => {
    await mount();
    await near(1, true);
    await click(preview("photo_01.jpg"));
    await click(screen.getByRole("dialog", { name: "photo_01.jpg" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await click(preview("photo_01.jpg"));
    await click(within(screen.getByRole("dialog", { name: "photo_01.jpg" })).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
    expect(revoked).toEqual(["blob:test/2", "blob:test/3"]);
  });

  it("the view open while its block goes far keeps the preview; at the close the original's URL is revoked, then the preview's", async () => {
    await mount();
    await near(1, true);
    await click(preview("photo_01.jpg"));
    await near(1, false);
    expect(revoked).toEqual([]);
    expect(screen.getByRole("dialog", { name: "photo_01.jpg" }).querySelector("img")!.getAttribute("src")).toBe("blob:test/2");
    await escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(revoked).toEqual(["blob:test/2", "blob:test/1"]);
    expect(frame(1)).toBe("empty");
    cleanup();
    expect(revoked).toEqual(["blob:test/2", "blob:test/1"]);
  });

  it("the view open while its block goes far and comes near again: at the close only the original's URL is revoked; the preview stays, unread", async () => {
    await mount();
    await near(1, true);
    await click(preview("photo_01.jpg"));
    await near(1, false);
    await near(1, true);
    await escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(revoked).toEqual(["blob:test/2"]);
    expect(frame(1)).toBe("shown");
    expect(img(1)!.getAttribute("src")).toBe("blob:test/1");
    expect(read).toHaveBeenCalledTimes(2);
    cleanup();
    expect(revoked).toEqual(["blob:test/2", "blob:test/1"]);
  });

  it("with an image decode and a canvas, the preview's URL is made from the small JPEG only; the one URL made from the original is the decode's, let go before the answer", async () => {
    const s = fakeShrink();
    await mount(s.deps);
    await near(2, true);
    const shown = img(2)!.getAttribute("src")!;
    const i = made.findIndex((m) => m.url === shown);
    expect(blobs[i]).toBe(s.small[0]);
    expect(made[i].type).toBe("image/jpeg");
    expect(made.filter((m) => m.url !== shown)).toEqual([{ url: "blob:test/1", type: "image/png" }]);
    expect(revoked).toEqual(["blob:test/1"]);
    expect(s.live).toBe(0);
    cleanup();
    expect([...revoked].sort()).toEqual(made.map((m) => m.url).sort());
  });
});
