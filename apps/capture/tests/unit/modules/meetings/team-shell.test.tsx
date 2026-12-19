// @vitest-environment jsdom
// Colleagues' meetings through the real shell, the real Meetings module and the real read of the team state
// (src/lib/teamView.ts) over stubbed Tauri modules: in each state that shows the team's meetings (connected, or lost
// while they are kept) opening Meetings asks the index for everyone's meetings, shows the filter and the team mark on a
// colleague's meeting, and asks one fetch of the team's meetings; in every other state (off, not connected, access
// ended, no answer, an odd answer, a refused call) it asks exactly as before and fetches nothing. Made-up people only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const ipc = vi.hoisted(() => {
  const row = (over: Record<string, unknown>) => ({
    id: "planning_2026-12-01_100000", title: "Planning", date: Date.UTC(2026, 11, 1, 9, 0), date_source: "meta", length_s: 1800,
    ended: true, kind: "live", account: false, people: [], photos: 0, screenshots: 0, meta_ok: true, topic: null,
    mine: true, recorded_by: null, recorded_by_name: null, ...over,
  });
  const own = row({});
  const kari = row({
    id: "kari@example.com/budget-review_2026-12-18_150000", title: "Budget review", date: Date.UTC(2026, 11, 18, 14, 0),
    mine: false, recorded_by: "kari@example.com", recorded_by_name: "Kari Nordmann",
  });
  // `shared` is Rust's answer to the rows' ask (`team_meetings_shared_get`): the own ids it names. `heard` holds the
  // event listeners the screens have now, so a test can send `team:status`.
  return {
    team: undefined as unknown, fetchedAt: null as number | null, own, kari, wait: null as Promise<void> | null, shared: [] as unknown,
    heard: {} as Record<string, Set<(e: { payload: unknown }) => void>>,
  };
});
vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async () => { throw new Error("no draft"); }),
}));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/d/"), homeDir: vi.fn(async () => "/h/") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn(), openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, h: (e: { payload: unknown }) => void) => {
    const set = (ipc.heard[event] ??= new Set());
    set.add(h);
    return () => { set.delete(h); };
  }),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: { params?: { filters?: { whose?: string } } }) => {
    if (cmd === "team_status_get") {
      if (ipc.wait) await ipc.wait;
      if (ipc.team instanceof Error) throw ipc.team;
      return ipc.team;
    }
    if (cmd === "team_area_get") return { fetchedAt: ipc.fetchedAt, full: false, indexOff: false };
    if (cmd === "index_status") {
      return {
        state: "idle", version: "0.1.0", index_version: 4, sqlite: "3.54.1", meetings: 1, passages: 0, bytes: 0, opened: "kept", events_read: true,
        last_scan: null, last_read_at: null, progress: null, unreadable_meetings: 0, unreadable: [], settings: {},
      };
    }
    if (cmd === "index_scan") return { seen: 1, added: 0, changed: 0, removed: 0, unchanged: 1, failed: 0, changed_during_read: 0, ms: 1 };
    if (cmd === "index_list") {
      const whose = args?.params?.filters?.whose;
      const meetings = whose === "team" ? [ipc.kari] : whose === "all" ? [ipc.own, ipc.kari] : [ipc.own];
      return { meetings, total: meetings.length };
    }
    if (cmd === "index_meeting") {
      const meeting = (args as { params?: { id?: string } } | undefined)?.params?.id === ipc.kari.id ? ipc.kari : ipc.own;
      return { meeting, topic: null, references: null, dual: false, people: [], files: [{ name: "transcript.txt", source: "transcript", lang: null, fp: "1-1" }] };
    }
    if (cmd === "index_lines") return { file: "transcript.txt", from: 1, to: 1, total: 1, lines: ["[10:00:00] YOU: Hello."], fp: "1-1", truncated: false };
    if (cmd === "login_status_get") return { supported: true, configured: true, status: "signedOut", name: null, email: null, reason: null, lastError: null };
    if (cmd === "team_meetings_shared_get") return ipc.shared;
    return undefined;
  }),
}));

import { invoke } from "@tauri-apps/api/core";
import { Shell } from "@/shell/Shell";
import { meetings } from "@/modules/meetings";

const VIEW = { state: "connected", action: null, account: "kari@example.com", storage: "acmearvidmeetings", line: null, problem: null, newMeetings: "team", canDisconnect: true };
const LOST = { ...VIEW, state: "lost", newMeetings: null };
const SHOWING = [VIEW, { ...LOST, line: "signInAgain", action: "signIn" }, { ...LOST, line: "notLetIn" }, { ...LOST, line: "cannotReach" }];
const NOT_SHOWING: unknown[] = [
  { ...VIEW, state: "off", account: null, storage: null, newMeetings: null, canDisconnect: false },
  { ...VIEW, state: "notConnected", action: "connect", account: null, newMeetings: null },
  { ...LOST, line: "accessEnded" },
  undefined,
  "odd",
  new Error("unknown command"),
];
const named = (v: unknown) => (v instanceof Error ? v.message : JSON.stringify(v) ?? "undefined");

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await act(async () => {});
};
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);

afterEach(() => {
  cleanup();
  vi.mocked(invoke).mockClear();
  ipc.team = undefined;
  ipc.fetchedAt = null;
  ipc.wait = null;
  ipc.shared = [];
});

async function startOn(team: unknown) {
  ipc.team = team;
  render(<Shell modules={[meetings]} />);
  await settle();
}
async function openMeetings(team: unknown) {
  await startOn(team);
  vi.mocked(invoke).mockClear();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Meetings" })); });
  await settle();
}

describe("colleagues' meetings in the real shell", () => {
  it("in each state that shows the team's meetings, opening Meetings asks for everyone's, shows the filter, the team mark on a colleague's and Shared on the person's own Rust names, and asks one fetch", async () => {
    for (const view of SHOWING) {
      ipc.shared = [ipc.own.id];
      await openMeetings(view);
      expect(calls("index_list").at(-1), named(view)).toEqual({ params: { limit: 500, filters: { whose: "all" } } });
      expect(calls("team_fetch"), named(view)).toEqual([{ why: "meetings" }]);
      expect(screen.getByRole("combobox", { name: "Meetings" }), named(view)).toBeTruthy();
      const list = screen.getByRole("list", { name: "Meeting list" });
      const marks = Array.from(list.querySelectorAll<HTMLElement>('[data-slot="team-mark"]')).map((m) => m.title);
      expect(marks, named(view)).toEqual(["Shared with the team", "Shared by Kari Nordmann · kari@example.com"]);
      expect(calls("team_meetings_shared_get"), named(view)).toContainEqual({ ids: [ipc.own.id] });
      expect(list.textContent, named(view)).not.toMatch(/Recorded by/);
      cleanup();
    }
  });

  it("in every other state opening Meetings asks exactly as before, shows no team part and fetches nothing", async () => {
    for (const view of NOT_SHOWING) {
      await openMeetings(view);
      expect(calls("index_list").length, named(view)).toBeGreaterThan(0);
      for (const p of calls("index_list")) expect(p, named(view)).toEqual({ params: { limit: 500 } });
      expect(calls("team_fetch"), named(view)).toEqual([]);
      expect(screen.queryByRole("combobox", { name: "Meetings" }), named(view)).toBeNull();
      expect(calls("team_meetings_shared_get"), `${named(view)}: the rows still ask`).toContainEqual({ ids: [ipc.own.id] });
      expect(screen.getByRole("list", { name: "Meeting list" }).querySelector('[data-slot="team-mark"]'), `${named(view)}: Rust answers nothing`).toBeNull();
      cleanup();
    }
  });
});

describe("Home's Team meetings card in the real shell", () => {
  it("stands after Recent meetings and apart from it, only while the team's meetings show", async () => {
    ipc.shared = [ipc.own.id];
    await startOn(VIEW);
    expect(calls("index_list")).toContainEqual({ params: { limit: 5 } });
    expect(calls("index_list")).toContainEqual({ params: { limit: 3, filters: { whose: "team" } } });
    const recent = screen.getByRole("region", { name: "Recent meetings" });
    const team = screen.getByRole("region", { name: "Team meetings" });
    expect(recent.compareDocumentPosition(team) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(team).getByText(/^Kari Nordmann · /)).toBeTruthy();
    expect(team.textContent).not.toMatch(/Recorded by/);
    const recentMarks = Array.from(recent.querySelectorAll<HTMLElement>('[data-slot="team-mark"]')).map((m) => m.title);
    expect(recentMarks, "Recent meetings: the person's own, with the Shared pill from Rust's answer").toEqual(["Shared with the team"]);
    // Disconnected, no storage pass runs and Home does not list again: the team state's change is Home's ask.
    vi.mocked(invoke).mockClear();
    ipc.shared = [];
    await act(async () => { for (const h of [...(ipc.heard["team:status"] ?? [])]) h({ payload: NOT_SHOWING[1] }); });
    await settle();
    expect(calls("team_meetings_shared_get"), "a disconnect asks again").toEqual([{ ids: [ipc.own.id] }]);
    const recentNow = screen.getByRole("region", { name: "Recent meetings" });
    expect(within(recentNow).getAllByRole("listitem").length, "Recent meetings still shows the person's own").toBeGreaterThan(0);
    expect(recentNow.querySelector('[data-slot="team-mark"]'), "Rust answers nothing: the pill goes").toBeNull();
    for (const view of NOT_SHOWING) {
      cleanup();
      vi.mocked(invoke).mockClear();
      await startOn(view);
      expect(calls("index_list"), named(view)).toEqual([{ params: { limit: 5 } }]);
      expect(screen.queryByRole("region", { name: "Team meetings" }), named(view)).toBeNull();
    }
  });

  it("a row opens that colleague's meeting on the Meetings screen, also when Rust's team answer comes after the index's", async () => {
    for (const late of [false, true]) {
      await startOn(VIEW);
      let answer: () => void = () => {};
      if (late) ipc.wait = new Promise<void>((resolve) => { answer = resolve; });
      const team = screen.getByRole("region", { name: "Team meetings" });
      await act(async () => { fireEvent.click(within(team).getByRole("button", { name: /Budget review/ })); });
      await settle();
      await act(async () => { answer(); });
      await settle();
      const page = screen.queryByRole("article", { name: "Budget review" });
      expect(page, `late ${late}`).not.toBeNull();
      expect(page?.querySelector<HTMLElement>('[data-slot="team-mark"]')?.title, `late ${late}`).toBe("Shared by Kari Nordmann · kari@example.com");
      expect(page?.textContent, `late ${late}`).not.toMatch(/Recorded by/);
      cleanup();
      ipc.wait = null;
    }
  });

  it("stays while the connection is lost and the team's meetings are kept, with its last Updated time, and See all opens Meetings on Team", async () => {
    ipc.fetchedAt = Date.now() - 60_000;
    for (const view of SHOWING.filter((v) => v.state === "lost")) {
      await startOn(view);
      const team = screen.getByRole("region", { name: "Team meetings" });
      expect(within(team).getByText(/^Updated /), named(view)).toBeTruthy();
      expect(within(team).getByText(/^Kari Nordmann · /), named(view)).toBeTruthy();
      vi.mocked(invoke).mockClear();
      await act(async () => { fireEvent.click(within(team).getByRole("button", { name: "See all team meetings →" })); });
      await settle();
      expect(calls("index_list").at(-1), named(view)).toEqual({ params: { limit: 500, filters: { whose: "team" } } });
      expect((screen.getByRole("combobox", { name: "Meetings" }) as HTMLSelectElement).value, named(view)).toBe("team");
      cleanup();
    }
  });
});
