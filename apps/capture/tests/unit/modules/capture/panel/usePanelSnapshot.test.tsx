// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";

// A listen() that can be held open: `deferred` makes it park until a test
// resolves it, which is the only way to observe the ordering the panel depends
// on (ready AFTER the listener exists). The unlisten it hands back removes the
// handler again, so `bus.handlers.length` IS the live-listener count — one
// per event name the panel listens on (snapshot, visual-ack).
const bus = vi.hoisted(() => ({
  deferred: false,
  handlers: [] as Array<{ name: string; cb: (e: { payload: unknown }) => void }>,
  unlistens: [] as Array<ReturnType<typeof vi.fn>>,
  resolvers: [] as Array<() => void>,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    if (bus.deferred) await new Promise<void>(r => { bus.resolvers.push(r); });
    const entry = { name, cb };
    bus.handlers.push(entry);
    const un = vi.fn(() => {
      const i = bus.handlers.indexOf(entry);
      if (i >= 0) bus.handlers.splice(i, 1);
    });
    bus.unlistens.push(un);
    return un;
  }),
  emitTo: vi.fn(async () => {}),
  emit: vi.fn(async () => {}),
}));

import { listen, emitTo, emit } from "@tauri-apps/api/event";
import { usePanelSnapshot } from "@/modules/capture/panel/usePanelSnapshot";
import {
  PANEL_VISUAL_MAX_BYTES, VISUAL_ACK_TIMEOUT_MS, VISUAL_LATE_ACKS_MAX, bytesToBase64,
  type PanelAsk, type PanelSnapshot, type PanelVisualReport, type VisualSendOutcome,
} from "@/modules/capture/lib/panelBridge";

const listenM = vi.mocked(listen);
const emitToM = vi.mocked(emitTo);
const emitM = vi.mocked(emit);

const T0 = Date.parse("2026-09-04T12:00:00.000Z");

function snap(overrides: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    v: 1,
    origin: "o",
    seq: 1,
    sentAt: Date.now(),
    phase: "live",
    legStatus: { you: true, them: null },
    degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false,
    dual: false,
    startedAt: null,
    name: "Standup",
    eventId: "e1",
    interim: null,
    tail: [],
    notes: [],
    visuals: [],
    imagesOpen: true,
    assistEnabled: true,
    assists: [],
    ...overrides,
  };
}

/** Fake timers leave the microtask queue real, so awaiting a few ticks inside
 *  act() is what lets the mount effect's `await listen(...)` land. */
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const deliver = (payload: unknown, name = "panel:snapshot") =>
  act(() => { for (const h of [...bus.handlers]) if (h.name === name) h.cb({ payload }); });
const live = (name: string) => bus.handlers.filter(h => h.name === name).length;

const readyCalls = () => emitToM.mock.calls.filter(c => c[1] === "panel:ready");
const visualCalls = () => emitToM.mock.calls.filter(c => c[1] === "panel:visual");
const reports = () => emitToM.mock.calls.filter(c => c[1] === "panel:visual-report").map(c => c[2] as PanelVisualReport);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
/** Resolve-tracking wrapper: `settled` is null until the send resolves. */
function track(p: Promise<VisualSendOutcome>) {
  const box: { settled: VisualSendOutcome | null } = { settled: null };
  void p.then(o => { box.settled = o; });
  return box;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  bus.deferred = false;
  bus.handlers.length = 0;
  bus.unlistens.length = 0;
  bus.resolvers.length = 0;
  listenM.mockClear();
  emitToM.mockClear();
  emitM.mockClear();
});

afterEach(() => { vi.useRealTimers(); });

describe("usePanelSnapshot", () => {
  it("announces panel:ready only after both listeners have resolved", async () => {
    bus.deferred = true;
    renderHook(() => usePanelSnapshot());
    await flush();

    // The listeners do not exist yet — main must not be told to reply.
    expect(listenM).toHaveBeenCalledTimes(2);
    expect(listenM.mock.calls.map(c => c[0]).sort()).toEqual(["panel:snapshot", "panel:visual-ack"]);
    expect(emitToM).toHaveBeenCalledTimes(0);

    act(() => { for (const r of bus.resolvers) r(); });
    await flush();

    expect(emitToM).toHaveBeenCalledTimes(1);
    expect(emitToM.mock.calls[0][0]).toBe("main");
    expect(emitToM.mock.calls[0][1]).toBe("panel:ready");
    expect(emitToM.mock.calls[0][2]).toBeUndefined();
  });

  it("is waiting, not lost, before the first snapshot", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();

    expect(result.current.snapshot).toBeNull();
    expect(result.current.stale).toBe(false);
    expect(result.current.elapsedSeconds).toBe(0);

    act(() => { vi.advanceTimersByTime(60_000); });

    expect(result.current.snapshot).toBeNull();
    expect(result.current.stale).toBe(false);
    expect(result.current.elapsedSeconds).toBe(0);
  });

  it("ignores a payload that is not a v:1 snapshot, then accepts one that is", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();

    deliver({ ...snap({ name: "Wrong version" }), v: 2 });
    expect(result.current.snapshot).toBeNull();

    deliver(null);
    expect(result.current.snapshot).toBeNull();

    deliver(snap({ name: "Standup" }));
    expect(result.current.snapshot?.name).toBe("Standup");
  });

  it("goes stale at exactly STALE_AFTER_MS and recovers on the next snapshot", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();

    deliver(snap());
    expect(result.current.stale).toBe(false);

    act(() => { vi.advanceTimersByTime(9_999); });
    expect(result.current.stale).toBe(false);

    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.stale).toBe(true);

    // No tick in between: the arriving snapshot itself must clear it.
    deliver(snap({ seq: 2 }));
    expect(result.current.stale).toBe(false);
  });

  it("ticks elapsed seconds from startedAt, and shows 0 when there is none", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();

    deliver(snap({ startedAt: new Date(T0 - 5_000).toISOString() }));
    expect(result.current.elapsedSeconds).toBe(5);

    act(() => { vi.advanceTimersByTime(3_000); });
    expect(result.current.elapsedSeconds).toBe(8);

    deliver(snap({ seq: 2, startedAt: null }));
    expect(result.current.elapsedSeconds).toBe(0);
  });

  it("sends stop, and sends only a non-blank note", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();
    emitToM.mockClear();

    act(() => { result.current.sendStop(); });
    expect(emitToM).toHaveBeenCalledTimes(1);
    expect(emitToM).toHaveBeenCalledWith("main", "panel:stop");

    emitToM.mockClear();
    act(() => { result.current.sendNote("  "); });
    expect(emitToM).not.toHaveBeenCalled();

    act(() => { result.current.sendNote(" x "); });
    expect(emitToM).toHaveBeenCalledTimes(1);
    expect(emitToM).toHaveBeenCalledWith("main", "panel:note", { text: "x" });
  });

  // TARGETED at main, not global: the panel must never acquire a camera itself
  // (doing so permanently mutes the mic main holds), so the viewfinder only
  // exists if main is alive — a global emit would fire into nothing.
  it("asks main — and only main — to open the camera", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();
    emitToM.mockClear();
    emitM.mockClear();

    act(() => { result.current.sendCamera(); });
    expect(emitToM).toHaveBeenCalledTimes(1);
    expect(emitToM).toHaveBeenCalledWith("main", "panel:camera");
    expect(emitM).not.toHaveBeenCalled();
  });

  it("asks main — and only main — to make the running meeting Team or Private, only while main shows the choice", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();
    emitToM.mockClear();
    emitM.mockClear();
    act(() => { result.current.pickTeam("private"); });
    expect(emitToM, "no choice before main sends one").not.toHaveBeenCalled();
    deliver(snap({ team: "team" }));
    act(() => { result.current.pickTeam("private"); });
    expect(emitToM).toHaveBeenCalledTimes(1);
    expect(emitToM).toHaveBeenCalledWith("main", "panel:visibility", { visibility: "private" });
    act(() => { result.current.pickTeam("Team" as never); });
    expect(emitToM, "only the two words").toHaveBeenCalledTimes(1);
    deliver(snap({ team: null }));
    act(() => { result.current.pickTeam("team"); });
    expect(emitToM, "no choice once main stops showing it").toHaveBeenCalledTimes(1);
    expect(emitM).not.toHaveBeenCalled();
  });

  // Both TARGETED at main: the ask is main's to forward to the server (the
  // panel never touches audio — a span is two clocks), and the answer lives
  // in main's window, so opening Help there is a request to main, not to Rust.
  it("sends an ask to main — and only main — exactly as given, span or text, and asks main to open Help", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();
    emitToM.mockClear();
    emitM.mockClear();

    const span: PanelAsk = { askId: "a1", mode: "span", t0: T0, t1: T0 + 1500 };
    act(() => { result.current.sendAsk(span); });
    expect(emitToM).toHaveBeenCalledTimes(1);
    expect(emitToM).toHaveBeenCalledWith("main", "panel:ask", span);

    const text: PanelAsk = { askId: "a2", mode: "text", text: "who decided" };
    act(() => { result.current.sendAsk(text); });
    expect(emitToM).toHaveBeenCalledTimes(2);
    expect(emitToM).toHaveBeenLastCalledWith("main", "panel:ask", text);

    emitToM.mockClear();
    act(() => { result.current.sendOpenAssist(); });
    expect(emitToM).toHaveBeenCalledTimes(1);
    expect(emitToM).toHaveBeenCalledWith("main", "panel:open-assist");
    expect(emitM).not.toHaveBeenCalled();
  });

  it("unmount unlistens once and stops the clock", async () => {
    const { result, unmount } = renderHook(() => usePanelSnapshot());
    await flush();

    deliver(snap({ startedAt: new Date(T0 - 5_000).toISOString() }));
    expect(result.current.elapsedSeconds).toBe(5);
    const un = bus.unlistens[0];

    unmount();

    expect(un).toHaveBeenCalledTimes(1);
    expect(bus.unlistens[1]).toHaveBeenCalledTimes(1);
    expect(bus.handlers.length).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    act(() => { vi.advanceTimersByTime(5_000); });
    expect(result.current.elapsedSeconds).toBe(5);
  });

  it("a listen resolving after unmount is unlistened and never announces ready", async () => {
    bus.deferred = true;
    const { unmount } = renderHook(() => usePanelSnapshot());
    await flush();

    unmount();
    act(() => { for (const r of bus.resolvers) r(); });
    await flush();

    expect(bus.unlistens[0]).toHaveBeenCalledTimes(1);
    expect(bus.unlistens[1]).toHaveBeenCalledTimes(1);
    expect(bus.handlers.length).toBe(0);
    expect(readyCalls()).toHaveLength(0);
  });

  it("asks Rust — not main — to show the Capture window", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();
    emitToM.mockClear();
    emitM.mockClear();

    act(() => { result.current.showMain(); });

    // Global emit: Rust listens for it. Main may be gone; this must not
    // depend on main being alive.
    expect(emitM).toHaveBeenCalledTimes(1);
    expect(emitM).toHaveBeenCalledWith("panel:show-main");
    expect(emitToM).not.toHaveBeenCalled();
  });

  it("asks Rust to move the panel to the other display", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();
    emitToM.mockClear();
    emitM.mockClear();

    act(() => { result.current.moveDisplay(); });

    expect(emitM).toHaveBeenCalledTimes(1);
    expect(emitM).toHaveBeenCalledWith("panel:move-display");
    expect(emitToM).not.toHaveBeenCalled();
  });

  it("asks Rust — not main — for the keyboard", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await flush();
    emitToM.mockClear();
    emitM.mockClear();

    act(() => { result.current.takeKeyboard(); });

    // Global emit, no payload: Rust's listen_any activates the panel on
    // Windows. Main has no part in it.
    expect(emitM).toHaveBeenCalledTimes(1);
    expect(emitM.mock.calls[0]).toEqual(["panel:keyboard"]);
    expect(emitToM).not.toHaveBeenCalled();
  });

  it("under StrictMode leaves exactly one live listener and one ready", async () => {
    const { result } = renderHook(() => usePanelSnapshot(), { wrapper: React.StrictMode });
    await flush();

    expect(listenM.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(live("panel:snapshot")).toBe(1);
    expect(live("panel:visual-ack")).toBe(1);
    expect(readyCalls()).toHaveLength(1);

    deliver(snap({ name: "Sync" }));
    expect(result.current.snapshot?.name).toBe("Sync");
  });

  describe("sendVisual — a photo to main over the bridge, acknowledged", () => {
    it("emits panel:visual with the ORIGINAL bytes as base64 and their size, resolves ok on main's ack, and reports the measurement", async () => {
      const { result } = renderHook(() => usePanelSnapshot());
      await flush();
      emitToM.mockClear();

      let box!: ReturnType<typeof track>;
      act(() => { box = track(result.current.sendVisual(PNG, "image/png", "file")); });
      await flush();
      expect(visualCalls()).toHaveLength(1);
      const [target, , payload] = visualCalls()[0] as [string, string, Record<string, unknown>];
      expect(target).toBe("main");
      expect(payload).toEqual({ v: 1, id: expect.any(String), mime: "image/png", source: "file", size: 4, data: bytesToBase64(PNG) });
      expect(box.settled).toBeNull();
      expect(reports()).toHaveLength(0);

      act(() => { vi.advanceTimersByTime(300); });
      deliver({ id: payload.id, ok: true }, "panel:visual-ack");
      await flush();
      expect(box.settled).toBe("ok");
      expect(reports()).toEqual([
        { id: payload.id, size: 4, wire: 8, encodeMs: expect.any(Number), emitMs: expect.any(Number), outcome: "acked", roundTripMs: 300 },
      ]);
      expect(emitToM.mock.calls.filter(c => c[1] === "panel:visual-report")[0][0]).toBe("main");
      expect(vi.getTimerCount()).toBe(1);   // only the clock is left
    });

    it("main refusing (the meeting is over) resolves refused, and is reported as such", async () => {
      const { result } = renderHook(() => usePanelSnapshot());
      await flush();
      let box!: ReturnType<typeof track>;
      act(() => { box = track(result.current.sendVisual(PNG, "image/png", "paste")); });
      await flush();
      const id = (visualCalls()[0][2] as { id: string }).id;
      deliver({ id, ok: false, reason: "refused" }, "panel:visual-ack");
      await flush();
      expect(box.settled).toBe("refused");
      expect(reports()[0]).toMatchObject({ id, outcome: "refused" });
    });

    it("no ack within VISUAL_ACK_TIMEOUT_MS resolves noAck and reports no_ack with the size; the ack arriving later is reported as acked_late, once", async () => {
      const { result } = renderHook(() => usePanelSnapshot());
      await flush();
      let box!: ReturnType<typeof track>;
      act(() => { box = track(result.current.sendVisual(PNG, "image/png", "paste")); });
      await flush();
      const id = (visualCalls()[0][2] as { id: string }).id;

      act(() => { vi.advanceTimersByTime(VISUAL_ACK_TIMEOUT_MS - 1); });
      await flush();
      expect(box.settled).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      await flush();
      expect(box.settled).toBe("noAck");
      expect(reports()).toEqual([expect.objectContaining({ id, size: 4, wire: 8, outcome: "no_ack", roundTripMs: VISUAL_ACK_TIMEOUT_MS })]);

      act(() => { vi.advanceTimersByTime(2_000); });
      deliver({ id, ok: true }, "panel:visual-ack");
      deliver({ id, ok: true }, "panel:visual-ack");
      await flush();
      expect(reports()).toHaveLength(2);
      expect(reports()[1]).toMatchObject({ id, outcome: "acked_late", roundTripMs: VISUAL_ACK_TIMEOUT_MS + 2_000 });
      expect(box.settled).toBe("noAck");
    });

    it("emitTo rejecting — Rust refused the payload — resolves emitFailed and reports emit_failed with the size and the error text", async () => {
      emitToM.mockImplementationOnce(async () => { throw new Error("payload too large for IPC"); });
      const { result } = renderHook(() => usePanelSnapshot());
      await flush();
      emitToM.mockClear();
      emitToM.mockImplementationOnce(async () => { throw new Error("payload too large for IPC"); });

      let box!: ReturnType<typeof track>;
      act(() => { box = track(result.current.sendVisual(PNG, "image/png", "file")); });
      await flush();
      expect(visualCalls()).toHaveLength(1);
      expect(box.settled).toBe("emitFailed");
      expect(reports()).toEqual([
        expect.objectContaining({ size: 4, wire: 8, outcome: "emit_failed", error: "Error: payload too large for IPC" }),
      ]);
      expect(vi.getTimerCount()).toBe(1);   // no ack timer was armed
    });

    it("over PANEL_VISUAL_MAX_BYTES: refused in the panel, nothing big is emitted, and the trace still gets the size", async () => {
      const { result } = renderHook(() => usePanelSnapshot());
      await flush();
      emitToM.mockClear();
      const huge = new Uint8Array(PANEL_VISUAL_MAX_BYTES + 1);
      let box!: ReturnType<typeof track>;
      act(() => { box = track(result.current.sendVisual(huge, "image/jpeg", "file")); });
      await flush();
      expect(box.settled).toBe("tooLarge");
      expect(visualCalls()).toHaveLength(0);
      expect(reports()).toEqual([expect.objectContaining({ size: PANEL_VISUAL_MAX_BYTES + 1, wire: 0, outcome: "too_large" })]);

      // At the cap it goes.
      emitToM.mockClear();
      act(() => { void result.current.sendVisual(new Uint8Array(PANEL_VISUAL_MAX_BYTES), "image/jpeg", "file"); });
      await flush();
      expect(visualCalls()).toHaveLength(1);
    });

    it("an ack for an id the panel never sent is ignored", async () => {
      const { result } = renderHook(() => usePanelSnapshot());
      await flush();
      emitToM.mockClear();
      deliver({ id: "stranger", ok: true }, "panel:visual-ack");
      deliver(null, "panel:visual-ack");
      await flush();
      expect(reports()).toHaveLength(0);
      expect(result.current.snapshot).toBeNull();
    });

    it("remembers at most VISUAL_LATE_ACKS_MAX timed-out sends for a late ack; older ones are forgotten", async () => {
      const { result } = renderHook(() => usePanelSnapshot());
      await flush();
      const ids: string[] = [];
      for (let i = 0; i < VISUAL_LATE_ACKS_MAX + 1; i += 1) {
        act(() => { void result.current.sendVisual(PNG, "image/png", "paste"); });
        await flush();
        ids.push((visualCalls()[i][2] as { id: string }).id);
      }
      act(() => { vi.advanceTimersByTime(VISUAL_ACK_TIMEOUT_MS); });
      await flush();
      expect(reports().filter(r => r.outcome === "no_ack")).toHaveLength(VISUAL_LATE_ACKS_MAX + 1);

      deliver({ id: ids[0], ok: true }, "panel:visual-ack");            // the oldest: forgotten
      deliver({ id: ids[ids.length - 1], ok: true }, "panel:visual-ack"); // the newest: on record
      await flush();
      const late = reports().filter(r => r.outcome === "acked_late");
      expect(late).toHaveLength(1);
      expect(late[0].id).toBe(ids[ids.length - 1]);
    });

    it("unmount disarms every pending ack timer", async () => {
      const { result, unmount } = renderHook(() => usePanelSnapshot());
      await flush();
      act(() => {
        void result.current.sendVisual(PNG, "image/png", "file");
        void result.current.sendVisual(PNG, "image/png", "paste");
      });
      await flush();
      expect(vi.getTimerCount()).toBe(3);   // clock + two acks
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
