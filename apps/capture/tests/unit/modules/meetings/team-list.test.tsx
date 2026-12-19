// @vitest-environment jsdom
// Colleagues' meetings in the Meetings screen: while the team's meetings show (the one rule, handed in as `teamRows`),
// every list and search asks the index for `whose` (All at first, always sent, since the index's own default is the
// person's own), a Mine / Team / All filter narrows them, a colleague's row and hit carry the team mark with their name
// (the email only without a name), the foot line counts the person's own meetings as theirs, and opening the
// screen asks once for a fetch of the team's meetings. Without it the screen is exactly as before. The module reads
// the team state only through the one rule. English and Norwegian; made-up people only.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { TYPING_WAIT_MS } from "@/modules/meetings/lib/params";
import { makeT } from "@/shell/services";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { KARI_ID, KARI_ROW, OLA_ROW, OWN_ROW, fakeIndex, found, hit, meetingPage, status } from "./fakeIndex";

const MEETINGS_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../src/modules/meetings");
const NB = makeT("nb");

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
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

async function mount(o: { teamRows?: boolean; lang?: "en" | "nb"; show?: { whose: "mine" | "team" | "all" } | null } = {}) {
  const fetchTeam = vi.fn();
  const shell = o.lang === "nb" ? stubShell({ t: NB, locale: "nb" }) : stubShell();
  const ui = (teamRows: boolean) => (
    <MeetingsScreen client={f.client} openFolder={() => {}} openPluginPage={() => {}} teamRows={teamRows} fetchTeam={fetchTeam} show={o.show ?? null} />
  );
  const r = renderInShell(ui(o.teamRows ?? true), { shell });
  await flush();
  return {
    fetchTeam,
    unmount: r.unmount,
    rerender: async (teamRows: boolean) => {
      r.rerender(ui(teamRows));
      await flush();
    },
  };
}
const lists = () => f.client.list.mock.calls.map((c: unknown[]) => c[0]);
const lastList = () => lists().at(-1);
const whoseBox = (name = "Meetings") => screen.queryByRole("combobox", { name }) as HTMLSelectElement | null;
/** A row's team mark as "<its words> | <its hover>", or null without one. */
const marked = (el: Element) => {
  const m = el.querySelector<HTMLElement>('[data-slot="team-mark"]');
  return m === null ? null : `${Array.from(m.querySelectorAll('[aria-hidden="true"]')).map((e) => e.textContent).join("")} | ${m.title}`;
};
const noMark = () => document.querySelector('[data-slot="team-mark"]');
const listItems = (name = "Meeting list") => within(screen.getByRole("list", { name })).getAllByRole("listitem");
const type = async (words: string) => {
  await act(async () => {
    fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: words } });
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(TYPING_WAIT_MS); });
  await flush();
};
const choose = async (box: HTMLSelectElement, value: string) => {
  await act(async () => { fireEvent.change(box, { target: { value } }); });
  await flush();
};

describe("colleagues' meetings in the Meetings screen", () => {
  it("asks for everyone's meetings with every list and search only while the team's meetings show; otherwise exactly as before", async () => {
    await mount({ teamRows: false });
    expect(lists()).toEqual([{ limit: 500 }]);
    await type("budget");
    expect(f.client.search).toHaveBeenLastCalledWith({ q: "budget" });
    cleanup();
    f = fakeIndex();
    await mount({ teamRows: true });
    expect(lists()).toEqual([{ limit: 500, filters: { whose: "all" } }]);
    await type("budget");
    expect(f.client.search).toHaveBeenLastCalledWith({ q: "budget", filters: { whose: "all" } });
  });

  it("shows the Mine / Team / All filter only while the team's meetings show, and each choice narrows the list and the search", async () => {
    await mount({ teamRows: false });
    expect(whoseBox()).toBeNull();
    cleanup();
    await mount({ teamRows: true });
    const box = whoseBox()!;
    expect([...box.options].map((o) => [o.value, o.textContent])).toEqual([["mine", "Mine"], ["team", "Team"], ["all", "All"]]);
    expect(box.value).toBe("all");
    await choose(box, "team");
    expect(lastList()).toEqual({ limit: 500, filters: { whose: "team" } });
    await choose(whoseBox()!, "mine");
    expect(lastList()).toEqual({ limit: 500, filters: { whose: "mine" } });
    await type("budget");
    expect(f.client.search).toHaveBeenLastCalledWith({ q: "budget", filters: { whose: "mine" } });
  });

  it("a colleague's row carries the team mark with their name, the email only without a name, and the email on hover; the person's own carries none without Rust's answer; so does a colleague's hit", async () => {
    f.answers.list = () => ({ meetings: [OWN_ROW, KARI_ROW, OLA_ROW], total: 3 });
    f.answers.search = () => found({ hits: [{ meeting: KARI_ROW, passages: [hit()], more: 0 }], hit_count: 1, meeting_count: 1 });
    await mount({ teamRows: true });
    expect(listItems().map(marked)).toEqual([null, "Kari Nordmann | Shared by Kari Nordmann · kari@example.com", "ola@example.com | Shared by ola@example.com"]);
    await type("pricing");
    expect(marked(listItems("Hits")[0])).toBe("Kari Nordmann | Shared by Kari Nordmann · kari@example.com");
    expect(document.body.textContent).not.toMatch(/Recorded by/);
  });

  it("a team state that stops showing the team's meetings while a list is on its way: no colleague's row shows, the filter goes, and the person's own are asked again", async () => {
    const held = f.hold("list");
    const { rerender } = await mount({ teamRows: true });
    await rerender(false);
    await act(async () => { held.resolve({ meetings: [OWN_ROW, KARI_ROW], total: 2 }); });
    await flush();
    expect(screen.queryByText("Budget review")).toBeNull();
    expect(listItems().length, "the person's own rows show").toBeGreaterThan(0);
    expect(noMark(), "no colleague's mark").toBeNull();
    expect(whoseBox()).toBeNull();
    expect(lastList()).toEqual({ limit: 500 });
  });

  it("a colleague's page that is open when the team's meetings stop showing closes to the list; the person's own open page stays", async () => {
    const openRow = async (n: number) => {
      await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[n]); });
      await flush();
    };
    f.answers.list = () => ({ meetings: [OWN_ROW, KARI_ROW], total: 2 });
    f.answers.meeting = (id: string) => meetingPage({ meeting: id === KARI_ID ? KARI_ROW : OWN_ROW });
    const a = await mount({ teamRows: true });
    await openRow(1);
    expect(screen.getByRole("article", { name: "Budget review" })).toBeTruthy();
    f.answers.list = () => ({ meetings: [OWN_ROW], total: 1 });
    await a.rerender(false);
    expect(screen.queryByRole("article", { name: "Budget review" }), "the colleague's page is gone").toBeNull();
    expect(screen.getByRole("list", { name: "Meeting list" })).toBeTruthy();
    expect(noMark()).toBeNull();
    expect(screen.queryByText("Budget review")).toBeNull();
    a.unmount();
    f.answers.list = () => ({ meetings: [OWN_ROW, KARI_ROW], total: 2 });
    const b = await mount({ teamRows: true });
    await openRow(0);
    await b.rerender(false);
    expect(screen.getByRole("article", { name: "Customer call Fjordlys" }), "the person's own page stays open").toBeTruthy();
  });

  it("asks for a fetch of the team's meetings once when the screen opens while they show, and never otherwise", async () => {
    const a = await mount({ teamRows: false });
    expect(a.fetchTeam).not.toHaveBeenCalled();
    await a.rerender(true);
    expect(a.fetchTeam).toHaveBeenCalledTimes(1);
    await a.rerender(false);
    await a.rerender(true);
    expect(a.fetchTeam, "once per opening of the screen").toHaveBeenCalledTimes(1);
    a.unmount();
    const b = await mount({ teamRows: true });
    expect(b.fetchTeam, "opened again: asked again; Rust holds it back within a minute of the last fetch").toHaveBeenCalledTimes(1);
  });

  it("with Index my meetings off the screen shows only that, whatever the team state", async () => {
    f.off();
    await mount({ teamRows: true });
    expect(whoseBox()).toBeNull();
    expect(noMark()).toBeNull();
    expect(screen.queryByRole("list", { name: "Meeting list" })).toBeNull();
  });

  it("Home's See all team meetings opens the list on Team", async () => {
    await mount({ teamRows: true, show: { whose: "team" } });
    expect(whoseBox()!.value).toBe("team");
    expect(lastList()).toEqual({ limit: 500, filters: { whose: "team" } });
  });

  it("the foot line counts the person's own meetings as theirs while the team's meetings show", async () => {
    await mount({ teamRows: true });
    expect(screen.getByText("2 of your meetings in the search index")).toBeTruthy();
    cleanup();
    await mount({ teamRows: false });
    expect(screen.getByText("2 meetings in the search index")).toBeTruthy();
    cleanup();
    f.answers.status = () => status({ meetings: 1 });
    await mount({ teamRows: true });
    expect(screen.getByText("1 of your meetings in the search index")).toBeTruthy();
  });

  it("reads in Norwegian", async () => {
    f.answers.list = () => ({ meetings: [OWN_ROW, KARI_ROW], total: 2 });
    await mount({ teamRows: true, lang: "nb" });
    const box = whoseBox("Møter")!;
    expect([...box.options].map((o) => o.textContent)).toEqual(["Mine", "Teamets", "Alle"]);
    expect(listItems(NB("meetings.list.label")).map(marked)).toEqual([null, "Kari Nordmann | Delt av Kari Nordmann · kari@example.com"]);
    expect(screen.getByText("2 av møtene dine i søkeindeksen")).toBeTruthy();
  });

  it("the Meetings module reads the team state only through the one rule, and asks for a fetch in one place", () => {
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const files = walk(MEETINGS_SRC);
    expect(files.length).toBeGreaterThan(30);
    const said = (re: RegExp) =>
      files.filter((p) => re.test(fs.readFileSync(p, "utf8"))).map((p) => path.relative(MEETINGS_SRC, p).split(path.sep).join("/")).sort();
    expect(said(/team_status_get|team:status|team_area_get|team:area/), "no read of the team state of its own").toEqual([]);
    expect(said(/useTeamResults|useTeamFetchedAt|showsTeamResults/), "the rule is read in the module's wiring only").toEqual(["views/MeetingsView.tsx"]);
    expect(said(/["'](connected|lost|notConnected|accessEnded)["']/), "no view compares team states").toEqual([]);
    expect(said(/team_fetch/)).toEqual(["lib/sharing.ts", "lib/tauriTeam.ts"]);
    expect(fs.readFileSync(path.join(MEETINGS_SRC, "lib/tauriTeam.ts"), "utf8")).toContain('why: "meetings"');
  });
});
