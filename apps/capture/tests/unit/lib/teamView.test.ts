// @vitest-environment jsdom
// What the modules read of the team connection: Rust's `team_status_get` answer and its `team:status` event, kept to
// the state and the company's choice for new meetings. The choice beside Start exists only while team meetings are
// connected, and a meeting started without it is private. The Tauri modules are mocked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const fakes = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: [] as Array<{ name: string; cb: (e: { payload: unknown }) => void }>,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fakes.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    const entry = { name, cb };
    fakes.handlers.push(entry);
    return () => { fakes.handlers.splice(fakes.handlers.indexOf(entry), 1); };
  }),
}));

import {
  choiceAtStart, duringChoice, fetchedAtOf, readTeamView, showsTeamResults, startChoice, teamLookOf, useTeamFetchedAt, useTeamResults,
  useTeamView, type TeamLook,
} from "@/lib/teamView";

const VIEW = { state: "connected", action: null, account: "kari@example.com", storage: "acmearvidmeetings", line: null, problem: null, newMeetings: "team", canDisconnect: true };
const look = (state: TeamLook["state"], newMeetings: TeamLook["newMeetings"] = null): TeamLook => ({ state, newMeetings });
const shown = (v: unknown) => JSON.stringify(v) ?? "undefined";

afterEach(() => {
  cleanup();
  fakes.invoke.mockReset();
  fakes.handlers.length = 0;
});

describe("the team view the modules read", () => {
  it("keeps the state, and the company's choice only while connected", () => {
    expect(teamLookOf(VIEW)).toEqual(look("connected", "team"));
    expect(teamLookOf({ ...VIEW, newMeetings: "private" })).toEqual(look("connected", "private"));
    expect(teamLookOf({ ...VIEW, newMeetings: null })).toEqual(look("connected", "private"));
    expect(teamLookOf({ ...VIEW, newMeetings: "Team" })).toEqual(look("connected", "private"));
    for (const state of ["off", "notConnected", "lost"] as const) {
      expect(teamLookOf({ ...VIEW, state, newMeetings: "team" }), state).toEqual(look(state));
    }
    for (const odd of [null, undefined, "connected", 1, [], {}, { ...VIEW, state: "Connected" }, { ...VIEW, state: "on" }]) {
      expect(teamLookOf(odd), shown(odd)).toBeNull();
    }
  });

  it("asks Rust with team_status_get, and a refused or odd answer is no team view", async () => {
    const ask = vi.fn(async () => VIEW);
    expect(await readTeamView(ask)).toEqual(look("connected", "team"));
    expect(ask).toHaveBeenCalledWith("team_status_get");
    expect(await readTeamView(async () => { throw new Error("unknown command"); })).toBeNull();
    expect(await readTeamView(async () => "off")).toBeNull();
  });

  it("the choice beside Start exists only while connected", () => {
    expect(startChoice(look("connected", "team"))).toBe("team");
    expect(startChoice(look("connected", "private"))).toBe("private");
    for (const v of [null, look("off"), look("notConnected"), look("lost"), look("lost", "team"), look("off", "team")]) {
      expect(startChoice(v), shown(v)).toBeNull();
    }
  });

  it("a meeting starts as the person picked only while connected, and private otherwise", () => {
    expect(choiceAtStart(look("connected", "team"), null)).toBe("team");
    expect(choiceAtStart(look("connected", "team"), "private")).toBe("private");
    expect(choiceAtStart(look("connected", "private"), null)).toBe("private");
    expect(choiceAtStart(look("connected", "private"), "team")).toBe("team");
    for (const v of [null, look("off"), look("notConnected"), look("lost"), look("lost", "team")]) {
      expect(choiceAtStart(v, "team"), shown(v)).toBe("private");
      expect(choiceAtStart(v, null), shown(v)).toBe("private");
    }
  });

  it("a running meeting's line: its choice while connected; while lost only a Team meeting keeps it, to be made private", () => {
    expect(duringChoice(look("connected", "team"), "team")).toBe("team");
    expect(duringChoice(look("connected", "team"), "private")).toBe("private");
    expect(duringChoice(look("lost"), "team")).toBe("team");
    expect(duringChoice(look("lost"), "private")).toBeNull();
    for (const v of [null, look("off"), look("notConnected")]) {
      expect(duringChoice(v, "team"), shown(v)).toBeNull();
    }
  });

  it("useTeamView reads Rust's answer once at mount and then follows team:status", async () => {
    fakes.invoke.mockResolvedValue(VIEW);
    const { result } = renderHook(() => useTeamView());
    await waitFor(() => expect(result.current).toEqual(look("connected", "team")));
    expect(fakes.invoke).toHaveBeenCalledTimes(1);
    expect(fakes.invoke).toHaveBeenCalledWith("team_status_get");
    const status = fakes.handlers.filter((h) => h.name === "team:status");
    expect(status).toHaveLength(1);
    act(() => status[0].cb({ payload: { ...VIEW, state: "lost", line: "cannotReach", newMeetings: null } }));
    expect(result.current).toEqual(look("lost"));
    act(() => status[0].cb({ payload: { ...VIEW, newMeetings: "private" } }));
    expect(result.current).toEqual(look("connected", "private"));
    act(() => status[0].cb({ payload: "odd" }));
    expect(result.current).toBeNull();
  });
});

describe("whether the window shows the team's meetings", () => {
  const LOST = { ...VIEW, state: "lost", newMeetings: null };
  const AREA = { fetchedAt: 1_797_465_600_000, full: false, indexOff: false };

  it("only while team meetings are connected, or lost while the team's meetings are kept on this computer", () => {
    expect(showsTeamResults(VIEW)).toBe(true);
    for (const line of ["signInAgain", "notLetIn", "cannotReach"]) {
      expect(showsTeamResults({ ...LOST, line }), line).toBe(true);
    }
    expect(showsTeamResults({ ...LOST, line: "accessEnded" }), "access ended: the team's meetings are gone").toBe(false);
    for (const state of ["off", "notConnected"]) {
      expect(showsTeamResults({ ...VIEW, state }), state).toBe(false);
    }
    const odd = [
      null, undefined, "connected", 1, [], {}, { ...VIEW, state: "Connected" }, { ...VIEW, state: "on" },
      { ...LOST, line: null }, { ...LOST, line: "AccessEnded" }, { ...LOST, line: "gone" }, { state: "lost" },
    ];
    for (const v of odd) {
      expect(showsTeamResults(v), shown(v)).toBe(false);
    }
  });

  it("useTeamResults is false until Rust answers, reads once at mount and then follows team:status; a refused read is false", async () => {
    fakes.invoke.mockRejectedValueOnce(new Error("unknown command"));
    const refused = renderHook(() => useTeamResults());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(refused.result.current).toBe(false);
    refused.unmount();
    fakes.invoke.mockReset();
    fakes.handlers.length = 0;
    let answer: (v: unknown) => void = () => {};
    fakes.invoke.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const { result } = renderHook(() => useTeamResults());
    expect(result.current).toBe(false);
    await act(async () => { answer(VIEW); });
    expect(result.current).toBe(true);
    expect(fakes.invoke.mock.calls).toEqual([["team_status_get"]]);
    const status = fakes.handlers.filter((h) => h.name === "team:status");
    expect(status).toHaveLength(1);
    act(() => status[0].cb({ payload: { ...LOST, line: "accessEnded" } }));
    expect(result.current).toBe(false);
    act(() => status[0].cb({ payload: { ...LOST, line: "cannotReach" } }));
    expect(result.current).toBe(true);
    act(() => status[0].cb({ payload: "odd" }));
    expect(result.current).toBe(false);
  });

  it("useTeamResults: a team:status that comes before Rust's first answer wins over that older answer", async () => {
    let answer: (v: unknown) => void = () => {};
    fakes.invoke.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const { result } = renderHook(() => useTeamResults());
    await act(async () => { await Promise.resolve(); });
    const status = fakes.handlers.filter((h) => h.name === "team:status");
    expect(status).toHaveLength(1);
    act(() => status[0].cb({ payload: { ...LOST, line: "accessEnded" } }));
    await act(async () => { answer(VIEW); });
    expect(result.current, "access ended after the read was asked: the older answer never shows the team's meetings").toBe(false);
  });

  it("the time the team's meetings were last fetched: read once at mount from team_area_get, then team:area; null when never or odd", async () => {
    expect(fetchedAtOf(AREA)).toBe(AREA.fetchedAt);
    const odd = [null, undefined, "x", {}, { ...AREA, fetchedAt: null }, { ...AREA, fetchedAt: "1797465600000" }, { ...AREA, fetchedAt: Number.NaN }, { ...AREA, fetchedAt: 1.5 }];
    for (const v of odd) {
      expect(fetchedAtOf(v), shown(v)).toBeNull();
    }
    fakes.invoke.mockImplementation(async (cmd: string) => (cmd === "team_area_get" ? AREA : undefined));
    const { result } = renderHook(() => useTeamFetchedAt());
    await waitFor(() => expect(result.current).toBe(AREA.fetchedAt));
    expect(fakes.invoke.mock.calls).toEqual([["team_area_get"]]);
    const area = fakes.handlers.filter((h) => h.name === "team:area");
    expect(area).toHaveLength(1);
    act(() => area[0].cb({ payload: { ...AREA, fetchedAt: AREA.fetchedAt + 300_000 } }));
    expect(result.current).toBe(AREA.fetchedAt + 300_000);
    act(() => area[0].cb({ payload: { fetchedAt: null, full: false, indexOff: false } }));
    expect(result.current).toBeNull();
    act(() => area[0].cb({ payload: "odd" }));
    expect(result.current).toBeNull();
  });
});
