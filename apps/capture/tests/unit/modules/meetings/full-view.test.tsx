// @vitest-environment jsdom
// The picture at full size behaves as a modal window should: Tab and Shift+Tab keep the focus on Close (the key's
// default is prevented); while it is open everything else on the page is inert (an element that was inert before keeps
// it afterwards) and the page does not scroll (the document's overflow is put back exactly as it was), both undone on
// close and on leaving the page; its picture has a real text alternative (what the picture shows, else the file name)
// while the window keeps the file name as its label. A block whose meeting or file changes under the same place never
// shows a URL that was revoked, and reads its new picture, also when the old one could not be read. While the original
// is read for the full view, the small copy stands at the original's size (a box of the original's shape, as large as
// the window allows and never larger than the original), then the original takes the same box; a portrait photo keeps
// its shape; a failed read keeps the copy and adds no line; in the fallback (no image decode, as in jsdom) the view
// shows the original in a URL of its own with no box of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { ImageBlocks } from "@/modules/meetings/views/ImageBlocks";
import { makeShrinkQueue, type ShrinkDeps, type ShrinkQueue } from "@/modules/meetings/lib/shrink";
import { fakeShrink } from "./fakeShrink";
import { makeT } from "@/shell/services";
import { renderInShell } from "../../../helpers/renderInShell";
import { FJORDLYS, fakeIndex, linesOf } from "./fakeIndex";

const VISUAL = [
  "[00:20:00] photo_01.jpg: A whiteboard with three boxes.",
  "[00:31:10] photo_02.png: A spreadsheet of prices ¶ Basic 49",
  "[00:40:00] photo_03.jpg:",
];
const BYTES = new Uint8Array([1, 2, 3]);

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

let f: ReturnType<typeof fakeIndex>;
let read: ReturnType<typeof vi.fn>;
let watched: Map<Element, (near: boolean) => void>;
let watch: ReturnType<typeof vi.fn>;
let made: string[];
let revoked: string[];
let shrink: ShrinkQueue;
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
  shrink = makeShrinkQueue();
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${made.length + 1}`;
    made.push(url);
    return url;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn((url: string) => { revoked.push(url); }) as typeof URL.revokeObjectURL;
});
afterEach(() => {
  cleanup();
  document.documentElement.style.overflow = "";
  for (const el of document.body.children) el.removeAttribute("inert");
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
  if (deps) shrink = makeShrinkQueue(deps);
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} pictures={{ read, readPreview: read, watch, shrink }} />);
  await flush();
  await open(0);
}
const article = () => screen.getByRole("article", { name: FJORDLYS.title });
const back = () => click(within(article()).getByRole("button", { name: "Back" }));
async function near(n: number, on: boolean) {
  const el = [...watched.keys()].find((e) => e.getAttribute("data-line") === String(n));
  if (!el) throw new Error(`block ${n} is not watched`);
  await act(async () => { watched.get(el)!(on); });
  await flush();
}
const openFull = async (name = "photo_01.jpg", n = 1) => {
  await near(n, true);
  await click(screen.getByRole("button", { name: `Show ${name} at full size` }));
  return screen.getByRole("dialog");
};
const closeBtn = () => within(screen.getByRole("dialog")).getByRole("button", { name: "Close" });
const escape = async () => {
  await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); });
  await flush();
};

describe("focus stays in the full view", () => {
  it("Tab and Shift+Tab on Close are prevented and the focus stays on Close", async () => {
    await mount();
    await openFull();
    expect(document.activeElement).toBe(closeBtn());
    for (const shiftKey of [false, true]) {
      let notPrevented = true;
      await act(async () => { notPrevented = fireEvent.keyDown(closeBtn(), { key: "Tab", shiftKey }); });
      expect(notPrevented).toBe(false);
      expect(document.activeElement).toBe(closeBtn());
    }
  });

  it("Tab brings the focus back to Close when it is not on it", async () => {
    await mount();
    await openFull();
    for (const shiftKey of [false, true]) {
      act(() => { closeBtn().blur(); });
      expect(document.activeElement).toBe(document.body);
      let notPrevented = true;
      await act(async () => { notPrevented = fireEvent.keyDown(document.body, { key: "Tab", shiftKey }); });
      expect(notPrevented).toBe(false);
      expect(document.activeElement).toBe(closeBtn());
    }
  });
});

describe("the focus going back on close", () => {
  it("lands on the preview, which is no longer inert when it gets it (a real engine ignores focus() inside an inert part)", async () => {
    // jsdom does not enforce inert: here focus() does nothing on an element inside an inert part, as in a browser.
    const realFocus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, o?: FocusOptions) {
      if (this.closest("[inert]") === null) realFocus.call(this, o);
    });
    await mount();
    await near(1, true);
    const opener = screen.getByRole("button", { name: "Show photo_01.jpg at full size" });
    for (const how of ["escape", "close", "view"] as const) {
      await click(opener);
      expect(document.activeElement).toBe(closeBtn());
      if (how === "escape") await escape();
      else if (how === "close") await click(closeBtn());
      else await click(screen.getByRole("dialog"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(opener);
    }
  });
});

describe("the page behind the full view", () => {
  it("is inert while it is open and not afterwards; an element that was inert keeps it", async () => {
    const other = document.createElement("div");
    other.setAttribute("inert", "");
    document.body.appendChild(other);
    const free = document.createElement("div");
    document.body.appendChild(free);
    await mount();
    await openFull();
    const app = article().closest("body > div")!;
    const dialog = screen.getByRole("dialog");
    expect(app.hasAttribute("inert")).toBe(true);
    expect(free.hasAttribute("inert")).toBe(true);
    expect(dialog.hasAttribute("inert")).toBe(false);
    await escape();
    expect(app.hasAttribute("inert")).toBe(false);
    expect(free.hasAttribute("inert")).toBe(false);
    expect(other.hasAttribute("inert")).toBe(true);
    other.remove();
    free.remove();
  });

  it("is not inert any more after Back while the view is open", async () => {
    await mount();
    await openFull();
    const app = document.body.firstElementChild as Element;
    expect(app.hasAttribute("inert")).toBe(true);
    cleanup();
    for (const el of document.body.children) expect(el.hasAttribute("inert")).toBe(false);
  });

  it("does not scroll while it is open; the overflow is put back as it was, empty or not", async () => {
    await mount();
    await openFull();
    expect(document.documentElement.style.overflow).toBe("hidden");
    await escape();
    expect(document.documentElement.style.overflow).toBe("");
    document.documentElement.style.overflow = "clip";
    await click(screen.getByRole("button", { name: "Show photo_01.jpg at full size" }));
    expect(document.documentElement.style.overflow).toBe("hidden");
    cleanup();
    expect(document.documentElement.style.overflow).toBe("clip");
  });
});

describe("the full view's picture has a text alternative", () => {
  it("the lead line of its block, else the file name; the window keeps the file name as its label", async () => {
    await mount();
    await near(2, true);
    await click(screen.getByRole("button", { name: "Show photo_02.png at full size" }));
    let dialog = screen.getByRole("dialog", { name: "photo_02.png" });
    expect(dialog.querySelector("img")!.getAttribute("alt")).toBe("A spreadsheet of prices");
    await escape();
    await near(3, true);
    await click(screen.getByRole("button", { name: "Show photo_03.jpg at full size" }));
    dialog = screen.getByRole("dialog", { name: "photo_03.jpg" });
    expect(dialog.querySelector("img")!.getAttribute("alt")).toBe("photo_03.jpg");
  });
});

describe("a block whose meeting changes under the same place", () => {
  const lines = linesOf("visual.txt", { lines: [VISUAL[0]], to: 1, total: 1 });
  const props = (id: string) => ({ id, lines, hit: null, t: makeT("en"), pictures: { read, readPreview: read, watch, shrink } });
  const only = () => [...watched.keys()][0];
  const fire = async (on: boolean) => { await act(async () => { watched.get(only())!(on); }); await flush(); };

  it("never shows the revoked URL and reads its new picture when it comes near", async () => {
    const view = renderInShell(<ImageBlocks {...props("m1")} />);
    await fire(true);
    expect(document.querySelector("img")!.getAttribute("src")).toBe("blob:test/1");
    view.rerender(<ImageBlocks {...props("m2")} />);
    await flush();
    expect(revoked).toEqual(["blob:test/1"]);
    expect(document.querySelector('img[src="blob:test/1"]')).toBeNull();
    await fire(true);
    expect(read).toHaveBeenLastCalledWith("m2", "photo_01.jpg");
    expect(document.querySelector("img")!.getAttribute("src")).toBe("blob:test/2");
  });

  it("reads the new picture although the old one could not be read", async () => {
    read.mockResolvedValueOnce(null);
    const view = renderInShell(<ImageBlocks {...props("m1")} />);
    await fire(true);
    expect(screen.getByText("This picture could not be read from the meeting folder.")).toBeTruthy();
    view.rerender(<ImageBlocks {...props("m2")} />);
    await flush();
    expect(screen.queryByText("This picture could not be read from the meeting folder.")).toBeNull();
    expect(document.querySelector("[data-preview]")!.getAttribute("data-preview")).toBe("empty");
    await fire(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith("m2", "photo_01.jpg");
    expect(document.querySelector("img")!.getAttribute("src")).toBe("blob:test/1");
  });
});

describe("the full view while the original is read", () => {
  const view = () => screen.getByRole("dialog").querySelector("img")!;
  const shown = (n: number) => article().querySelector(`[data-line="${n}"] img`)!.getAttribute("src");
  const holdFullRead = () => {
    const late: { answer: (b: Uint8Array | null) => void } = { answer: () => {} };
    read.mockImplementationOnce(() => new Promise<Uint8Array | null>((resolve) => { late.answer = resolve; }));
    return late;
  };

  it("shows the copy at the original's size until the original is ready, then the original in the same box; a portrait photo keeps its shape", async () => {
    const s = fakeShrink();
    s.sizes = [[3840, 2160], [1080, 1920]];
    await mount(s.deps);
    await near(1, true);
    await near(2, true);
    expect(s.small).toHaveLength(2);
    const copy = shown(1);
    const late = holdFullRead();
    await click(screen.getByRole("button", { name: "Show photo_01.jpg at full size" }));
    expect(view().getAttribute("src")).toBe(copy);
    expect(view().style.aspectRatio).toBe("3840 / 2160");
    expect(view().style.width).toBe("100%");
    expect(view().style.maxWidth).toBe(`min(3840px, 100%, calc((100vh - 6rem) * ${3840 / 2160}))`);
    const box = view().getAttribute("style");
    await act(async () => { late.answer(BYTES); });
    await flush();
    expect(view().getAttribute("src")).toBe(made.at(-1));
    expect(view().getAttribute("src")).not.toBe(copy);
    expect(view().getAttribute("style")).toBe(box);
    await escape();
    await click(screen.getByRole("button", { name: "Show photo_02.png at full size" }));
    expect(view().style.aspectRatio).toBe("1080 / 1920");
    expect(view().style.maxWidth).toBe(`min(1080px, 100%, calc((100vh - 6rem) * ${1080 / 1920}))`);
  });

  it("a failed read of the original keeps the copy in the view and adds no line; nothing is logged", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const s = fakeShrink();
    await mount(s.deps);
    await near(1, true);
    const copy = shown(1);
    const before = made.length;
    read.mockRejectedValueOnce(new Error(`failed to open file at path: /Users/ann/Documents/Arvid/events/${FJORDLYS.id}/photo_01.jpg`));
    await click(screen.getByRole("button", { name: "Show photo_01.jpg at full size" }));
    expect(view().getAttribute("src")).toBe(copy);
    expect(view().style.aspectRatio).toBe("3840 / 2160");
    await escape();
    read.mockResolvedValueOnce(null);
    await click(screen.getByRole("button", { name: "Show photo_01.jpg at full size" }));
    expect(view().getAttribute("src")).toBe(copy);
    expect(made).toHaveLength(before);
    expect(screen.queryByText("This picture could not be read from the meeting folder.")).toBeNull();
    expect(spies.flatMap((x) => x.mock.calls)).toEqual([]);
  });

  it("a failed read of the original that answers after its block went far: at the close the frame is empty, without the could-not-be-read line, and near again the picture is read and shown", async () => {
    const s = fakeShrink();
    await mount(s.deps);
    await near(1, true);
    const late = holdFullRead();
    await click(screen.getByRole("button", { name: "Show photo_01.jpg at full size" }));
    await near(1, false);
    await act(async () => { late.answer(null); });
    await flush();
    await escape();
    expect(article().querySelector('[data-line="1"] [data-preview]')!.getAttribute("data-preview")).toBe("empty");
    expect(screen.queryByText("This picture could not be read from the meeting folder.")).toBeNull();
    const reads = read.mock.calls.length;
    await near(1, true);
    expect(read).toHaveBeenCalledTimes(reads + 1);
    expect(shown(1)).toBe(made.at(-1));
  });

  it("in the fallback (no image decode, as in jsdom) the view shows the original in a URL of its own, with no box of its own", async () => {
    await mount();
    await near(1, true);
    await click(screen.getByRole("button", { name: "Show photo_01.jpg at full size" }));
    expect(view().getAttribute("src")).toBe("blob:test/2");
    expect(view().getAttribute("style")).toBeNull();
    expect(made).toEqual(["blob:test/1", "blob:test/2"]);
  });
});

describe("the preview and the full view read different files", () => {
  it("a block's preview is read with readPreview (the saved copy first), the full view with read (the original)", async () => {
    const readPreview = vi.fn(async (_id: string, _name: string): Promise<Uint8Array | null> => BYTES);
    renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} pictures={{ read, readPreview, watch, shrink }} />);
    await flush();
    await open(0);
    await near(1, true);
    expect(readPreview.mock.calls).toStrictEqual([[FJORDLYS.id, "photo_01.jpg"]]);
    expect(read).not.toHaveBeenCalled();
    await click(screen.getByRole("button", { name: "Show photo_01.jpg at full size" }));
    expect(read.mock.calls).toStrictEqual([[FJORDLYS.id, "photo_01.jpg"]]);
    expect(readPreview).toHaveBeenCalledTimes(1);
  });
});
