// @vitest-environment jsdom
// The meeting page (Ruling 19) over the fake client: a hit opens its meeting's page with every file read through the
// index; the sections in words and in order (summaries, notes, images, transcript, translations folded); the hit's
// lines marked and the first scrolled into view; a file changed since the search says so, is scrolled to and has no
// line marked; a list row, a group's own button and a title hit open at the top; a screenshot's reading is drawn as
// its parts; a translation holding the hit is unfolded; Open folder opens the meeting's own folder; Back returns to the
// hits as they were; a meeting or a file the index no longer has, and a file too long to show, each say so. The page
// has no refused state: the helper reads a file's lines from the index only (the text as of the last scan).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";

const writeText = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText }));
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { formatDate } from "@/modules/meetings/lib/format";
import { renderInShell } from "../../../helpers/renderInShell";
import { ERR, FJORDLYS, FP, T0, TRANSCRIPT, fakeIndex, found, hit, linesOf, meetingPage } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await flush();
};

let f: ReturnType<typeof fakeIndex>;
let openFolder: ReturnType<typeof vi.fn>;
let scrolled: string[];
const realScroll = Element.prototype.scrollIntoView;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  openFolder = vi.fn();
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

async function mount() {
  renderInShell(<MeetingsScreen client={f.client} openFolder={openFolder} />);
  await flush();
}
const click = async (el: HTMLElement) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};
const box = () => screen.getByRole("searchbox", { name: "Search meetings" });
async function searchFor(q: string, result: unknown) {
  f.answers.search = () => result;
  await act(async () => { fireEvent.change(box(), { target: { value: q } }); });
  await wait(250);
}
const ONE = (h = hit()) => found({ hits: [{ meeting: FJORDLYS, passages: [h], more: 0 }], hit_count: 1, meeting_count: 1 });
const hitButton = (name: RegExp) => within(screen.getByRole("list", { name: "Hits" })).getByRole("button", { name });
const page = () => screen.getByRole("article", { name: FJORDLYS.title });
const section = (name: string) => within(page()).getByRole("region", { name, hidden: true });
const marked = (el: HTMLElement) =>
  Array.from(el.querySelectorAll("[data-line]")).filter((p) => p.querySelector("mark")).map((p) => p.getAttribute("data-line"));
const fromList = async () => {
  await mount();
  await click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]);
};
const TRANSLATION_HIT = hit({ passage: 7, source: "translation", file: "translated_nb.txt", lang: "nb", line_start: 1, line_end: 1, at: "00:14:05", speaker: null, fp: FP["translated_nb.txt"], snippet: "… \u0002prisen\u0003 for det andre året …" });
const TITLE_HIT = hit({ passage: 5, source: "title", file: "", line_start: 0, line_end: 0, at: null, speaker: null, fp: null, snippet: "Customer call \u0002Fjordlys\u0003" });

describe("the meeting page", () => {
  it("a hit opens its meeting's page, with every file read through the index", async () => {
    await mount();
    await searchFor("pricing", ONE());
    await click(hitButton(/^Transcript, 00:14:05, lines 212–215/));
    expect(f.client.meeting.mock.calls).toEqual([[FJORDLYS.id]]);
    const asked = f.client.lines.mock.calls.map((c: unknown[]) => c[0] as { file: string }).sort((a: { file: string }, b: { file: string }) => a.file.localeCompare(b.file));
    expect(asked).toStrictEqual(["notes.txt", "summary_en.txt", "transcript.txt", "translated_nb.txt", "visual.txt"].map((file) => ({ id: FJORDLYS.id, file })));
    expect(page()).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Hits" })).toBeNull();
  });

  it("the title, the date, the length and the people head the page", async () => {
    await fromList();
    expect(within(page()).getByRole("heading", { level: 2, name: FJORDLYS.title })).toBeTruthy();
    expect(page().textContent).toContain(formatDate(T0, "en"));
    expect(page().textContent).toContain("48 min");
    expect(page().textContent).toContain("Kari Nordmann, Per Hansen");
  });

  it("the sections in words and in order, translations folded, no file name shown", async () => {
    await fromList();
    const names = within(page()).getAllByRole("region", { hidden: true }).map((r) => r.getAttribute("aria-label"));
    expect(names).toEqual(["Summary · English", "Notes", "Images", "Transcript", "Translation · Norwegian Bokmål"]);
    const details = section("Translation · Norwegian Bokmål").closest("details");
    expect(details).not.toBeNull();
    expect(details!.open).toBe(false);
    expect(page().textContent).not.toMatch(/\.txt\b/);
  });

  it("the hit's lines are marked and the first is scrolled into view", async () => {
    await mount();
    await searchFor("pricing", ONE());
    await click(hitButton(/^Transcript, 00:14:05, lines 212–215/));
    expect(marked(section("Transcript"))).toEqual(["212", "213", "214", "215"]);
    expect(marked(page())).toEqual(["212", "213", "214", "215"]);
    // THEM before the words is the speaker mark; the rest of the line is as written.
    expect(section("Transcript").querySelector('[data-line="212"]')!.textContent).toBe(TRANSCRIPT[211].replace("THEM: ", "Them"));
    expect(section("Transcript").querySelector('[data-line="212"] [data-slot="speaker-mark"]')!.getAttribute("data-speaker")).toBe("them");
    expect(scrolled).toEqual(["212"]);
  });

  it("a file changed since the search says so, is scrolled to the line, and has no line marked", async () => {
    f.answers.lines = (p: { file: string }) => (p.file === "transcript.txt" ? linesOf(p.file, { fp: "9100-1731400099000000000" }) : linesOf(p.file));
    await mount();
    await searchFor("pricing", ONE());
    await click(hitButton(/^Transcript, 00:14:05, lines 212–215/));
    expect(within(section("Transcript")).getByText("This file changed since the search")).toBeTruthy();
    expect(page().querySelectorAll("mark")).toHaveLength(0);
    expect(scrolled).toEqual(["212"]);
  });

  it("a meeting opened from the list opens at the top: nothing marked, nothing scrolled", async () => {
    await fromList();
    expect(page().querySelectorAll("mark")).toHaveLength(0);
    expect(scrolled).toEqual([]);
    expect(screen.queryByText("This file changed since the search")).toBeNull();
  });

  it("a title hit, and a group's own button, open the page at the top", async () => {
    await mount();
    await searchFor("Fjordlys", ONE(TITLE_HIT));
    await click(hitButton(/^Meeting details/));
    expect(page().querySelectorAll("mark")).toHaveLength(0);
    expect(scrolled).toEqual([]);
    await click(within(page()).getByRole("button", { name: "Back" }));
    const group = screen.getByRole("list", { name: "Hits" }).children[0] as HTMLElement;
    await click(within(group).getAllByRole("button")[0]);
    expect(page().querySelectorAll("mark")).toHaveLength(0);
    expect(scrolled).toEqual([]);
  });

  it("a screenshot's reading is drawn as its parts, never with ¶ or a line break", async () => {
    await fromList();
    const line = section("Images").querySelector('[data-line="2"]')!;
    expect(line.textContent).not.toContain("¶");
    expect(line.querySelectorAll("br")).toHaveLength(0);
    expect(Array.from(line.querySelectorAll("[data-part]")).map((p) => p.textContent)).toEqual(["Slide", "Pricing tiers", "Basic 49 / Pro 99"]);
  });

  it("a translation that holds the hit is unfolded, marked and scrolled to", async () => {
    await mount();
    await searchFor("prisen", ONE(TRANSLATION_HIT));
    await click(hitButton(/^Translation · Norwegian Bokmål, 00:14:05, line 1/));
    const tr = section("Translation · Norwegian Bokmål");
    expect(tr.closest("details")!.open).toBe(true);
    expect(marked(tr)).toEqual(["1"]);
    expect(marked(section("Transcript"))).toEqual([]);
    expect(scrolled).toEqual(["1"]);
  });

  it("a Near match opens its meeting's page at its line", async () => {
    const near = { meeting: FJORDLYS, passage: hit({ passage: 21, source: "notes", file: "notes.txt", line_start: 2, line_end: 2, at: "00:21:00", speaker: null, fp: FP["notes.txt"], snippet: "Send the \u0002offer\u0003 by Friday" }), share: 0.5 };
    await mount();
    await searchFor("offr", found({ near: [near] }));
    await click(within(screen.getByRole("region", { name: "Near matches" })).getByRole("button"));
    expect(marked(section("Notes"))).toEqual(["2"]);
    expect(scrolled).toEqual(["2"]);
  });

  it("Open folder, under ⋯, opens the meeting's own folder", async () => {
    await fromList();
    expect(within(page()).queryByRole("button", { name: "Open folder" })).toBeNull();
    await click(within(page()).getByRole("button", { name: "More" }));
    await click(within(page()).getByRole("menuitem", { name: "Open folder" }));
    expect(openFolder.mock.calls).toEqual([[FJORDLYS.id]]);
    expect(within(page()).queryByRole("menu")).toBeNull();
  });

  it("the jump row names the parts the meeting has, with the images counted, and Copy summary copies the summary", async () => {
    await fromList();
    const row = within(page()).getByRole("navigation", { name: "Parts of the meeting" });
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Summary", "Notes", expect.stringMatching(/^Images \d+$/), "Transcript"]);
    await click(within(page()).getByRole("button", { name: "Copy summary" }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String(writeText.mock.calls[0][0]).length).toBeGreaterThan(0);
    expect(within(page()).getByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("a jump scrolls the page's own scroll area so the part starts under the header", async () => {
    await fromList();
    const area = page().closest<HTMLElement>("[data-near-root]")!;
    const calls: number[] = [];
    area.scrollTo = ((o: ScrollToOptions) => { calls.push(o.top ?? -1); }) as typeof area.scrollTo;
    const row = within(page()).getByRole("navigation", { name: "Parts of the meeting" });
    await click(within(row).getByRole("button", { name: "Transcript" }));
    expect(calls).toHaveLength(1);
  });

  it("Back returns to the hits as they were, without asking again", async () => {
    await mount();
    await searchFor("pricing", ONE());
    await click(hitButton(/^Transcript, 00:14:05, lines 212–215/));
    await click(within(page()).getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByRole("list", { name: "Hits" })).toBeTruthy();
    expect((box() as HTMLInputElement).value).toBe("pricing");
    expect(f.client.search).toHaveBeenCalledTimes(1);
    expect(f.client.meeting).toHaveBeenCalledTimes(1);
  });

  it("a meeting the index no longer has says so, with Back", async () => {
    f.fail("meeting", ERR.notFound);
    await mount();
    await click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]);
    expect(screen.getByText("This meeting is no longer in the search index.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(f.client.lines).not.toHaveBeenCalled();
  });

  it("a file that is gone and a file too long to show each say so in their own section", async () => {
    f.answers.lines = (p: { file: string }) => {
      if (p.file === "notes.txt") throw ERR.notFound;
      if (p.file === "transcript.txt") return linesOf(p.file, { to: 100, lines: TRANSCRIPT.slice(0, 100), truncated: true });
      return linesOf(p.file);
    };
    await fromList();
    expect(within(section("Notes")).getByText("This file is no longer in the meeting folder.")).toBeTruthy();
    expect(within(section("Transcript")).getByText("This file is too long to show in full here. Open folder shows all of it.")).toBeTruthy();
    expect(section("Transcript").querySelectorAll("[data-line]")).toHaveLength(100);
  });

  it("a meeting called capture is headed and named by its topic, whole in the heading's title; no topic keeps capture; a real name keeps its name", async () => {
    const open = async (m: Record<string, unknown>) => {
      cleanup();
      f = fakeIndex();
      f.answers.list = () => ({ meetings: [m], total: 1 });
      f.answers.meeting = () => meetingPage({ meeting: m });
      await fromList();
    };
    await open({ ...FJORDLYS, title: "capture", topic: "Price for next year" });
    const h2 = within(screen.getByRole("article", { name: "Price for next year" })).getByRole("heading", { level: 2 });
    expect(h2.textContent).toBe("Price for next year");
    expect(h2.getAttribute("title")).toBe("Price for next year");
    expect(h2.classList.contains("line-clamp-3")).toBe(true);
    expect(h2.className).toContain("[overflow-wrap:anywhere]");
    expect(h2.className).not.toMatch(/(^|\s)(block|flex|inline[-\w]*)(\s|$)/);
    await open({ ...FJORDLYS, title: "capture", topic: null });
    expect(within(screen.getByRole("article", { name: "capture" })).getByRole("heading", { level: 2 }).textContent).toBe("capture");
    await open({ ...FJORDLYS, title: "Customer call Fjordlys", topic: "Price for next year" });
    expect(within(page()).getByRole("heading", { level: 2 }).textContent).toBe("Customer call Fjordlys");
  });
});
