// @vitest-environment jsdom
// The team's meetings are fetched by Rust (`team_fetch`); the window only says when: once at start, after the launch
// sweep, whatever the team state (Rust removes what team meetings off left behind); every five minutes while team
// storage is connected or its connection is lost (Rust asks the storage again then, and fetches nothing until it
// answers); never while off, not connected or not yet known. One call at a time. Fake timers, no sleeps. This file
// runs in both suites.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { TeamLook } from "@/lib/teamView";

const h = vi.hoisted(() => ({ calls: [] as { cmd: string; args: unknown }[], hold: null as null | Promise<void>, fail: false }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    h.calls.push({ cmd, args });
    if (h.hold) await h.hold;
    if (h.fail) throw new Error("wrong_window");
    return null;
  }),
}));
import { useTeamFetch, TEAM_FETCH_EVERY_MS } from "@/modules/capture/hooks/useTeamFetch";

const look = (state: TeamLook["state"]): TeamLook => ({ state, newMeetings: state === "connected" ? "team" : null });
const whys = () => h.calls.filter((c) => c.cmd === "team_fetch").map((c) => (c.args as { why: string }).why);
const mount = (view: TeamLook | null) => renderHook((p: { view: TeamLook | null }) => useTeamFetch(p.view), { initialProps: { view } });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  h.calls = [];
  h.hold = null;
  h.fail = false;
});
afterEach(() => { vi.useRealTimers(); });

describe("useTeamFetch", () => {
  it("fetches every five minutes while connected: nothing at 4:59, one at 5:00", async () => {
    expect(TEAM_FETCH_EVERY_MS).toBe(5 * 60 * 1000);
    mount(look("connected"));
    await advance(TEAM_FETCH_EVERY_MS - 1000);
    expect(whys()).toEqual([]);
    await advance(1000);
    expect(whys()).toEqual(["timer"]);
    await advance(TEAM_FETCH_EVERY_MS);
    expect(whys()).toEqual(["timer", "timer"]);
  });

  it("keeps asking while the connection is lost, stops while off, not connected or not yet known, and starts again", async () => {
    const { rerender, unmount } = mount(look("lost"));
    await advance(TEAM_FETCH_EVERY_MS);
    expect(whys()).toEqual(["timer"]);
    for (const view of [look("off"), look("notConnected"), null]) {
      rerender({ view });
      await advance(TEAM_FETCH_EVERY_MS * 3);
    }
    expect(whys()).toEqual(["timer"]);
    rerender({ view: look("connected") });
    await advance(TEAM_FETCH_EVERY_MS - 1000);
    expect(whys(), "a new timer starts when the state comes back").toEqual(["timer"]);
    await advance(1000);
    expect(whys()).toEqual(["timer", "timer"]);
    unmount();
    await advance(TEAM_FETCH_EVERY_MS * 2);
    expect(whys(), "no timer after the window is gone").toEqual(["timer", "timer"]);
  });

  it("asks once at start whatever the state, so Rust can remove what team meetings off left behind", async () => {
    for (const view of [look("off"), null, look("connected")]) {
      h.calls = [];
      const { result, unmount } = mount(view);
      act(() => { result.current.atStart(); });
      await advance(0);
      expect(h.calls, JSON.stringify(view)).toEqual([{ cmd: "team_fetch", args: { why: "start" } }]);
      unmount();
    }
  });

  it("runs one call at a time, keeps at most one more, and a refused call stops nothing", async () => {
    let release!: () => void;
    h.hold = new Promise<void>((r) => { release = r; });
    const { result } = mount(look("connected"));
    act(() => { result.current.atStart(); });
    await advance(TEAM_FETCH_EVERY_MS * 3);
    expect(whys(), "three ticks while the first call runs").toEqual(["start"]);
    h.hold = null;
    h.fail = true;
    release();
    await advance(0);
    expect(whys(), "one more, then nothing queued").toEqual(["start", "timer"]);
    await advance(TEAM_FETCH_EVERY_MS);
    expect(whys(), "a refused call does not stop the timer").toEqual(["start", "timer", "timer"]);
  });

  it("is started by the open build's meeting sync after its launch sweep, and writes no line of its own", () => {
    const seam = readFileSync(resolve(process.cwd(), "src/modules/capture/activity/syncSeam.open.ts"), "utf8");
    expect(seam).toMatch(/useTeamFetch\(useTeamView\(\)\)/);
    expect(seam).toMatch(/afterLaunchSweep:\s*team\.atStart/);
    const hook = readFileSync(resolve(process.cwd(), "src/modules/capture/hooks/useTeamFetch.ts"), "utf8");
    expect(hook.match(/invoke\(/g)?.length, "one call to Rust").toBe(1);
    expect(hook).toContain('"team_fetch"');
    expect(hook).not.toMatch(/console\./);
  });
});
