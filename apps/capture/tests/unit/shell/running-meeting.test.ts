import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createMeetingBus } from "@/shell/meeting";
import { RENEW_MS, RUNNING_MEETING_COMMAND, watchRunningMeeting, type RunningArgs } from "@/shell/runningMeeting";
import type { MeetingRef } from "@/shell/contract";

// Which meeting runs, for the assistants' door: the shell tells Rust
// (`running_meeting_set`) at each change of the meeting bus's current meeting,
// once when it starts watching, and every 60 s while a meeting is set. Rust
// writes `running-meeting.json` from it and has no timer of its own, so a
// window that is gone, hung or reloaded stops the renewals and the door sees
// the file go stale. A call that fails never stops the next one, and one call
// is in flight at a time: a call that falls due meanwhile goes once that one
// has settled, with the meeting as it is then, so the end of a meeting is the
// last call Rust sees. In an edition
// whose settings file turns assistant notes on, the main window's timers keep
// running while it is minimised, hidden or covered: that edition's Tauri config
// turns the web view's background throttling off (macOS 14 and later; Windows
// has no such setting), and an edition with the notes off keeps its window as
// it is.

const here = dirname(fileURLToPath(import.meta.url));
const source = (p: string) => readFileSync(resolve(here, "../../../src", p), "utf8");

const ref = (folderName: string, over: Partial<MeetingRef> = {}): MeetingRef => ({
  eventId: `m-${folderName.length}`,
  folderName,
  startedAt: "2026-12-17T09:05:00.000Z",
  assistEnabled: false,
  ...over,
});
const KUNDE = ref("kundemote-fjordlys_2026-12-17_100500");
const STYRE = ref("styremote_2026-12-17_110000", { startedAt: "2026-12-17T10:00:00.000Z" });
const NONE: RunningArgs = { meeting: null };
const running = (r: MeetingRef): RunningArgs => ({ meeting: { meetingId: r.folderName, startedAt: r.startedAt } });
const HOURS = 2 * 60 * 60 * 1000;

/** A `set` whose every call stays in flight until the test settles it, in the order the calls were made. */
function held() {
  const calls: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  const set = vi.fn((_: RunningArgs) => new Promise<void>((resolve, reject) => { calls.push({ resolve, reject }); }));
  return { set, calls };
}
/** Lets every promise callback that is due run; no timer moves. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("watchRunningMeeting", () => {
  it("names the Rust command and the minute", () => {
    expect(RUNNING_MEETING_COMMAND).toBe("running_meeting_set");
    expect(RENEW_MS).toBe(60_000);
  });

  it("with no meeting it says none once when it starts, and keeps no timer", () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    const set = vi.fn();
    watchRunningMeeting(bus, set);
    expect(set.mock.calls).toEqual([[NONE]]);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(HOURS);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("started during a meeting it says the meeting at once and again every 60 s, never sooner", () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const set = vi.fn();
    watchRunningMeeting(bus, set);
    expect(set.mock.calls).toEqual([[running(KUNDE)]]);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(59_999);
    expect(set).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(set).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(3 * 60_000);
    expect(set).toHaveBeenCalledTimes(5);
    expect(set.mock.calls.every(([a]) => JSON.stringify(a) === JSON.stringify(running(KUNDE)))).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("a meeting that starts and ends is said at once each time, and after its end nothing is renewed", () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    const set = vi.fn();
    watchRunningMeeting(bus, set);
    vi.advanceTimersByTime(30_000);
    bus.setCurrent(KUNDE);
    expect(set.mock.calls).toEqual([[NONE], [running(KUNDE)]]);
    vi.advanceTimersByTime(60_000);
    expect(set).toHaveBeenCalledTimes(3);
    bus.setCurrent(null);
    expect(set).toHaveBeenCalledTimes(4);
    expect(set.mock.calls[3]).toEqual([NONE]);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(HOURS);
    expect(set).toHaveBeenCalledTimes(4);
  });

  it("another meeting with no end between is said at once, and its minute is counted from the change, on one timer", () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const set = vi.fn();
    watchRunningMeeting(bus, set);
    vi.advanceTimersByTime(40_000);
    bus.setCurrent(STYRE);
    expect(set.mock.calls).toEqual([[running(KUNDE)], [running(STYRE)]]);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(59_999);
    expect(set).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(set).toHaveBeenCalledTimes(3);
    expect(set.mock.calls[2]).toEqual([running(STYRE)]);
  });

  it("asks nothing once it is stopped, and leaves no timer", () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const set = vi.fn();
    const stop = watchRunningMeeting(bus, set);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    bus.setCurrent(STYRE);
    bus.setCurrent(null);
    vi.advanceTimersByTime(HOURS);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("a call that throws, at the start, on the minute or at a change, never stops the next one", () => {
    vi.useFakeTimers();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const set = vi.fn(() => {
      throw new Error("no Rust");
    });
    expect(() => watchRunningMeeting(bus, set)).not.toThrow();
    vi.advanceTimersByTime(2 * 60_000);
    expect(set).toHaveBeenCalledTimes(3);
    bus.setCurrent(null);
    expect(set).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
    bus.setCurrent(STYRE);
    vi.advanceTimersByTime(60_000);
    expect(set).toHaveBeenCalledTimes(6);
    expect(err).not.toHaveBeenCalled();
  });

  it("a call that falls due while one is in flight waits for it, so the end of a meeting is said last", async () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const { set, calls } = held();
    watchRunningMeeting(bus, set);
    expect(set.mock.calls).toEqual([[running(KUNDE)]]);
    calls[0].resolve();
    await settle();
    vi.advanceTimersByTime(RENEW_MS);
    expect(set.mock.calls).toEqual([[running(KUNDE)], [running(KUNDE)]]);
    bus.setCurrent(null);
    await settle();
    expect(set).toHaveBeenCalledTimes(2);
    calls[1].resolve();
    await settle();
    expect(set.mock.calls).toEqual([[running(KUNDE)], [running(KUNDE)], [NONE]]);
    calls[2].resolve();
    await settle();
    vi.advanceTimersByTime(HOURS);
    await settle();
    expect(set).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("calls due while one is in flight fold into one, sent when it settles with the meeting as it is then, on one timer", async () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const { set, calls } = held();
    watchRunningMeeting(bus, set);
    bus.setCurrent(null);
    bus.setCurrent(STYRE);
    vi.advanceTimersByTime(RENEW_MS);
    await settle();
    expect(set.mock.calls).toEqual([[running(KUNDE)]]);
    expect(vi.getTimerCount()).toBe(1);
    calls[0].resolve();
    await settle();
    expect(set.mock.calls).toEqual([[running(KUNDE)], [running(STYRE)]]);
    calls[1].resolve();
    await settle();
    expect(set).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(RENEW_MS);
    expect(set.mock.calls).toEqual([[running(KUNDE)], [running(STYRE)], [running(STYRE)]]);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("a refused call never stops the next one, and its refusal goes nowhere", async () => {
    vi.useFakeTimers();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const { set, calls } = held();
    watchRunningMeeting(bus, set);
    bus.setCurrent(null);
    expect(set).toHaveBeenCalledTimes(1);
    calls[0].reject(new Error("bad_meeting"));
    await settle();
    expect(set.mock.calls).toEqual([[running(KUNDE)], [NONE]]);
    calls[1].reject("restarting");
    await settle();
    bus.setCurrent(STYRE);
    expect(set.mock.calls).toEqual([[running(KUNDE)], [NONE], [running(STYRE)]]);
    expect(err).not.toHaveBeenCalled();
  });

  it("a call that throws as it goes out after the one in flight has settled never stops the next one", async () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const { set, calls } = held();
    watchRunningMeeting(bus, set);
    bus.setCurrent(null);
    expect(set).toHaveBeenCalledTimes(1);
    set.mockImplementationOnce(() => {
      throw new Error("restarting");
    });
    calls[0].resolve();
    await settle();
    expect(set.mock.calls).toEqual([[running(KUNDE)], [NONE]]);
    bus.setCurrent(STYRE);
    expect(set.mock.calls).toEqual([[running(KUNDE)], [NONE], [running(STYRE)]]);
  });

  it("stopped while a call is in flight, it sends nothing more when that call settles", async () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    bus.setCurrent(KUNDE);
    const { set, calls } = held();
    const stop = watchRunningMeeting(bus, set);
    bus.setCurrent(null);
    expect(set).toHaveBeenCalledTimes(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    calls[0].resolve();
    await settle();
    vi.advanceTimersByTime(HOURS);
    await settle();
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("with nothing in flight a call still goes out at once, also when each call answers with a promise", async () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    const set = vi.fn(async (_: RunningArgs) => {});
    watchRunningMeeting(bus, set);
    await settle();
    bus.setCurrent(KUNDE);
    expect(set.mock.calls).toEqual([[NONE], [running(KUNDE)]]);
    await settle();
    vi.advanceTimersByTime(RENEW_MS);
    expect(set).toHaveBeenCalledTimes(3);
    await settle();
    bus.setCurrent(null);
    expect(set.mock.calls[3]).toEqual([NONE]);
  });

  it("the shell wires it once, beside the fresh scans, passing the call's own promise, and this file has no Tauri of its own", () => {
    const shell = source("shell/Shell.tsx");
    expect(shell).toContain('import { RUNNING_MEETING_COMMAND, watchRunningMeeting } from "./runningMeeting";');
    expect(shell.match(/watchRunningMeeting\(meeting, /g)).toHaveLength(1);
    // The watcher needs the call's promise to know when it has settled; a dropped promise would let calls overtake.
    expect(shell.match(/watchRunningMeeting\(meeting, \(args\) => invoke\(RUNNING_MEETING_COMMAND, args\)\)/g)).toHaveLength(1);
    expect(shell).not.toMatch(/void invoke\(RUNNING_MEETING_COMMAND/);
    const own = source("shell/runningMeeting.ts");
    expect(own).not.toMatch(/@tauri-apps|invoke\(|console\./);
  });

  it("an edition's main window keeps its timers while hidden exactly when its settings file turns assistant notes on", () => {
    const capture = resolve(here, "../../..");
    const notesOn = (edition: string) =>
      /^ASSISTANT_NOTES=(.*)$/m.exec(readFileSync(resolve(capture, "settings", `${edition}.settings`), "utf8"))?.[1] === "on";
    const editions = [
      ["src-tauri/tauri.conf.json", "production"],
      ["tauri.open.conf.json", "production"],
      ["tauri.staging.conf.json", "staging"],
    ];
    for (const [conf, edition] of editions) {
      const windows = JSON.parse(readFileSync(resolve(capture, conf), "utf8")).app.windows;
      expect(windows, conf).toHaveLength(1);
      expect(windows[0].backgroundThrottling, conf).toBe(notesOn(edition) ? "disabled" : undefined);
    }
  });
});
