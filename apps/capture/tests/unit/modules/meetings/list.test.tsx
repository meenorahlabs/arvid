// @vitest-environment jsdom
// The Meetings screen's list (Ruling 19) over the fake client: each row in words (the title, the date in the app's
// language, the length or a dash, the people, the image counts, an upload's or a link's kind, no state word for a
// meeting Arvid is not recording (live.test.tsx has "In progress"); never a machine name); the sorts and filters as the exact params of aidxa's
// list_meetings (Global Constraint 5), with no Person field (the index keeps its person filter); one content request at a time
// (Global Constraint 6); and a line when the 500 shown are not all.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { formatDate } from "@/modules/meetings/lib/format";
import { renderInShell } from "../../../helpers/renderInShell";
import { FJORDLYS, T0, WEEKLY, fakeIndex, row } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let f: ReturnType<typeof fakeIndex>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function mount() {
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
  await flush();
}
const list = () => screen.getByRole("list", { name: "Meeting list" });
const rowTexts = () => within(list()).getAllByRole("listitem").map((li) => li.textContent ?? "");
const listCalls = () => f.client.list.mock.calls.map((c: unknown[]) => c[0]);
const options = (name: string) =>
  within(screen.getByRole("combobox", { name })).getAllByRole("option").map((o) => [(o as HTMLOptionElement).value, o.textContent]);
async function choose(name: string, value: string) {
  await act(async () => { fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } }); });
  await flush();
}
async function tick(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name })); });
  await flush();
}

describe("the list", () => {
  it("asks once at the start, newest first, up to 500, and says nothing of a cut when all are shown", async () => {
    await mount();
    expect(listCalls()).toStrictEqual([{ limit: 500 }]);
    expect(screen.getByRole("heading", { level: 1, name: "Meetings" })).toBeTruthy();
    expect(screen.queryByText(/^Showing \d+ of/)).toBeNull();
  });

  it("a row: the title, the date and the length in the app's words, the people, the image counts", async () => {
    await mount();
    const [a, b] = rowTexts();
    expect(a).toContain("Customer call Fjordlys");
    expect(a).toContain(formatDate(T0, "en"));
    expect(a).toContain("48 min");
    expect(a).toContain("Kari Nordmann, Per Hansen");
    expect(a).toContain("1 photo");
    expect(a).not.toContain("1 photos");
    expect(a).toContain("2 screenshots");
    expect(b).toContain(WEEKLY.title);
    expect(b).toContain("31 min");
    expect(b).toContain("Ann Berg");
    expect(b).not.toMatch(/photo|screenshot/);
    expect(within(list()).getAllByRole("button")).toHaveLength(2);
  });

  it("counts say one or many", async () => {
    f.answers.list = () => ({ meetings: [row({ photos: 3, screenshots: 1 })], total: 1 });
    await mount();
    const [a] = rowTexts();
    expect(a).toContain("3 photos");
    expect(a).toContain("1 screenshot");
    expect(a).not.toContain("1 screenshots");
  });

  it("no length shows a dash; a meeting without an end that Arvid is not recording says no state word", async () => {
    f.answers.list = () => ({ meetings: [row({ id: "a", title: "Cut off", length_s: null, ended: false }), row({ id: "b", title: "Finished" })], total: 2 });
    await mount();
    const [a, b] = rowTexts();
    expect(a).toContain("—");
    expect(a).not.toContain("In progress");
    expect(b).not.toContain("In progress");
    expect(b).not.toContain("—");
  });

  it("an upload and a link say so in words; a live meeting says nothing; no machine name shows", async () => {
    f.answers.list = () => ({
      meetings: [row({ id: "u", title: "Upload one", kind: "upload" }), row({ id: "l", title: "Link one", kind: "link" }), row({ id: "v", title: "Live one", kind: "live" })],
      total: 3,
    });
    await mount();
    const [u, l, v] = rowTexts();
    expect(u).toContain("Uploaded recording");
    expect(l).toContain("From a link");
    expect(v).not.toMatch(/Uploaded recording|From a link|Live meeting/);
    expect(list().textContent).not.toMatch(/file-upload|\bupload\b|\blive\b/);
  });

  it("sorts by length or images, and either way round, in words for each sort", async () => {
    await mount();
    expect(options("Sort by")).toEqual([["date", "Date"], ["length", "Length"], ["images", "Images"]]);
    expect(options("Order")).toEqual([["desc", "Newest first"], ["asc", "Oldest first"]]);
    await choose("Sort by", "length");
    expect(options("Order")).toEqual([["desc", "Longest first"], ["asc", "Shortest first"]]);
    await choose("Order", "asc");
    await choose("Sort by", "images");
    expect(options("Order")).toEqual([["desc", "Most images first"], ["asc", "Fewest images first"]]);
    await choose("Sort by", "date");
    expect(listCalls()).toStrictEqual([
      { limit: 500 },
      { sort: "length", limit: 500 },
      { sort: "length", order: "asc", limit: 500 },
      { sort: "images", order: "asc", limit: 500 },
      { order: "asc", limit: 500 },
    ]);
  });

  it("a date range is sent from the first day's local midnight to the midnight after the last", async () => {
    await mount();
    await act(async () => { fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } }); });
    await flush();
    await act(async () => { fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-30" } }); });
    await flush();
    expect(listCalls().slice(1)).toStrictEqual([
      { limit: 500, filters: { from: new Date(2026, 10, 1).getTime() } },
      { limit: 500, filters: { from: new Date(2026, 10, 1).getTime(), to: new Date(2026, 11, 1).getTime() } },
    ]);
  });

  it("the length bands", async () => {
    await mount();
    expect(options("Length")).toEqual([["any", "Any length"], ["short", "Under 15 min"], ["medium", "15 to 60 min"], ["long", "Over 1 hour"]]);
    for (const v of ["short", "medium", "long", "any"]) await choose("Length", v);
    expect(listCalls().slice(1)).toStrictEqual([
      { limit: 500, filters: { max_length: 899 } },
      { limit: 500, filters: { min_length: 900, max_length: 3599 } },
      { limit: 500, filters: { min_length: 3600 } },
      { limit: 500 },
    ]);
  });

  it("the two boxes send true when ticked and nothing when not (false would mean none)", async () => {
    await mount();
    await tick("Has photos");
    await tick("Has screenshots");
    await tick("Has photos");
    await tick("Has screenshots");
    expect(listCalls().slice(1)).toStrictEqual([
      { limit: 500, filters: { has_photos: true } },
      { limit: 500, filters: { has_photos: true, has_screenshots: true } },
      { limit: 500, filters: { has_screenshots: true } },
      { limit: 500 },
    ]);
  });

  it("the kind, in words", async () => {
    await mount();
    expect(options("Kind")).toEqual([["any", "Any kind"], ["live", "Live meeting"], ["upload", "Uploaded recording"], ["link", "From a link"]]);
    for (const v of ["upload", "link", "live", "any"]) await choose("Kind", v);
    expect(listCalls().slice(1)).toStrictEqual([
      { limit: 500, filters: { kind: "upload" } },
      { limit: 500, filters: { kind: "link" } },
      { limit: 500, filters: { kind: "live" } },
      { limit: 500 },
    ]);
  });

  it("there is no Person field; the other filters are all there and still send at once, never a person", async () => {
    await mount();
    const group = screen.getByRole("group", { name: "Filters" });
    expect(within(group).queryByRole("textbox")).toBeNull();
    expect(within(group).queryByText("Person")).toBeNull();
    for (const label of ["From", "To", "Length", "Has photos", "Has screenshots", "Kind", "Sort by", "Order"]) {
      expect(within(group).getByText(label, { selector: ":not(option)" }), label).toBeTruthy();
    }
    await tick("Has photos");
    expect(listCalls().slice(1)).toStrictEqual([{ limit: 500, filters: { has_photos: true } }]);
    expect(JSON.stringify(f.client.list.mock.calls)).not.toContain("person");
  });

  it("one list request at a time: the newest wanted one waits, and the answer in flight is dropped", async () => {
    const first = f.hold("list");
    const second = f.hold("list");
    renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
    await flush();
    await choose("Sort by", "length");
    await choose("Sort by", "images");
    expect(listCalls()).toStrictEqual([{ limit: 500 }]);
    first.resolve({ meetings: [row({ id: "old", title: "An older answer" })], total: 1 });
    await flush();
    expect(listCalls()).toStrictEqual([{ limit: 500 }, { sort: "images", limit: 500 }]);
    expect(screen.queryByText("An older answer")).toBeNull();
    second.resolve({ meetings: [FJORDLYS, WEEKLY], total: 2 });
    await flush();
    expect(screen.queryByText("An older answer")).toBeNull();
    expect(rowTexts()).toHaveLength(2);
    expect(rowTexts()[0]).toContain(FJORDLYS.title);
    expect(rowTexts()[1]).toContain(WEEKLY.title);
  });

  it("more than the rows shown: a line says how many there are", async () => {
    f.answers.list = () => ({ meetings: [FJORDLYS, WEEKLY], total: 612 });
    await mount();
    expect(screen.getByText("Showing 2 of 612 meetings. Use the filters to narrow the list.")).toBeTruthy();
  });

  it("a meeting called capture shows its topic; without one it shows capture; a real name keeps its name", async () => {
    f.answers.list = () => ({
      meetings: [
        row({ id: "a", title: "capture", topic: "Price for next year" }),
        row({ id: "b", title: "capture", topic: null }),
        row({ id: "c", title: "Weekly with Acme", topic: "Price for next year" }),
      ],
      total: 3,
    });
    await mount();
    const names = within(list()).getAllByRole("listitem").map((li) => li.querySelector("button > span")!);
    expect(names.map((n) => n.textContent)).toEqual(["Price for next year", "capture", "Weekly with Acme"]);
    for (const n of names) {
      expect(n.classList.contains("line-clamp-3")).toBe(true);
      expect(n.className).toContain("[overflow-wrap:anywhere]");
      expect(n.className).not.toMatch(/(^|\s)(block|flex|inline[-\w]*)(\s|$)/);
    }
  });
});
