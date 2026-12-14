import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createMeetingBus } from "@/shell/meeting";
import { FRESH_SCAN_COMMAND, watchMeetingEnds } from "@/shell/freshScans";
import type { MeetingRef } from "@/shell/contract";

// Keeping the meetings index fresh for the AI tools, the webview's
// half: the shell asks Rust for one fresh scan (`index_fresh_scan`) each time a
// meeting ends, which is when the meeting bus's current meeting goes from a
// meeting to none (Capture clears it when the caption stream closes, after
// event_end), and each time an import finishes a folder (`folderComplete`).
// Never on a timer, never at the start of watching, never when one meeting
// follows another with no end between. Rust decides whether the scan runs.

const here = dirname(fileURLToPath(import.meta.url));
const source = (p: string) => readFileSync(resolve(here, "../../../src", p), "utf8");

const ref = (eventId: string, over: Partial<MeetingRef> = {}): MeetingRef => ({
  eventId,
  folderName: `capture_${eventId}`,
  startedAt: "2026-11-24T14:05:00.000Z",
  assistEnabled: false,
  ...over,
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the meeting bus: folderComplete", () => {
  it("reaches every subscriber with the folder's name, and an unsubscribed one no more", () => {
    const bus = createMeetingBus();
    const a: string[] = [];
    const b: string[] = [];
    const offA = bus.subscribeFolderComplete((f) => a.push(f));
    bus.subscribeFolderComplete((f) => b.push(f));
    bus.folderComplete("upload_1");
    offA();
    bus.folderComplete("upload_2");
    expect(a).toEqual(["upload_1"]);
    expect(b).toEqual(["upload_1", "upload_2"]);
  });

  it("a subscriber that throws is reported and the rest still hear", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createMeetingBus();
    const heard: string[] = [];
    bus.subscribeFolderComplete(() => {
      throw new Error("boom");
    });
    bus.subscribeFolderComplete((f) => heard.push(f));
    expect(() => bus.folderComplete("upload_1")).not.toThrow();
    expect(heard).toEqual(["upload_1"]);
    expect(err).toHaveBeenCalled();
  });

  it("is not a change of the current meeting and not a frame", () => {
    const bus = createMeetingBus();
    const current = vi.fn();
    const frames = vi.fn();
    bus.subscribeCurrent(current);
    bus.subscribe(frames);
    bus.folderComplete("upload_1");
    expect(current).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
    expect(bus.getCurrent()).toBeNull();
  });
});

describe("watchMeetingEnds", () => {
  it("names the Rust command", () => {
    expect(FRESH_SCAN_COMMAND).toBe("index_fresh_scan");
  });

  it("asks once when a meeting ends, and not when watching starts, when a meeting starts or when none is set again", () => {
    const bus = createMeetingBus();
    const scan = vi.fn();
    watchMeetingEnds(bus, scan);
    expect(scan).not.toHaveBeenCalled();
    bus.setCurrent(ref("e1"));
    expect(scan).not.toHaveBeenCalled();
    bus.setCurrent(null);
    expect(scan).toHaveBeenCalledTimes(1);
    bus.setCurrent(null);
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("watching that starts during a meeting still hears its end, once", () => {
    const bus = createMeetingBus();
    bus.setCurrent(ref("e1"));
    const scan = vi.fn();
    watchMeetingEnds(bus, scan);
    expect(scan).not.toHaveBeenCalled();
    bus.setCurrent(null);
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("a meeting followed by another with no end between asks nothing until the second ends", () => {
    const bus = createMeetingBus();
    const scan = vi.fn();
    watchMeetingEnds(bus, scan);
    bus.setCurrent(ref("e1"));
    bus.setCurrent(ref("e2"));
    bus.setCurrent(ref("e2", { assistEnabled: true }));
    expect(scan).not.toHaveBeenCalled();
    bus.setCurrent(null);
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("asks once for each folder an import finished", () => {
    const bus = createMeetingBus();
    const scan = vi.fn();
    watchMeetingEnds(bus, scan);
    bus.folderComplete("upload_1");
    bus.folderComplete("link_2");
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("asks nothing once it is stopped", () => {
    const bus = createMeetingBus();
    const scan = vi.fn();
    const stop = watchMeetingEnds(bus, scan);
    stop();
    bus.setCurrent(ref("e1"));
    bus.setCurrent(null);
    bus.folderComplete("upload_1");
    expect(scan).not.toHaveBeenCalled();
  });

  it("never asks on a timer: two hours with no meeting ending ask nothing", () => {
    vi.useFakeTimers();
    const bus = createMeetingBus();
    const scan = vi.fn();
    watchMeetingEnds(bus, scan);
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    bus.setCurrent(ref("e1"));
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    expect(scan).not.toHaveBeenCalled();
    bus.setCurrent(null);
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a scan that throws does not make it miss the next meeting's end", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createMeetingBus();
    const scan = vi.fn(() => {
      throw new Error("no Rust");
    });
    watchMeetingEnds(bus, scan);
    bus.setCurrent(ref("e1"));
    bus.setCurrent(null);
    bus.setCurrent(ref("e2"));
    bus.setCurrent(null);
    expect(scan).toHaveBeenCalledTimes(2);
  });
});

describe("the wiring", () => {
  it("the shell watches its one bus and asks Rust by the command's name", () => {
    const shell = source("shell/Shell.tsx");
    expect(shell.match(/watchMeetingEnds\(meeting,/g)?.length).toBe(1);
    expect(shell).toContain("invoke(FRESH_SCAN_COMMAND)");
  });

  it("Capture tells the bus when an upload or a link import finished a folder", () => {
    const capture = source("modules/capture/activity/CaptureSession.tsx");
    expect(capture.match(/meeting\.folderComplete\(/g)?.length).toBe(3);   // an import, a link import, and an added sound file saved and finished
    expect(capture).not.toMatch(/modules\/meetings|\.\.\/meetings|index_fresh_scan|freshScans/);
  });

  it("freshScans.ts holds no timer and calls no Tauri itself", () => {
    const fresh = source("shell/freshScans.ts");
    for (const word of ["setInterval", "setTimeout", "@tauri-apps", "invoke("]) expect(fresh).not.toContain(word);
  });
});
