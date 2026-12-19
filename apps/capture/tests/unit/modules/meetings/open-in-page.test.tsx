// @vitest-environment jsdom
// "Open in…" on a finished meeting's page under Meetings (views/MeetingPage.tsx, hooks/useOpenInPage.ts): the notes
// bar's two-part button, in the page header's right group between "Copy summary" and "More". The page asks Rust which
// assistants are installed (the commands come in as the screen's `openIn` prop, as `client` and `openFolder` do) once
// each time a meeting's page opens; nothing is asked while no page is open, and an empty, odd, failing, never-coming
// or late answer, or one for a page no longer shown, offers nothing. There is no button on the page of the meeting
// being recorded: the meeting bus's current one, or a meeting whose row has not ended (one cut off without an end is
// never offered, whatever the bus says); right after Stop the button shows. A click opens the picked assistant once
// with the after-meeting message built at that moment, in Arvid's language, from the shown name, the start and, for a
// meeting not of this year, its year; a refused open shows nothing and logs nothing. The list opens downward inside
// the button's own wrapper and moves none of the header's buttons; its last line opens the build's plugin page through
// Meetings' own opener. Dates are made with the local Date constructor and the clock is faked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { MeetingRef, MeetingService } from "@/shell/contract";
import { createMeetingBus } from "@/shell/meeting";
import { makeT } from "@/shell/services";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { fakeIndex, meetingPage, row } from "./fakeIndex";

const ID = "weekly-planning_2026-11-12_091400";
const OTHER = "budsjett_2026-11-11_100000";
// Thursday 12 November 2026, 09:14 on the computer's own clock.
const START = new Date(2026, 10, 12, 9, 14).getTime();
const TAIL = "with the Arvid plugin you can read my notes, the transcript and the summary.";
const ref = (folderName: string): MeetingRef => ({ eventId: "ev-1", folderName, startedAt: "2026-11-12T08:14:00.000Z", assistEnabled: false });

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
function deferred() {
  let resolve!: (v: unknown) => void;
  const promise = new Promise<unknown>((r) => { resolve = r; });
  return { promise, resolve };
}

let f: ReturnType<typeof fakeIndex>;
let bus: MeetingService;
let links: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let openPluginPage: ReturnType<typeof vi.fn>;

const meeting = (over: Record<string, unknown> = {}) => row({ id: ID, title: "Weekly planning", date: START, ...over });
function answer(over: Record<string, unknown> = {}) {
  const m = meeting(over);
  const other = row({ id: OTHER, title: "Budsjett", date: START - 86_400_000 });
  f.answers.list = () => ({ meetings: [m, other], total: 2 });
  f.answers.meeting = (id: string) => meetingPage({ meeting: id === OTHER ? other : m });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date(2026, 11, 18, 12, 0));
  f = fakeIndex();
  answer();
  bus = createMeetingBus();
  links = vi.fn(async () => ["claude", "cowork", "codex"]);
  open = vi.fn(async () => null);
  openPluginPage = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function mount(locale: "en" | "nb" = "en", withCommands = true) {
  renderInShell(
    <MeetingsScreen client={f.client} openFolder={() => {}} openPluginPage={openPluginPage} {...(withCommands ? { openIn: { links, open } } : {})} />,
    { shell: stubShell({ meeting: bus, locale, t: makeT(locale) }) },
  );
  await flush();
}
const click = async (el: HTMLElement) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};
async function openPage(index = 0, locale: "en" | "nb" = "en") {
  await click(within(screen.getByRole("list", { name: makeT(locale)("meetings.list.label") })).getAllByRole("button")[index]);
}
const header = () => screen.getByRole("article").querySelector("header")!;
const button = (name: string | RegExp = "Open in…") => within(header()).queryByRole("button", { name });
const menu = () => screen.queryByRole("menu");
const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe("Open in… on a finished meeting's page", () => {
  it("shows in the header's right group between Copy summary and More; one ask per page open, none while no page is open", async () => {
    await mount();
    expect(links).not.toHaveBeenCalled();
    await openPage();
    expect(links.mock.calls).toEqual([[]]);
    const openIn = button()!;
    const copy = within(header()).getByRole("button", { name: "Copy summary" });
    const more = within(header()).getByRole("button", { name: "More" });
    const group = copy.parentElement!;
    expect([group.contains(openIn), group.contains(more)]).toEqual([true, true]);
    expect([follows(copy, openIn), follows(openIn, more)]).toEqual([true, true]);
    await act(async () => { bus.setCurrent(ref("annet-mote_2026-12-18_100000")); });
    await flush();
    expect(links).toHaveBeenCalledTimes(1);
    await click(within(header()).getByRole("button", { name: "Back" }));
    expect(links).toHaveBeenCalledTimes(1);
    await openPage();
    expect(links).toHaveBeenCalledTimes(2);
  });

  it("an empty list (the switch off) or a failing, odd, thrown or never-coming answer offers nothing, and without the commands nothing is asked", async () => {
    const answers: Array<() => unknown> = [async () => [], async () => { throw "off"; }, async () => "claude", () => { throw new Error("x"); }, () => new Promise(() => {})];
    for (const [i, give] of answers.entries()) {
      links.mockImplementation(give);
      await mount();
      await openPage();
      expect(within(header()).queryByRole("button", { name: /^Open in/ }), `answer ${i}`).toBeNull();
      cleanup();
    }
    links.mockClear();
    await mount("en", false);
    await openPage();
    expect([links.mock.calls.length, within(header()).queryByRole("button", { name: /^Open in/ })]).toEqual([0, null]);
  });

  it("no button on the page of the meeting being recorded: the bus's current one, or a row not ended whatever the bus says; right after Stop it shows", async () => {
    await act(async () => { bus.setCurrent(ref(ID)); });
    await mount();
    await openPage();
    expect(button()).toBeNull();
    await act(async () => { bus.setCurrent(null); });
    await flush();
    expect(button()).not.toBeNull();
    expect(links).toHaveBeenCalledTimes(1);
    cleanup();
    answer({ ended: false });
    await mount();
    await openPage();
    expect(button(), "cut off or interrupted, and no meeting on the bus").toBeNull();
    await act(async () => { bus.setCurrent(ref(OTHER)); });
    await flush();
    expect(button()).toBeNull();
  });

  it("a click opens the picked assistant once with the message built at that moment; from then on Open in Claude opens it with one click", async () => {
    await mount();
    await openPage();
    await click(button()!);
    await click(within(menu()!).getByRole("menuitemradio", { name: "Claude" }));
    expect(open.mock.calls).toEqual([["claude", `About my meeting "Weekly planning" (Thursday 12 November, 09:14): ${TAIL}`]]);
    expect([localStorage.getItem("arvid-capture.openIn"), menu()]).toEqual(["claude", null]);
    vi.setSystemTime(new Date(2027, 0, 2, 9, 0));
    await click(button("Open in Claude")!);
    expect(open.mock.calls[1]).toEqual(["claude", `About my meeting "Weekly planning" (Thursday 12 November 2026, 09:14): ${TAIL}`]);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("a meeting whose title is capture is named by its topic; capture with no topic is named by its day and start", async () => {
    localStorage.setItem("arvid-capture.openIn", "claude");
    answer({ title: "capture", topic: "Budsjett 2027" });
    await mount();
    await openPage();
    await click(button("Open in Claude")!);
    cleanup();
    answer({ title: "capture", topic: null });
    await mount();
    await openPage();
    await click(button("Open in Claude")!);
    expect(open.mock.calls).toEqual([
      ["claude", `About my meeting "Budsjett 2027" (Thursday 12 November, 09:14): ${TAIL}`],
      ["claude", `About my meeting from Thursday 12 November, 09:14: ${TAIL}`],
    ]);
  });

  it("a late answer for a page no longer shown is dropped", async () => {
    const first = deferred();
    const second = deferred();
    links.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    await mount();
    await openPage(0);
    await click(within(header()).getByRole("button", { name: "Back" }));
    await openPage(1);
    expect(screen.getByRole("article").getAttribute("aria-label")).toBe("Budsjett");
    await act(async () => { first.resolve(["claude"]); });
    await flush();
    expect(within(header()).queryByRole("button", { name: /^Open in/ })).toBeNull();
    await act(async () => { second.resolve(["cowork"]); });
    await flush();
    await click(button()!);
    expect(within(menu()!).getAllByRole("menuitemradio").map((l) => l.textContent)).toEqual(["Cowork"]);
  });

  it("the list opens downward inside the button's own wrapper in the header and moves none of the header's buttons", async () => {
    await mount();
    await openPage();
    const before = Array.from(header().querySelectorAll("button"));
    await click(button()!);
    const list = menu()!;
    expect(header().contains(list)).toBe(true);
    expect(list.parentElement!.contains(button()!)).toBe(true);
    expect(list.parentElement!.classList.contains("relative")).toBe(true);
    expect(list.className.split(/\s+/)).toEqual(expect.arrayContaining(["absolute", "right-0", "top-full", "z-20"]));
    expect(Array.from(header().querySelectorAll("button")).filter((b) => !list.contains(b))).toEqual(before);
    expect(within(list).getAllByRole("menuitemradio").map((l) => l.textContent)).toEqual(["Claude", "Cowork", "Codex"]);
  });

  it("the list's last line opens the build's plugin page through Meetings' own opener, and opens no assistant", async () => {
    await mount();
    await openPage();
    await click(button()!);
    expect(menu()!.lastElementChild!.textContent).toBe("Needs the Arvid plugin · How to add it");
    await click(within(menu()!).getByRole("menuitem", { name: "How to add it" }));
    expect([openPluginPage.mock.calls.length, open.mock.calls.length, menu()]).toEqual([1, 0, null]);
  });

  it("in Norwegian the button and the message are Norwegian", async () => {
    await mount("nb");
    await openPage(0, "nb");
    await click(button("Åpne i…")!);
    await click(within(menu()!).getByRole("menuitemradio", { name: "Claude" }));
    expect(open.mock.calls).toEqual([
      ["claude", "Om møtet mitt «Weekly planning» (torsdag 12. november, 09:14): med Arvid-tillegget kan du lese notatene mine, transkripsjonen og oppsummeringen."],
    ]);
    expect(button("Åpne i Claude")).not.toBeNull();
  });

  it("a refused open shows nothing and logs nothing, and the button stays", async () => {
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    const error = vi.spyOn(console, "error");
    open.mockImplementationOnce(async () => { throw "too_long"; }).mockImplementationOnce(() => { throw new Error("x"); });
    await mount();
    await openPage();
    await click(button()!);
    await click(within(menu()!).getByRole("menuitemradio", { name: "Claude" }));
    await click(button("Open in Claude")!);
    expect(open).toHaveBeenCalledTimes(2);
    expect([...log.mock.calls, ...warn.mock.calls, ...error.mock.calls]).toEqual([]);
    expect([screen.queryByRole("alert"), button("Open in Claude") !== null]).toEqual([null, true]);
  });
});
