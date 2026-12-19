// @vitest-environment jsdom
// The team mark (views/TeamMark.tsx): one small pale slate pill with the two-person icon, first on a meeting's date
// line. A colleague's names them, the email only when Arvid has no name, and says "Shared by <name> · <email>" on
// hover and to a screen reader; the person's own Team meeting reads "Shared" once all of it has reached the team, and
// "Shared with the team" on hover and to a screen reader. The pill's own words are hidden from screen readers, so a
// row's name reads the sentence once; the pill is never focusable on its own, since it sits inside the row's button.
// English and Norwegian; made-up people only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { TeamMark, type TeamMarkWho } from "@/modules/meetings/views/TeamMark";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { HomeCard } from "@/modules/meetings/views/HomeCard";
import { TYPING_WAIT_MS } from "@/modules/meetings/lib/params";
import { formatDate } from "@/modules/meetings/lib/format";
import { makeT } from "@/shell/services";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { FJORDLYS_ID, KARI_ID, KARI_ROW, OLA_ROW, OWN_ROW, WEEKLY, WEEKLY_ID, fakeIndex, found, hit } from "./fakeIndex";

const EN = makeT("en");
const NB = makeT("nb");
const KARI: TeamMarkWho = { kind: "colleague", name: "Kari Nordmann", email: "kari@example.com" };
const OLA: TeamMarkWho = { kind: "colleague", name: null, email: "ola@example.com" };
const MINE: TeamMarkWho = { kind: "shared" };

afterEach(() => cleanup());

const draw = (el: ReactElement): HTMLElement => {
  render(<p>{el}</p>);
  const marks = document.querySelectorAll<HTMLElement>('[data-slot="team-mark"]');
  expect(marks).toHaveLength(1);
  return marks[0];
};
/** The pill's own words as drawn: what is hidden from screen readers. */
const shown = (mark: Element) => Array.from(mark.querySelectorAll('[aria-hidden="true"]')).map((e) => e.textContent).join("");
/** What a screen reader says for the pill: its one sentence kept off the screen. */
const said = (mark: Element) => Array.from(mark.querySelectorAll(".sr-only")).map((e) => e.textContent);

describe("the team mark", () => {
  it("a colleague's names them, and says Shared by with the name and the email on hover and to a screen reader", () => {
    const mark = draw(<TeamMark who={KARI} t={EN} />);
    expect(shown(mark)).toBe("Kari Nordmann");
    expect(mark.title).toBe("Shared by Kari Nordmann · kari@example.com");
    expect(said(mark)).toEqual(["Shared by Kari Nordmann · kari@example.com"]);
    expect(mark.textContent).not.toMatch(/<|>|Recorded by/);
  });

  it("shows the email only when Arvid has no name for the colleague", () => {
    const mark = draw(<TeamMark who={OLA} t={EN} />);
    expect(shown(mark)).toBe("ola@example.com");
    expect(mark.title).toBe("Shared by ola@example.com");
    expect(said(mark)).toEqual(["Shared by ola@example.com"]);
  });

  it("the person's own reads Shared, and Shared with the team on hover and to a screen reader", () => {
    const mark = draw(<TeamMark who={MINE} t={EN} />);
    expect(shown(mark)).toBe("Shared");
    expect(mark.title).toBe("Shared with the team");
    expect(said(mark)).toEqual(["Shared with the team"]);
  });

  it("carries the two-person icon before its words, hidden from screen readers, and nothing in it takes the focus", () => {
    for (const who of [KARI, OLA, MINE]) {
      cleanup();
      const mark = draw(<TeamMark who={who} t={EN} />);
      const icon = mark.firstElementChild;
      expect(icon?.tagName.toLowerCase(), who.kind).toBe("svg");
      expect(icon?.classList.contains("lucide-users-round"), "lucide's UsersRound, not Users (In the room)").toBe(true);
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      expect(mark.tagName).toBe("SPAN");
      expect(mark.hasAttribute("tabindex")).toBe(false);
      expect(mark.querySelector("a, button, input, select, textarea, [tabindex]")).toBeNull();
    }
  });

  it("is one pale slate pill in the date line's size, on one line, with no other colour", () => {
    for (const who of [KARI, MINE]) {
      cleanup();
      const cls = draw(<TeamMark who={who} t={EN} />).className.split(/\s+/);
      for (const c of ["rounded-full", "border", "text-xs", "font-medium", "whitespace-nowrap", "text-[#314753]", "bg-[#314753]/10", "border-[#314753]/20"]) {
        expect(cls, `${who.kind}: ${c}`).toContain(c);
      }
      expect(cls.join(" "), who.kind).not.toMatch(/amber|warning|green|red-|dark:/);
    }
  });

  it("inside a row's button, the button's name says whose meeting it is, once", () => {
    render(<button type="button"><span>Budget review</span> <TeamMark who={KARI} t={EN} /> <span>18 Dec 2026</span></button>);
    expect(screen.getByRole("button", { name: /Budget review.*Shared by Kari Nordmann · kari@example\.com/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Kari Nordmann.*Kari Nordmann/ }), "the pill's own words are not read as well").toBeNull();
    cleanup();
    render(<button type="button"><span>Weekly with Acme</span> <TeamMark who={MINE} t={EN} /></button>);
    expect(screen.getByRole("button", { name: /Weekly with Acme.*Shared with the team/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Shared.*Shared/ })).toBeNull();
  });

  it("reads in Norwegian", () => {
    const kari = draw(<TeamMark who={KARI} t={NB} />);
    expect(shown(kari)).toBe("Kari Nordmann");
    expect(kari.title).toBe("Delt av Kari Nordmann · kari@example.com");
    cleanup();
    const mine = draw(<TeamMark who={MINE} t={NB} />);
    expect(shown(mine)).toBe("Delt");
    expect(mine.title).toBe("Delt med teamet");
    expect(said(mine)).toEqual(["Delt med teamet"]);
  });
});

// The rows' pills: the Meetings list, a search's hits and Home's Recent meetings. A colleague's pill comes from the row;
// "Shared" comes from Rust's one answer for the person's own meetings the rows show (`team_meetings_shared_get`, handed
// in as `askShared`), asked once per list or search answer and again when a storage pass ends, when a meeting's page
// closes and, on Home, when the team connection changes (`again`); the last answer stays drawn until the new one lands,
// an answer for an older ask is dropped, and a failed or odd answer draws no "Shared". The rows always ask and never
// read the team state: Rust answers nothing outside the team states.
const WEEKLY_OWN = { ...WEEKLY, mine: true, recorded_by: null, recorded_by_name: null };
const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
type Held = { ids: string[]; resolve: (v: unknown) => void; reject: (e: unknown) => void };
/** Rust's side of the rows' answer: every ask is held until the test answers it. */
function rust() {
  const asks: Held[] = [];
  const askShared = vi.fn((ids: string[]) => new Promise<unknown>((resolve, reject) => { asks.push({ ids, resolve, reject }); }));
  return { asks, askShared };
}
const markOf = (el: Element) => el.querySelector<HTMLElement>('[data-slot="team-mark"]');
const allMarks = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="team-mark"]')).map(shown);
const rows = (name = "Meeting list") => within(screen.getByRole("list", { name })).getAllByRole("listitem");
const groups = () => Array.from(screen.getByRole("list", { name: "Hits" }).children) as HTMLElement[];
const settle = async (h: Held, v: unknown) => {
  await act(async () => { h.resolve(v); });
  await flush();
};

describe("the rows' pills", () => {
  let f: ReturnType<typeof fakeIndex>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    f = fakeIndex();
    f.answers.list = () => ({ meetings: [OWN_ROW, WEEKLY_OWN, KARI_ROW, OLA_ROW], total: 4 });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function screenWith(o: { askShared?: (ids: string[]) => Promise<unknown>; teamRows?: boolean } = {}) {
    const shell = stubShell();
    const r = renderInShell(
      <MeetingsScreen client={f.client} openFolder={() => {}} openPluginPage={() => {}} teamRows={o.teamRows ?? true} fetchTeam={() => {}} askShared={o.askShared} />,
      { shell },
    );
    await flush();
    return { shell, unmount: r.unmount };
  }

  it("a colleague's row carries their name, the person's own shared meeting Shared, first on the date line, and no other row a pill", async () => {
    const r = rust();
    await screenWith({ askShared: r.askShared });
    expect(r.askShared.mock.calls, "one ask, the person's own ids in order, never a colleague's").toEqual([[[FJORDLYS_ID, WEEKLY_ID]]]);
    await settle(r.asks[0], [FJORDLYS_ID]);
    const [own, weekly, kari, ola] = rows();
    expect(shown(markOf(own)!)).toBe("Shared");
    expect(markOf(own)!.title).toBe("Shared with the team");
    expect(markOf(weekly), "an own meeting Rust does not name has no pill").toBeNull();
    expect(shown(markOf(kari)!)).toBe("Kari Nordmann");
    expect(markOf(kari)!.title).toBe("Shared by Kari Nordmann · kari@example.com");
    expect(shown(markOf(ola)!)).toBe("ola@example.com");
    for (const [li, row] of [[own, OWN_ROW], [kari, KARI_ROW]] as const) {
      const m = markOf(li)!;
      expect(m.parentElement!.firstElementChild, "first on the date line").toBe(m);
      expect(m.parentElement!.textContent).toContain(formatDate(row.date, "en"));
    }
    expect(screen.getByRole("button", { name: /Budget review.*Shared by Kari Nordmann · kari@example\.com/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Customer call Fjordlys.*Shared with the team/ })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Recorded by|<kari@example\.com>/);
  });

  it("asks once per answer and again when a storage pass ends; an answer for an older ask is dropped", async () => {
    const r = rust();
    const { shell, unmount } = await screenWith({ askShared: r.askShared });
    expect(r.askShared).toHaveBeenCalledTimes(1);
    await act(async () => { shell.meeting.passEnded(); });
    await flush();
    expect(r.askShared).toHaveBeenCalledTimes(2);
    expect(r.asks[1].ids).toEqual([FJORDLYS_ID, WEEKLY_ID]);
    await settle(r.asks[1], [FJORDLYS_ID]);
    expect(markOf(rows()[0])?.title).toBe("Shared with the team");
    await settle(r.asks[0], []);
    expect(markOf(rows()[0])?.title, "the older answer is dropped").toBe("Shared with the team");
    await act(async () => { shell.meeting.passEnded(); });
    await flush();
    await settle(r.asks[2], []);
    expect(markOf(rows()[0]), "Shared goes when Rust no longer names it").toBeNull();
    expect(r.askShared, "one per answer and one per pass end, nothing of its own").toHaveBeenCalledTimes(3);
    unmount();
    await act(async () => { shell.meeting.passEnded(); });
    expect(r.askShared, "a closed screen asks nothing").toHaveBeenCalledTimes(3);
  });

  it("a search's hit groups carry the same pills first on their date line, asked for the own meetings among the hits", async () => {
    f.answers.search = () => found({ hits: [{ meeting: OWN_ROW, passages: [hit()], more: 0 }, { meeting: KARI_ROW, passages: [hit()], more: 0 }], hit_count: 2, meeting_count: 2 });
    const r = rust();
    await screenWith({ askShared: r.askShared });
    await settle(r.asks[0], []);
    await act(async () => {
      fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "pricing" } });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(TYPING_WAIT_MS); });
    await flush();
    expect(r.asks.at(-1)?.ids, "the search answer is a new answer: one ask").toEqual([FJORDLYS_ID]);
    await settle(r.asks.at(-1)!, [FJORDLYS_ID]);
    const [own, kari] = groups();
    expect(markOf(own)?.title).toBe("Shared with the team");
    expect(markOf(kari)?.title).toBe("Shared by Kari Nordmann · kari@example.com");
    expect(markOf(kari)!.parentElement!.firstElementChild).toBe(markOf(kari));
    expect(markOf(kari)!.parentElement!.textContent).toContain(formatDate(KARI_ROW.date, "en"));
    expect(document.body.textContent).not.toMatch(/Recorded by/);
  });

  it("a failed or odd answer draws no Shared pill, and only the ids that were asked count", async () => {
    for (const bad of [new Error("failed"), undefined, "odd", { ids: [FJORDLYS_ID] }, [42], [KARI_ID, "other_2026-12-01_090000"]]) {
      const r = rust();
      await screenWith({ askShared: r.askShared });
      await act(async () => { if (bad instanceof Error) r.asks[0].reject(bad); else r.asks[0].resolve(bad); });
      await flush();
      expect(allMarks(), JSON.stringify(bad) ?? "undefined").toEqual(["Kari Nordmann", "ola@example.com"]);
      cleanup();
    }
    const r = rust();
    await screenWith({ askShared: r.askShared });
    await settle(r.asks[0], [42, FJORDLYS_ID, "other_2026-12-01_090000"]);
    expect(allMarks()).toEqual(["Shared", "Kari Nordmann", "ola@example.com"]);
  });

  it("outside the team states the rows still ask, and Rust's answer alone decides: an empty one draws nothing", async () => {
    f.answers.list = () => ({ meetings: [OWN_ROW, WEEKLY_OWN], total: 2 });
    const r = rust();
    await screenWith({ askShared: r.askShared, teamRows: false });
    expect(r.askShared.mock.calls).toEqual([[[FJORDLYS_ID, WEEKLY_ID]]]);
    await settle(r.asks[0], []);
    expect(rows()).toHaveLength(2);
    expect(allMarks()).toEqual([]);
    cleanup();
    const s = rust();
    await screenWith({ askShared: s.askShared, teamRows: false });
    await settle(s.asks[0], [FJORDLYS_ID]);
    expect(markOf(rows()[0])?.title, "the rows never read the team state themselves").toBe("Shared with the team");
  });

  it("Home's Recent meetings carry the Shared pill from the same answer, asked again when a pass ends", async () => {
    f.answers.list = () => ({ meetings: [OWN_ROW, WEEKLY_OWN], total: 2 });
    const r = rust();
    const shell = stubShell();
    renderInShell(<HomeCard client={f.client} askShared={r.askShared} />, { shell });
    await flush();
    expect(r.askShared.mock.calls).toEqual([[[FJORDLYS_ID, WEEKLY_ID]]]);
    await settle(r.asks[0], [FJORDLYS_ID]);
    const recent = () => within(screen.getByRole("region", { name: "Recent meetings" })).getAllByRole("listitem");
    expect(markOf(recent()[0])?.title).toBe("Shared with the team");
    expect(markOf(recent()[1])).toBeNull();
    await act(async () => { shell.meeting.passEnded(); });
    await flush();
    expect(r.askShared).toHaveBeenCalledTimes(2);
    await settle(r.asks[1], [FJORDLYS_ID, WEEKLY_ID]);
    expect(recent().map((li) => markOf(li)?.title)).toEqual(["Shared with the team", "Shared with the team"]);
  });

  // "Make private" on a page calls `team_take_back` with no pass after it, and the screen keeps its list for Back, so
  // no new answer comes: closing the page is the ask.
  it("asks again for the same ids when a meeting's page closes, so one made Private there loses Shared once Rust answers; the last answer stays drawn until then", async () => {
    const r = rust();
    await screenWith({ askShared: r.askShared });
    await settle(r.asks[0], [FJORDLYS_ID]);
    expect(markOf(rows()[0])?.title).toBe("Shared with the team");
    await act(async () => { fireEvent.click(within(rows()[0]).getAllByRole("button")[0]); });
    await flush();
    expect(screen.queryByRole("list", { name: "Meeting list" }), "the page is open").toBeNull();
    expect(r.askShared, "opening a page asks nothing").toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Back" })); });
    await flush();
    expect(r.askShared, "Back asks once more").toHaveBeenCalledTimes(2);
    expect(r.asks[1].ids).toEqual([FJORDLYS_ID, WEEKLY_ID]);
    expect(markOf(rows()[0])?.title, "the last answer stays drawn until the new one lands").toBe("Shared with the team");
    await settle(r.asks[1], []);
    expect(markOf(rows()[0]), "Rust no longer names it: no pill").toBeNull();
  });

  // Disconnected, no storage pass runs and Home does not list again: a new `again` (the team connection, handed in by
  // `MeetingsHomeCard`) is the ask.
  it("Home's Recent meetings ask again when the team connection changes, and Shared goes with Rust's empty answer", async () => {
    f.answers.list = () => ({ meetings: [OWN_ROW, WEEKLY_OWN], total: 2 });
    const r = rust();
    const card = (again: unknown) => <HomeCard client={f.client} askShared={r.askShared} again={again} />;
    const view = renderInShell(card(true), { shell: stubShell() });
    await flush();
    await settle(r.asks[0], [FJORDLYS_ID]);
    const recent = () => within(screen.getByRole("region", { name: "Recent meetings" })).getAllByRole("listitem");
    expect(markOf(recent()[0])?.title).toBe("Shared with the team");
    view.rerender(card(true));
    await flush();
    expect(r.askShared, "the same value asks nothing").toHaveBeenCalledTimes(1);
    view.rerender(card(false));
    await flush();
    expect(r.askShared, "a new value asks once more").toHaveBeenCalledTimes(2);
    expect(r.asks[1].ids).toEqual([FJORDLYS_ID, WEEKLY_ID]);
    expect(markOf(recent()[0])?.title, "the last answer stays drawn until the new one lands").toBe("Shared with the team");
    await settle(r.asks[1], []);
    expect(markOf(recent()[0]), "Rust answers nothing once disconnected: no pill").toBeNull();
  });
});
