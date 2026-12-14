// @vitest-environment jsdom
// The Images section of the meeting page as picture blocks (Ruling 7) over the fake client: one block per visual.txt
// line, in order, each with its heading (time · file name) and a divider before every block but the first; a photo is
// one paragraph; a screenshot's naming line, its text lines and its look are separate parts, the look in a quieter
// style; two parts are a naming line and a text line; an empty body is a heading alone; a line without the head is a
// block without a heading; the text is drawn as text, never markup; a hit on a picture's line marks that block's parts
// and scrolls to it, and a picture file changed since the search is scrolled to without a mark.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { renderInShell } from "../../../helpers/renderInShell";
import { FJORDLYS, FP, fakeIndex, found, hit, linesOf } from "./fakeIndex";

const VISUAL = [
  "[00:20:00] photo_01.jpg: A whiteboard with three boxes: plan, build, check.",
  "[00:31:10] photo_02.png: A spreadsheet of prices ¶ Basic 49 ¶ Pro 99 ¶ Two columns, the second in bold.",
  "[00:35:00] photo_03.png: A slide ¶ Pricing tiers",
  "Written by hand <b>not bold</b>",
  "[00:41:00] photo_05.jpg: ",
];

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

let f: ReturnType<typeof fakeIndex>;
let scrolled: string[];
const realScroll = Element.prototype.scrollIntoView;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  f.answers.lines = (p: { file: string }) =>
    (p.file === "visual.txt" ? linesOf(p.file, { lines: VISUAL, to: VISUAL.length, total: VISUAL.length }) : linesOf(p.file));
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.getAttribute("data-line") ?? "?");
  } as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Element.prototype.scrollIntoView = realScroll;
});

const click = async (el: HTMLElement) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};
async function fromList() {
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
  await flush();
  await click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]);
}
async function fromHit(h: ReturnType<typeof hit>) {
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
  await flush();
  f.answers.search = () => found({ hits: [{ meeting: FJORDLYS, passages: [h], more: 0 }], hit_count: 1, meeting_count: 1 });
  await act(async () => { fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "basic" } }); });
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  await flush();
  await click(within(screen.getByRole("list", { name: "Hits" })).getByRole("button", { name: /^Screenshot photo_02\.png/ }));
}
const images = () => within(screen.getByRole("article", { name: FJORDLYS.title })).getByRole("region", { name: "Images" });
const blocks = () => Array.from(images().querySelectorAll<HTMLElement>("[data-line]"));
const block = (n: number) => images().querySelector<HTMLElement>(`[data-line="${n}"]`)!;
const heading = (el: HTMLElement) => el.querySelector("h4")?.textContent ?? null;
const parts = (el: HTMLElement) => Array.from(el.querySelectorAll("[data-part]")).map((p) => [p.getAttribute("data-part"), p.textContent]);
const PICTURE_HIT = hit({
  passage: 9, source: "visual", file: "visual.txt", line_start: 2, line_end: 2, at: "00:31:10", speaker: null,
  photo: "photo_02.png", visual_kind: "screenshot", fp: FP["visual.txt"], snippet: "\u0002Basic\u0003 49",
});

describe("the picture blocks", () => {
  it("each line of the file is its own block, in order, with its heading and a divider before every block but the first", async () => {
    await fromList();
    expect(blocks().map((b) => b.getAttribute("data-line"))).toEqual(["1", "2", "3", "4", "5"]);
    expect(blocks().map(heading)).toEqual(["00:20:00 · photo_01.jpg", "00:31:10 · photo_02.png", "00:35:00 · photo_03.png", null, "00:41:00 · photo_05.jpg"]);
    expect(images().querySelectorAll("hr")).toHaveLength(4);
    for (const b of blocks().slice(1)) expect(b.previousElementSibling?.tagName, b.getAttribute("data-line")!).toBe("HR");
    expect(blocks()[0].previousElementSibling?.tagName).not.toBe("HR");
  });

  it("a photo is one paragraph", async () => {
    await fromList();
    expect(parts(block(1))).toEqual([["lead", "A whiteboard with three boxes: plan, build, check."]]);
  });

  it("a screenshot's naming line, its text lines and its look are set apart, the look in a quieter style", async () => {
    await fromList();
    expect(parts(block(2))).toEqual([["lead", "A spreadsheet of prices"], ["text", "Basic 49"], ["text", "Pro 99"], ["look", "Two columns, the second in bold."]]);
    expect(block(2).textContent).not.toContain("¶");
    expect(block(2).querySelectorAll("br")).toHaveLength(0);
    const look = block(2).querySelector('[data-part="look"]')!;
    const text = block(2).querySelector('[data-part="text"]')!;
    expect(look.className).not.toBe(text.className);
  });

  it("two parts: the second is a text line, not the look", async () => {
    await fromList();
    expect(parts(block(3))).toEqual([["lead", "A slide"], ["text", "Pricing tiers"]]);
  });

  it("a line without the head is a block without a heading, and its text is drawn as text", async () => {
    await fromList();
    expect(heading(block(4))).toBeNull();
    expect(parts(block(4))).toEqual([["lead", "Written by hand <b>not bold</b>"]]);
    expect(block(4).querySelector("b")).toBeNull();
  });

  it("an empty body is its heading alone", async () => {
    await fromList();
    expect(heading(block(5))).toBe("00:41:00 · photo_05.jpg");
    expect(parts(block(5))).toEqual([]);
  });

  it("a hit on a picture's line marks every part of its block, not its heading, and scrolls to it", async () => {
    await fromHit(PICTURE_HIT);
    expect(blocks().filter((b) => b.querySelector("mark")).map((b) => b.getAttribute("data-line"))).toEqual(["2"]);
    expect(block(2).querySelectorAll("mark")).toHaveLength(4);
    expect(block(2).querySelector("h4")!.querySelector("mark")).toBeNull();
    expect(scrolled).toEqual(["2"]);
  });

  it("a picture file changed since the search: its block is scrolled to and nothing is marked", async () => {
    await fromHit({ ...PICTURE_HIT, fp: "1-1731400099000000000" });
    expect(within(images()).getByText("This file changed since the search")).toBeTruthy();
    expect(images().querySelectorAll("mark")).toHaveLength(0);
    expect(scrolled).toEqual(["2"]);
  });
});
