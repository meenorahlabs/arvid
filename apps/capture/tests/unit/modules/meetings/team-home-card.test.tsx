// @vitest-environment jsdom
// Home's Team meetings card (views/TeamHomeCard.tsx), apart from "Recent meetings": only while the team's meetings show,
// the three newest colleague meetings from the index (`whose: team`, at most three), each with the colleague's name (the
// email when there is none; both in the line's hover) and when, under the two-person icon and the title; "Updated" from
// the last fetch (the time today, the day and time before, nothing
// before the first); "See all team meetings →" opening the Meetings screen on Team; a row opening its meeting; one
// quiet line when no colleague meeting is there yet; no "new" mark and no count. It asks again when the team's meetings
// were fetched again, when a scan ends and when the switch changes, and goes at once when the state changes. English
// and Norwegian; made-up people only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { TEAM_HOME_LATEST, TeamHomeCard } from "@/modules/meetings/views/TeamHomeCard";
import { formatDate } from "@/modules/meetings/lib/format";
import { makeT } from "@/shell/services";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { KARI_ID, KARI_ROW, NINA_ROW, OLA_ROW, fakeIndex } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
};
const NOW = new Date(2026, 11, 18, 16, 0).getTime();
const FETCHED = new Date(2026, 11, 18, 15, 42).getTime();

let f: ReturnType<typeof fakeIndex>;
beforeEach(() => {
  f = fakeIndex();
  f.answers.list = () => ({ meetings: [KARI_ROW, OLA_ROW, NINA_ROW], total: 3 });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mount(o: { shows?: boolean; fetchedAt?: number | null; lang?: "en" | "nb" } = {}) {
  const navigate = vi.fn();
  const shell = o.lang === "nb" ? stubShell({ navigate, t: makeT("nb"), locale: "nb" }) : stubShell({ navigate });
  const ui = (shows: boolean, fetchedAt: number | null) => <TeamHomeCard client={f.client} shows={shows} fetchedAt={fetchedAt} now={() => NOW} />;
  const r = renderInShell(ui(o.shows ?? true, o.fetchedAt === undefined ? FETCHED : o.fetchedAt), { shell });
  await flush();
  return {
    navigate,
    rerender: async (shows: boolean, fetchedAt: number | null) => {
      r.rerender(ui(shows, fetchedAt));
      await flush();
    },
  };
}
const card = (name = "Team meetings") => screen.queryByRole("region", { name });
const rows = (name = "Team meetings") => within(card(name)!).queryAllByRole("listitem");
const line = (m: { date: number }, who: string, locale: "en" | "nb" = "en") => `${who} · ${formatDate(m.date, locale)}`;

describe("Home's Team meetings card", () => {
  it("lists the three newest colleague meetings, each with the colleague's name and when, asking the index for three of the team's", async () => {
    await mount();
    expect(f.client.list.mock.calls).toEqual([[{ limit: 3, filters: { whose: "team" } }]]);
    expect(TEAM_HOME_LATEST).toBe(3);
    expect(rows().map((li) => li.textContent)).toEqual([
      "Budget review" + line(KARI_ROW, "Kari Nordmann"),
      "Standup" + line(OLA_ROW, "ola@example.com"),
      "Roadmap" + line(NINA_ROW, "Nina"),
    ]);
    expect(rows().map((li) => li.querySelector<HTMLElement>("[title]")?.title)).toEqual([
      "Shared by Kari Nordmann · kari@example.com", "Shared by ola@example.com", "Shared by Nina · nina@example.com",
    ]);
    expect(card()!.querySelector('[data-slot="team-mark"]'), "no pill on the card's rows").toBeNull();
    expect(card()!.textContent).not.toMatch(/Recorded by|<[a-z]+@example\.com>/);
  });

  it("has the two-person icon before its title, hidden from screen readers, and the region keeps its name", async () => {
    await mount();
    const icons = card("Team meetings")!.querySelectorAll("svg");
    expect(icons).toHaveLength(1);
    expect(icons[0].classList.contains("lucide-users-round")).toBe(true);
    expect(icons[0].getAttribute("aria-hidden")).toBe("true");
    const title = within(card()!).getByText("Team meetings");
    expect(title.firstElementChild, "the icon first, before the title's words").toBe(icons[0]);
  });

  it("fewer when there are fewer, never more than three, and no new mark or count anywhere", async () => {
    const extra = { ...NINA_ROW, id: "nina@example.com/extra_2026-12-15_100000", title: "Extra" };
    f.answers.list = () => ({ meetings: [KARI_ROW, OLA_ROW, NINA_ROW, extra], total: 4 });
    await mount();
    expect(rows()).toHaveLength(3);
    expect(card()!.textContent).not.toContain("Extra");
    cleanup();
    f.answers.list = () => ({ meetings: [KARI_ROW], total: 1 });
    await mount();
    expect(rows()).toHaveLength(1);
    expect(card()!.textContent).not.toMatch(/\bnew\b|\bunread\b/i);
    expect(card()!.textContent).not.toMatch(/\b1 of\b|\(1\)/);
  });

  it("with no colleague meeting yet: one quiet line and the update time, no rows and no link", async () => {
    f.answers.list = () => ({ meetings: [], total: 0 });
    await mount();
    expect(within(card()!).getByText("No team meetings yet. Meetings your colleagues share show up here.")).toBeTruthy();
    expect(rows()).toHaveLength(0);
    expect(within(card()!).queryByRole("button")).toBeNull();
    expect(within(card()!).getByText("Updated 15:42")).toBeTruthy();
  });

  it("Updated says when the team's meetings were last fetched: the time today, the day and time before, nothing before the first fetch", async () => {
    await mount();
    expect(within(card()!).getByText("Updated 15:42")).toBeTruthy();
    cleanup();
    await mount({ fetchedAt: new Date(2026, 11, 17, 9, 5).getTime() });
    expect(within(card()!).getByText("Updated 2026-12-17 09:05")).toBeTruthy();
    cleanup();
    await mount({ fetchedAt: null });
    expect(card()!.textContent).not.toContain("Updated");
    expect(rows()).toHaveLength(3);
  });

  it("See all team meetings opens the Meetings screen on Team; a row opens its meeting", async () => {
    const { navigate } = await mount();
    fireEvent.click(within(card()!).getByRole("button", { name: "See all team meetings →" }));
    expect(navigate).toHaveBeenCalledWith({ module: "meetings", params: { whose: "team" } });
    fireEvent.click(within(card()!).getByRole("button", { name: /Budget review/ }));
    expect(navigate).toHaveBeenLastCalledWith({ module: "meetings", params: { id: KARI_ID } });
  });

  it("absent wherever the team's meetings do not show and while Index my meetings is off; it goes at once, and a late answer never brings it back", async () => {
    await mount({ shows: false });
    expect(card()).toBeNull();
    expect(f.client.list).not.toHaveBeenCalled();
    expect(f.client.onProgress).not.toHaveBeenCalled();
    expect(f.client.onSwitch).not.toHaveBeenCalled();
    cleanup();
    f.off();
    await mount();
    expect(card()).toBeNull();
    cleanup();
    f.on();
    const held = f.hold("list");
    const { rerender } = await mount();
    await rerender(false, FETCHED);
    await act(async () => { held.resolve({ meetings: [KARI_ROW], total: 1 }); });
    await flush();
    expect(card()).toBeNull();
    await rerender(true, FETCHED);
    expect(rows()).toHaveLength(3);
  });

  it("asks again when the team's meetings were fetched again, when a scan ends (not while it runs) and when the switch changes", async () => {
    const { rerender } = await mount();
    f.client.list.mockClear();
    await rerender(true, FETCHED);
    expect(f.client.list, "the same time: nothing new").not.toHaveBeenCalled();
    await rerender(true, FETCHED + 300_000);
    expect(f.client.list).toHaveBeenCalledTimes(1);
    expect(within(card()!).getByText("Updated 15:47")).toBeTruthy();
    await act(async () => { f.progress({ done: 1, total: 3 }); });
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(1);
    await act(async () => { f.progress({ done: 3, total: 3 }); });
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(2);
    await act(async () => { f.switched(true); });
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(3);
  });

  it("reads in Norwegian", async () => {
    await mount({ lang: "nb" });
    const c = card("Teammøter")!;
    expect(within(c).getByText("Oppdatert 15:42")).toBeTruthy();
    expect(within(c).getByRole("button", { name: "Se alle teammøtene →" })).toBeTruthy();
    expect(rows("Teammøter")[0].textContent).toBe("Budget review" + line(KARI_ROW, "Kari Nordmann", "nb"));
    expect(rows("Teammøter")[0].querySelector<HTMLElement>("[title]")?.title).toBe("Delt av Kari Nordmann · kari@example.com");
    cleanup();
    f.answers.list = () => ({ meetings: [], total: 0 });
    await mount({ lang: "nb" });
    expect(within(card("Teammøter")!).getByText("Ingen teammøter ennå. Møter som kollegene dine deler, vises her.")).toBeTruthy();
  });
});
