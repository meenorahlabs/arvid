import { afterEach, describe, expect, it, vi } from "vitest";
import { createMeetingBus } from "@/shell/meeting";
import type { MeetingFrame, MeetingRef } from "@/shell/contract";

// The shell's meeting bus (MEE-236). Rule 2 forbids a module importing
// another, so the frames off Capture's caption stream reach Arvid Help through
// this one object on `ShellServices.meeting`. Pinned: `setCurrent` stores and
// notifies only on a CHANGE (compared by field, not identity — Capture's
// Activity re-renders far more often than the meeting changes); `publish`
// fans out to every subscriber and a subscriber that throws is contained (a
// consumer must never break the publisher); `syncFolder` is a no-op until the
// meeting module registers a syncer; every subscription returns its
// unsubscribe.

const ref = (over: Partial<MeetingRef> = {}): MeetingRef => ({
  eventId: "evt-1",
  folderName: "capture_2026-09-14_1200",
  startedAt: "2026-09-14T12:00:00.000Z",
  assistEnabled: true,
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createMeetingBus: the current meeting", () => {
  it("starts with no meeting", () => {
    expect(createMeetingBus().getCurrent()).toBeNull();
  });

  it("setCurrent stores the ref, and subscribers hear the new value", () => {
    const bus = createMeetingBus();
    const heard = vi.fn();
    bus.subscribeCurrent(heard);
    const r = ref();
    bus.setCurrent(r);
    expect(bus.getCurrent()).toBe(r);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith(r);
    bus.setCurrent(null);
    expect(bus.getCurrent()).toBeNull();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(heard).toHaveBeenLastCalledWith(null);
  });

  it("an identical ref — a fresh object with the same four fields — does not re-notify", () => {
    const bus = createMeetingBus();
    const heard = vi.fn();
    bus.subscribeCurrent(heard);
    bus.setCurrent(ref());
    bus.setCurrent(ref());
    expect(heard).toHaveBeenCalledTimes(1);
    // null → null is not a change either.
    bus.setCurrent(null);
    bus.setCurrent(null);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["eventId", { eventId: "evt-2" }],
    ["folderName", { folderName: "capture_2026-09-14_1201" }],
    ["startedAt", { startedAt: "2026-09-14T12:00:01.000Z" }],
    ["assistEnabled", { assistEnabled: false }],
  ] as const)("a change in %s re-notifies", (_field, change) => {
    const bus = createMeetingBus();
    const heard = vi.fn();
    bus.subscribeCurrent(heard);
    bus.setCurrent(ref());
    bus.setCurrent(ref(change));
    expect(heard).toHaveBeenCalledTimes(2);
    expect(heard).toHaveBeenLastCalledWith(ref(change));
  });

  it("subscribeCurrent returns the unsubscribe", () => {
    const bus = createMeetingBus();
    const heard = vi.fn();
    const un = bus.subscribeCurrent(heard);
    un();
    bus.setCurrent(ref());
    expect(heard).not.toHaveBeenCalled();
  });

  it("a current-handler that throws is console.error'ed and the others still hear", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createMeetingBus();
    const after = vi.fn();
    bus.subscribeCurrent(() => { throw new Error("consumer bug"); });
    bus.subscribeCurrent(after);
    expect(() => bus.setCurrent(ref())).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(quiet).toHaveBeenCalledTimes(1);
    expect(bus.getCurrent()).toEqual(ref());
  });
});

describe("createMeetingBus: frames", () => {
  const frame: MeetingFrame = { type: "assist", question: "what did they say about the deadline?" };

  it("publish fans out to every subscriber, with the frame itself", () => {
    const bus = createMeetingBus();
    const one = vi.fn();
    const two = vi.fn();
    bus.subscribe(one);
    bus.subscribe(two);
    bus.publish(frame);
    expect(one).toHaveBeenCalledWith(frame);
    expect(two).toHaveBeenCalledWith(frame);
    expect(one.mock.calls[0][0]).toBe(frame);
  });

  it("a throwing subscriber is console.error'ed and does not stop the others", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createMeetingBus();
    const after = vi.fn();
    bus.subscribe(() => { throw new Error("consumer bug"); });
    bus.subscribe(after);
    expect(() => bus.publish(frame)).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(quiet).toHaveBeenCalledTimes(1);
    expect(String(quiet.mock.calls[0][1])).toContain("consumer bug");
  });

  it("subscribe returns the unsubscribe; the remaining subscriber still hears", () => {
    const bus = createMeetingBus();
    const gone = vi.fn();
    const stays = vi.fn();
    const un = bus.subscribe(gone);
    bus.subscribe(stays);
    un();
    bus.publish(frame);
    expect(gone).not.toHaveBeenCalled();
    expect(stays).toHaveBeenCalledTimes(1);
  });

  it("publishing with no subscribers is fine", () => {
    expect(() => createMeetingBus().publish(frame)).not.toThrow();
  });
});

describe("createMeetingBus: syncFolder", () => {
  it("is a no-op until the meeting module registers a syncer", () => {
    const bus = createMeetingBus();
    expect(() => bus.syncFolder("assist_2026-09-14_1200")).not.toThrow();
  });

  it("after registerSyncer, calls the syncer with the folder name", () => {
    const bus = createMeetingBus();
    const sync = vi.fn();
    bus.registerSyncer(sync);
    bus.syncFolder("assist_2026-09-14_1200");
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith("assist_2026-09-14_1200");
  });

  it("registerSyncer returns the unregister; a later registration takes over", () => {
    const bus = createMeetingBus();
    const first = vi.fn();
    const second = vi.fn();
    const un = bus.registerSyncer(first);
    un();
    bus.syncFolder("a");
    expect(first).not.toHaveBeenCalled();
    bus.registerSyncer(second);
    bus.syncFolder("b");
    expect(second).toHaveBeenCalledWith("b");
  });

  it("an unregister from an earlier syncer does not remove a later one", () => {
    const bus = createMeetingBus();
    const first = vi.fn();
    const second = vi.fn();
    const unFirst = bus.registerSyncer(first);
    bus.registerSyncer(second);
    unFirst(); // stale: `second` owns the slot now
    bus.syncFolder("c");
    expect(second).toHaveBeenCalledWith("c");
    expect(first).not.toHaveBeenCalled();
  });
});
