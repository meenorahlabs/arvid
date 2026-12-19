// The Meetings module's calls about who sees a meeting: the page's line and action from Rust, Make private (Rust makes
// the file Private first, then takes the meeting back), and Share with the team (Rust writes Team, then that one
// folder is sent). Both changes run in the meeting's turn (lib/meetingFile), refuse a running meeting before any call,
// and are remembered so a later write of an older body keeps them. `invoke` and the folder sender are handed in.
import { describe, expect, it, vi } from "vitest";
import { createSharing } from "@/modules/meetings/lib/sharing";
import { hold, inTurn, release, visibilityTo } from "@/lib/meetingFile";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the sharing calls", () => {
  it("asks Rust for a team fetch after a take back that finished, and only then", async () => {
    for (const [answer, fetched] of [["done", true], ["waiting", false], ["elsewhere", false], ["shared", false]] as const) {
      const invoke = vi.fn(async (cmd: string, _args?: Record<string, unknown>): Promise<unknown> => (cmd === "team_take_back" ? answer : undefined));
      const s = createSharing({ invoke, syncFolder: vi.fn() });
      expect(await s.makePrivate(`fetch-after-${answer}`)).toBe(answer);
      const asked = invoke.mock.calls.filter(([cmd]) => cmd === "team_fetch").map(([, args]) => args);
      expect(asked, answer).toEqual(fetched ? [{ why: "take_back" }] : []);
    }
    const failing = vi.fn(async (cmd: string, _args?: Record<string, unknown>): Promise<unknown> => {
      if (cmd === "team_fetch") throw new Error("wrong_window");
      return "done";
    });
    expect(await createSharing({ invoke: failing, syncFolder: vi.fn() }).makePrivate("fetch-refused"), "a refused fetch never changes the answer").toBe("done");
  });

  it("ask Rust for the page's line and keep only the words they know", async () => {
    const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => ({ line: "shared", action: "makePrivate" }));
    const s = createSharing({ invoke, syncFolder: vi.fn() });
    expect(await s.line("line-a")).toEqual({ line: "shared", action: "makePrivate" });
    expect(invoke).toHaveBeenCalledWith("team_meeting_get", { id: "line-a" });
    const cases: [unknown, unknown][] = [
      [{ line: "waiting", action: null }, { line: "waiting", action: null }],
      [{ line: "notYet", action: "makePrivate" }, { line: "notYet", action: "makePrivate" }],
      [{ line: "notYet", action: "share" }, { line: "notYet", action: "share" }],
      [{ line: "cannotShare", action: null }, { line: "cannotShare", action: null }],
      [{ line: "private", action: "share" }, { line: "private", action: "share" }],
      [{ line: null, action: null }, { line: null, action: null }],
      [{ line: "Shared", action: "makePrivate" }, { line: null, action: null }],
      [{ line: "private", action: "delete" }, { line: "private", action: null }],
      ["shared", { line: null, action: null }],
      [null, { line: null, action: null }],
    ];
    for (const [answer, want] of cases) {
      invoke.mockResolvedValueOnce(answer);
      expect(await s.line("line-a"), JSON.stringify(answer)).toEqual(want);
    }
    invoke.mockRejectedValueOnce("off");
    expect(await s.line("line-a")).toEqual({ line: null, action: null });
  });

  it("Make private waits for the job ahead in the meeting's turn, takes the meeting back, and is remembered", async () => {
    const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => "waiting");
    const s = createSharing({ invoke, syncFolder: vi.fn() });
    let open!: () => void;
    void inTurn("mp-a", () => new Promise<void>((r) => { open = r; }));
    const answer = s.makePrivate("mp-a");
    await tick();
    expect(invoke).not.toHaveBeenCalled();
    open();
    expect(await answer).toBe("waiting");
    expect(invoke.mock.calls).toEqual([["team_take_back", { id: "mp-a" }]]);
    expect(visibilityTo("mp-a")).toBe("private");
    for (const word of ["done", "elsewhere"]) {
      invoke.mockResolvedValueOnce(word);
      expect(await s.makePrivate(`mp-${word}`)).toBe(word);
      expect(visibilityTo(`mp-${word}`)).toBe("private");
    }
    invoke.mockResolvedValueOnce("shared");
    expect(await s.makePrivate("mp-shared")).toBe("shared");
    expect(visibilityTo("mp-shared"), "Rust kept it Team").toBeUndefined();
  });

  it("refuse a running meeting before any call; a refusal or a word they do not know is failed and changes nothing", async () => {
    const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => "done");
    const syncFolder = vi.fn();
    const s = createSharing({ invoke, syncFolder });
    hold("run-a");
    expect(await s.makePrivate("run-a")).toBe("running");
    expect(await s.share("run-a")).toBe("running");
    release("run-a");
    expect(invoke).not.toHaveBeenCalled();
    invoke.mockRejectedValueOnce("damaged");
    expect(await s.makePrivate("fail-a")).toBe("failed");
    invoke.mockResolvedValueOnce("gone");
    expect(await s.makePrivate("fail-b")).toBe("failed");
    invoke.mockRejectedValueOnce("not_connected");
    expect(await s.share("fail-c")).toBe("failed");
    expect(["fail-a", "fail-b", "fail-c"].map(visibilityTo)).toEqual([undefined, undefined, undefined]);
    expect(syncFolder).not.toHaveBeenCalled();
  });

  it("Share with the team writes Team in the meeting's turn, remembers it, and only then sends that one folder", async () => {
    const order: string[] = [];
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => { order.push(`${cmd} ${JSON.stringify(args)}`); return undefined; });
    const syncFolder = vi.fn((id: string) => { order.push(`send ${id}`); });
    const s = createSharing({ invoke, syncFolder });
    expect(await s.share("sh-a")).toBe("done");
    expect(order).toEqual([`meeting_visibility_set {"id":"sh-a","visibility":"team"}`, "send sh-a"]);
    expect(visibilityTo("sh-a")).toBe("team");
  });
});
