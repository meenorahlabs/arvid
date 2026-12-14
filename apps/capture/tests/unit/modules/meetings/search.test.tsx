// @vitest-environment jsdom
// Search on the Meetings screen (Rulings 14 and 19) over the fake client: the box asks 250 ms after its last key, once;
// an answer for an older text is never shown over a newer one; the hits are grouped by meeting, at most 3 each with
// "N more in this meeting"; the helper's two markers become the screen's own highlight and its text is never markup;
// Near matches follow the hits under their own heading; "No hits" only when both are empty; a line says when more
// meetings have hits than the groups shown (the helper's meeting_count); clearing the box goes back
// to the list at once; the filters and the sort go with the words; a failure says so in words, and no log line holds
// a word that was searched.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { formatDate } from "@/modules/meetings/lib/format";
import { renderInShell } from "../../../helpers/renderInShell";
import { ERR, FJORDLYS, T0, WEEKLY, fakeIndex, found, hit, row } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await flush();
};

let f: ReturnType<typeof fakeIndex>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mount() {
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
  await flush();
}
const box = () => screen.getByRole("searchbox", { name: "Search meetings" });
const type = (text: string) => act(async () => { fireEvent.change(box(), { target: { value: text } }); });
const searchCalls = () => f.client.search.mock.calls.map((c: unknown[]) => c[0]);
const listCalls = () => f.client.list.mock.calls.map((c: unknown[]) => c[0]);
const hits = () => screen.getByRole("list", { name: "Hits" });
const groups = () => Array.from(hits().children) as HTMLElement[];
const marks = (el: HTMLElement) => Array.from(el.querySelectorAll("mark")).map((m) => m.textContent);
const options = (name: string) =>
  within(screen.getByRole("combobox", { name })).getAllByRole("option").map((o) => [(o as HTMLOptionElement).value, o.textContent]);
async function choose(name: string, value: string) {
  await act(async () => { fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } }); });
  await flush();
}

const SCREENSHOT_HIT = hit({ passage: 2, source: "visual", file: "visual.txt", line_start: 2, line_end: 2, at: "00:31:10", speaker: null, photo: "photo_03.png", visual_kind: "screenshot", snippet: "Slide: \u0002Pricing\u0003 tiers" });
const NOTES_HIT = hit({ passage: 3, source: "notes", file: "notes.txt", line_start: 4, line_end: 4, at: "00:20:11", speaker: null, snippet: "\u0002pricing\u0003 per hour, ask about the EU region" });
const SUMMARY_HIT = hit({ passage: 9, source: "summary", file: "summary_en.txt", lang: "en", line_start: 1, line_end: 1, at: null, speaker: null, snippet: "the \u0002pricing\u0003 page" });
const TWO_GROUPS = found({
  hits: [
    { meeting: FJORDLYS, passages: [hit(), SCREENSHOT_HIT, NOTES_HIT], more: 2 },
    { meeting: WEEKLY, passages: [SUMMARY_HIT], more: 0 },
  ],
  hit_count: 6,
  meeting_count: 2,
});
const NEAR = { meeting: WEEKLY, passage: hit({ passage: 20, source: "notes", file: "notes.txt", line_start: 2, line_end: 2, at: "00:02:00", speaker: null, snippet: "\u0002Jacobsen\u0003 sent the offer" }), share: 0.5 };

describe("search", () => {
  it("asks 250 ms after the last key, once, with the words", async () => {
    await mount();
    await type("p");
    await wait(100);
    await type("pr");
    await wait(100);
    await type("pricing");
    await wait(249);
    expect(searchCalls()).toStrictEqual([]);
    await wait(1);
    expect(searchCalls()).toStrictEqual([{ q: "pricing" }]);
  });

  it("the hits are grouped by meeting, best first, each with its label in words and N more", async () => {
    f.answers.search = () => TWO_GROUPS;
    await mount();
    await type("pricing");
    await wait(250);
    expect(screen.queryByRole("list", { name: "Meeting list" })).toBeNull();
    const [a, b] = groups();
    expect(groups()).toHaveLength(2);
    expect(a.textContent).toContain(FJORDLYS.title);
    expect(a.textContent).toContain(formatDate(T0, "en"));
    expect(a.textContent).toContain("48 min");
    expect(a.textContent).toContain("Transcript, 00:14:05, lines 212–215");
    expect(a.textContent).toContain("Screenshot photo_03.png");
    expect(a.textContent).toContain("Notes, 00:20:11, line 4");
    expect(a.textContent).toContain("2 more in this meeting");
    expect(within(a).getAllByRole("button")).toHaveLength(4);
    expect(b.textContent).toContain(WEEKLY.title);
    expect(b.textContent).toContain("Summary · English");
    expect(b.textContent).not.toContain("more in this meeting");
    expect(a.textContent).not.toMatch(/transcript\.txt|visual\.txt|notes\.txt/);
  });

  it("at most 3 hits of one meeting show, and the rest count as more", async () => {
    f.answers.search = () => found({ hits: [{ meeting: FJORDLYS, passages: [hit(), SCREENSHOT_HIT, NOTES_HIT, hit({ passage: 4, line_start: 300, line_end: 300 })], more: 0 }], hit_count: 4, meeting_count: 1 });
    await mount();
    await type("pricing");
    await wait(250);
    const [a] = groups();
    expect(within(a).getAllByRole("button")).toHaveLength(4);
    expect(a.textContent).toContain("1 more in this meeting");
    expect(a.textContent).not.toContain("line 300");
  });

  it("the helper's markers become the screen's own highlight, and its text is never markup", async () => {
    f.answers.search = () => found({ hits: [{ meeting: FJORDLYS, passages: [hit({ snippet: "<b>not bold</b> the \u0002pricing\u0003 and the \u0002plan\u0003" })], more: 0 }], hit_count: 1, meeting_count: 1 });
    await mount();
    await type("pricing plan");
    await wait(250);
    expect(marks(hits())).toEqual(["pricing", "plan"]);
    expect(hits().querySelector("b")).toBeNull();
    expect(hits().textContent).toContain("<b>not bold</b>");
    expect(document.body.textContent).not.toMatch(/[\u0002\u0003]/);
  });

  it("Near matches come after the hits, under their own heading", async () => {
    f.answers.search = () => found({ hits: [TWO_GROUPS.hits[0]], near: [NEAR], hit_count: 3, meeting_count: 1 });
    await mount();
    await type("Jakobsen pricing");
    await wait(250);
    const near = screen.getByRole("region", { name: "Near matches" });
    expect(within(near).getByRole("heading", { name: "Near matches" })).toBeTruthy();
    expect(hits().compareDocumentPosition(near) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(near.textContent).toContain(WEEKLY.title);
    expect(near.textContent).toContain("Notes, 00:02:00, line 2");
    expect(marks(near)).toEqual(["Jacobsen"]);
    expect(within(near).getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText("No hits")).toBeNull();
  });

  it("No hits only when the hits and the Near matches are both empty", async () => {
    await mount();
    await type("qzxv");
    await wait(250);
    expect(screen.getByText("No hits")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Hits" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Near matches" })).toBeNull();
    f.answers.search = () => found({ near: [NEAR] });
    await type("Jakobsen");
    await wait(250);
    expect(screen.queryByText("No hits")).toBeNull();
    expect(screen.getByRole("region", { name: "Near matches" })).toBeTruthy();
  });

  it("when more meetings have hits than are shown, a line says how many", async () => {
    f.answers.search = () => TWO_GROUPS;
    await mount();
    await type("pricing");
    await wait(250);
    expect(screen.queryByText(/meetings with hits\.$/)).toBeNull();
    f.answers.search = () => found({ hits: TWO_GROUPS.hits, hit_count: 140, meeting_count: 57 });
    await type("pricing plan");
    await wait(250);
    const line = screen.getByText("Showing 2 of 57 meetings with hits.");
    expect(hits().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("an answer for an older text is never shown over a newer one", async () => {
    f.answers.search = () => TWO_GROUPS;
    await mount();
    const first = f.hold("search");
    const second = f.hold("search");
    await type("pri");
    await wait(250);
    await type("pricing");
    await wait(250);
    expect(searchCalls()).toStrictEqual([{ q: "pri" }]);
    first.resolve(found({ hits: [{ meeting: row({ id: "old", title: "An older answer" }), passages: [hit()], more: 0 }], hit_count: 1, meeting_count: 1 }));
    await flush();
    expect(searchCalls()).toStrictEqual([{ q: "pri" }, { q: "pricing" }]);
    expect(screen.queryByText("An older answer")).toBeNull();
    second.resolve(TWO_GROUPS);
    await flush();
    expect(screen.queryByText("An older answer")).toBeNull();
    expect(groups()).toHaveLength(2);
  });

  it("clearing the box goes back to the list at once, and a waiting search is never sent", async () => {
    f.answers.search = () => TWO_GROUPS;
    await mount();
    await type("pricing");
    await wait(250);
    expect(groups()).toHaveLength(2);
    await type("");
    await flush();
    expect(screen.getByRole("list", { name: "Meeting list" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Hits" })).toBeNull();
    expect(listCalls()).toHaveLength(2);
    await type("pr");
    await wait(100);
    await type("   ");
    await wait(300);
    expect(searchCalls()).toHaveLength(1);
    expect(screen.getByRole("list", { name: "Meeting list" })).toBeTruthy();
  });

  it("the filters and the sort go with the words; the list keeps its own sort", async () => {
    await mount();
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Has photos" })); });
    await flush();
    await type("pricing");
    await wait(250);
    expect(searchCalls()).toStrictEqual([{ q: "pricing", filters: { has_photos: true } }]);
    expect(options("Sort by")).toEqual([["relevance", "Best match"], ["date", "Date"]]);
    expect(screen.queryByRole("combobox", { name: "Order" })).toBeNull();
    await choose("Sort by", "date");
    await choose("Kind", "upload");
    expect(searchCalls().slice(1)).toStrictEqual([
      { q: "pricing", sort: "date", filters: { has_photos: true } },
      { q: "pricing", sort: "date", filters: { has_photos: true, kind: "upload" } },
    ]);
    await type("");
    await flush();
    expect(listCalls().at(-1)).toStrictEqual({ limit: 500, filters: { has_photos: true, kind: "upload" } });
    expect(options("Sort by")).toEqual([["date", "Date"], ["length", "Length"], ["images", "Images"]]);
    expect((screen.getByRole("combobox", { name: "Sort by" }) as HTMLSelectElement).value).toBe("date");
  });

  it("a search the index cannot answer says so in words, and no log line holds the words", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    await mount();
    f.fail("search", ERR.unavailable);
    await type("pricing");
    await wait(250);
    expect(screen.getByText("Search is not available right now. Restart Arvid to try again.")).toBeTruthy();
    f.fail("search", ERR.timeout);
    await type("pricing Fjordlys");
    await wait(250);
    expect(screen.getByText("Arvid could not read the search index just now. Try again in a moment.")).toBeTruthy();
    expect(box()).toBeTruthy();
    const logged = spies.flatMap((s) => s.mock.calls.flat()).map(String).join("\n");
    expect(logged).not.toMatch(/pricing|Fjordlys/);
  });

  it("a group head and a Near match name a meeting called capture by its topic, with the same cut", async () => {
    const CAP = row({ id: "cap", title: "capture", topic: "Price for next year" });
    const BARE = row({ id: "bare", title: "capture", topic: null });
    f.answers.search = () => found({
      hits: [{ meeting: CAP, passages: [hit()], more: 0 }, { meeting: BARE, passages: [hit({ passage: 2 })], more: 0 }],
      near: [{ meeting: CAP, passage: hit({ passage: 3, snippet: "\u0002Jacobsen\u0003" }), share: 0.5 }],
      hit_count: 2, meeting_count: 2,
    });
    await mount();
    await type("pricing");
    await wait(250);
    const heads = groups().map((g) => g.querySelector("button > span")!);
    expect(heads.map((h) => h.textContent)).toEqual(["Price for next year", "capture"]);
    const nearName = within(screen.getByRole("region", { name: "Near matches" })).getAllByRole("button")[0].querySelector("span")!;
    expect(nearName.textContent).toBe("Price for next year");
    for (const n of [...heads, nearName]) {
      expect(n.classList.contains("line-clamp-3")).toBe(true);
      expect(n.className).toContain("[overflow-wrap:anywhere]");
      expect(n.className).not.toMatch(/(^|\s)(block|flex|inline[-\w]*)(\s|$)/);
    }
  });
});
