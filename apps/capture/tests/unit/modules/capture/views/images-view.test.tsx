// @vitest-environment jsdom
// The larger view (Ruling 31): every image of the meeting in the main window,
// oldest first, each with its time, its number in words ("Photo 3"), picture (read from the meeting
// folder by main) and full text, a screenshot's reading one line per line. A
// picture that cannot be read says so in its place. Close (or Escape) closes
// it, and the pictures' object addresses are released.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { ImagesView } from "@/modules/capture/views/images-view";
import type { VisualEntry } from "@/modules/capture/lib/visualContext";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const AT = new Date(2026, 8, 8, 10, 42, 13);
const READING = "A spreadsheet of Q3 prices by product.\nProduct | Q3 | Q4\nBasic | 420 | 450";
const e = (n: number, over: Partial<VisualEntry> = {}): VisualEntry => ({
  id: `v${n}`, file: `photo_${String(n).padStart(2, "0")}.png`, takenAt: AT, source: "paste", status: "described", text: `Photo ${n}.`, ...over,
});
const ENTRIES: VisualEntry[] = [
  ...Array.from({ length: 7 }, (_, i) => e(i + 1)),
  e(8, { source: "screen", kind: "screenshot", text: READING }),
  e(9, { source: "screen", kind: "screenshot", status: "pending", text: undefined }),
  e(10, { status: "failed", failure: "failed", text: undefined, photoLimit: { kind: "photos" } }),
];
let urls = 0;
beforeEach(() => {
  urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:picture-${++urls}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); });

function show(over: { open?: boolean; screenshotsRead?: boolean; entries?: VisualEntry[] } = {}) {
  const readImage = vi.fn(async (file: string) => (file === "photo_03.png" ? null : new Uint8Array([0x89, 0x50, 0x4e, 0x47])));
  const onClose = vi.fn();
  const utils = renderInShell(<ImagesView open={over.open ?? true} entries={over.entries ?? ENTRIES} screenshotsRead={over.screenshotsRead ?? true} readImage={readImage} onClose={onClose} />);
  return { readImage, onClose, ...utils };
}
const dialog = () => screen.getByRole("dialog", { name: "All images" });
const items = () => within(dialog()).getAllByRole("listitem");

describe("the larger view", () => {
  it("lists every image of the meeting, oldest first, with its time and its number in words, never the file name", () => {
    show();
    expect(items()).toHaveLength(10);
    expect(items().map((li) => li.textContent?.match(/(Photo|Screenshot) \d+/)?.[0])).toEqual(ENTRIES.map((x) => `${x.kind === "screenshot" ? "Screenshot" : "Photo"} ${Number(/\d+/.exec(x.file)![0])}`));
    expect(items().some((li) => /photo_\d+/.test(li.textContent ?? ""))).toBe(false);
    expect(items()[0].textContent).toContain("10:42");
  });

  it("reads each picture once, by its file name, and shows it", async () => {
    const s = show();
    await waitFor(() => expect(within(dialog()).getAllByRole("img")).toHaveLength(9));
    expect(s.readImage.mock.calls.map(([f]) => f).sort()).toEqual(ENTRIES.map((x) => x.file).sort());
    expect(within(items()[0]).getByRole("img").getAttribute("src")).toMatch(/^blob:picture-/);
    expect(within(items()[0]).getByRole("img").getAttribute("alt")).toBe("Photo 1");
  });

  it("a picture that cannot be read says so in its place", async () => {
    show();
    await waitFor(() => expect(within(items()[2]).getByText("The picture could not be read.")).not.toBeNull());
    expect(within(items()[2]).queryByRole("img")).toBeNull();
  });

  it("a screenshot's reading shows one line per line", () => {
    show();
    for (const line of READING.split("\n")) expect(within(items()[7]).getByText(line).tagName).toBe("P");
  });

  it("a photo's description is one paragraph", () => {
    show();
    expect(within(items()[0]).getByText("Photo 1.").tagName).toBe("P");
  });

  it("a waiting screenshot says reading… in Arvid Open and describing… in the team build", () => {
    show({ screenshotsRead: true });
    expect(within(items()[8]).getByText("Reading…")).not.toBeNull();
    cleanup();
    show({ screenshotsRead: false });
    expect(within(items()[8]).getByText("Describing…")).not.toBeNull();
  });

  it("a refused photo keeps its words", () => {
    show();
    expect(within(items()[9]).getByText("You've used your photos.")).not.toBeNull();
  });

  it("Close and Escape close it, and every picture's address is released when it goes", async () => {
    const s = show();
    await waitFor(() => expect(within(dialog()).getAllByRole("img")).toHaveLength(9));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(s.onClose).toHaveBeenCalledTimes(2);
    act(() => { s.unmount(); });
    expect(vi.mocked(URL.revokeObjectURL).mock.calls.map(([u]) => u).sort()).toEqual(
      vi.mocked(URL.createObjectURL).mock.results.map((r) => r.value).sort(),
    );
  });

  it("while it is open, a new entries list (a description arriving, an image added) reads only the picture it has not read", async () => {
    const readImage = vi.fn(async (_file: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const view = (entries: VisualEntry[]) => <ImagesView open entries={entries} screenshotsRead readImage={readImage} onClose={() => {}} />;
    const utils = renderInShell(view([e(1), e(2, { status: "pending", text: undefined })]));
    await waitFor(() => expect(within(dialog()).getAllByRole("img")).toHaveLength(2));
    utils.rerender(view([e(1), e(2)]));
    utils.rerender(view([e(1), e(2), e(3)]));
    await waitFor(() => expect(within(dialog()).getAllByRole("img")).toHaveLength(3));
    expect(readImage.mock.calls.map(([f]) => f)).toEqual(["photo_01.png", "photo_02.png", "photo_03.png"]);
  });

  it("a picture that arrives after Close makes no address and draws nothing", async () => {
    let answer: (b: Uint8Array | null) => void = () => {};
    const readImage = vi.fn((_file: string) => new Promise<Uint8Array | null>((resolve) => { answer = resolve; }));
    const view = (open: boolean) => <ImagesView open={open} entries={[e(1)]} screenshotsRead readImage={readImage} onClose={() => {}} />;
    const utils = renderInShell(view(true));
    expect(readImage).toHaveBeenCalledTimes(1);
    utils.rerender(view(false));
    await act(async () => { answer(new Uint8Array([0x89, 0x50, 0x4e, 0x47])); });
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closed: nothing is drawn and nothing is read", () => {
    const s = show({ open: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(s.readImage).not.toHaveBeenCalled();
  });

  it("every new text has its Norwegian words (authored, not switched on)", () => {
    const table = { en: en as Record<string, string>, nb: nb as Record<string, string> };
    for (const k of ["capture.visual.reading", "capture.images.title", "capture.images.close", "capture.images.noPicture"]) {
      expect(table.en[k], k).toBeTruthy();
      expect(table.nb[k], k).toBeTruthy();
      expect(table.nb[k], k).not.toBe(table.en[k]);
    }
    expect(table.nb["capture.visual.reading"]).toBe("Leser…");
  });
});
