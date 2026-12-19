// @vitest-environment jsdom
// usePanelBridge is MAIN's side of the panel wire: it owns the snapshot
// scheduler, the six `panel:*` listeners, and the show/hide of the floating
// window. The throttle/heartbeat/projection logic itself is panelBridge.ts's
// (covered in tests/unit/lib/panelBridge.test.ts) — what is tested here is the
// wiring: that a snapshot reaches the panel on mount even when the panel's
// `panel:ready` was lost to a reload, that nothing is emitted after unmount,
// and that a StrictMode remount does not leave the app with a dead scheduler.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import React from "react";

type Listener = (e: { payload: unknown }) => void;

const bridge = vi.hoisted(() => {
  const handlers: Record<string, (e: { payload: unknown }) => void> = {};
  const unlistens: Array<() => void> = [];
  const pending: Array<() => void> = [];
  /** When `deferred`, each listen() returns a promise that only settles once
   *  the test drains `pending` — that is how "main reloaded / unmounted before
   *  the listeners were live" is reproduced deterministically. */
  const cfg = { deferred: false };
  const reset = () => {
    for (const k of Object.keys(handlers)) delete handlers[k];
    unlistens.length = 0;
    pending.length = 0;
    cfg.deferred = false;
  };
  return { handlers, unlistens, pending, cfg, reset };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, handler: Listener) => {
    bridge.handlers[name] = handler;
    const un = vi.fn();
    bridge.unlistens.push(un);
    return bridge.cfg.deferred
      ? new Promise<() => void>((resolve) => bridge.pending.push(() => resolve(un)))
      : Promise.resolve(un);
  }),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));

import { listen, emitTo } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { usePanelBridge } from "@/modules/capture/hooks/usePanelBridge";
import type { VisualSource } from "@/modules/capture/lib/panelBridge";
import {
  PANEL_VISUAL_MAX_BYTES, encodeVisual,
  type PanelLine, type PanelSnapshot, type PanelVisualAck, type SnapshotInputs,
} from "@/modules/capture/lib/panelBridge";

const listenM = vi.mocked(listen);
const emitM = vi.mocked(emitTo);
const invokeM = vi.mocked(invoke);

function baseInputs(overrides: Partial<SnapshotInputs> = {}): SnapshotInputs {
  return {
    state: "disconnected",
    sawLive: false,
    captionsPhase: "live",
    legStatus: { you: null, them: null },
    degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false,
    dual: false,
    startedAt: null,
    name: "",
    folderSeed: "capture",
    eventId: null,
    source: { text: "", isFinal: true },
    history: [],
    notes: [],
    visuals: [],
    assistEnabled: false,
    assists: [],
    ...overrides,
  };
}

interface Props {
  inputs: SnapshotInputs;
  handlers: Parameters<typeof usePanelBridge>[1];
}

const makeHandlers = () => ({
  onStop: vi.fn(), onNote: vi.fn(), onCamera: vi.fn(), onScreenshot: vi.fn(), onOpenImages: vi.fn(),
  onVisual: vi.fn((_b: Uint8Array, _m: string, _s: VisualSource) => true),
  onAsk: vi.fn(), onOpenAssist: vi.fn(), onHide: vi.fn(), onOpenInAssistant: vi.fn(),
  onTrace: vi.fn(),
});
const LISTENERS = ["panel:ask", "panel:camera", "panel:hide", "panel:note", "panel:open-assist", "panel:open-images", "panel:open-in-assistant", "panel:ready", "panel:screenshot", "panel:stop", "panel:visibility", "panel:visual", "panel:visual-report"];

function mount(props: Partial<Props> = {}, opts: { wrapper?: React.ComponentType<{ children: React.ReactNode }> } = {}) {
  const initialProps: Props = { inputs: baseInputs(), handlers: makeHandlers(), ...props };
  return renderHook((p: Props) => usePanelBridge(p.inputs, p.handlers), { initialProps, ...opts });
}

/** Drain the microtask queue (the listen() promise chain) inside act. */
async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => {});
}

async function resolveListens() {
  await act(async () => {
    for (const r of bridge.pending) r();
    bridge.pending.length = 0;
  });
  await settle();
}

async function advance(ms: number) {
  await act(async () => { vi.advanceTimersByTime(ms); });
}

// Snapshots only: acks ride the same emitTo mock under their own event name.
const snapCalls = () => emitM.mock.calls.filter((c) => c[1] === "panel:snapshot");
const snapAt = (i: number) => snapCalls()[i][2] as PanelSnapshot;
const lastSnap = () => snapAt(snapCalls().length - 1);
const acks = () => emitM.mock.calls.filter((c) => c[1] === "panel:visual-ack").map((c) => [c[0], c[2]] as [string, PanelVisualAck]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const visualPayload = (over: Record<string, unknown> = {}) =>
  ({ ...encodeVisual({ id: "p1", bytes: PNG, mime: "image/png", source: "paste" }), ...over });
const line = (text: string, ts: number): PanelLine => ({ kind: "source", text, ts });

beforeEach(() => {
  vi.useFakeTimers();
  bridge.reset();
  listenM.mockClear();
  emitM.mockClear();
  invokeM.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe("usePanelBridge", () => {
  it("1. registers every panel listener and emits nothing until they are live", async () => {
    bridge.cfg.deferred = true;
    mount();
    await settle();

    expect(listenM).toHaveBeenCalledTimes(LISTENERS.length);
    expect(listenM.mock.calls.map((c) => c[0]).sort()).toEqual(LISTENERS);
    expect(emitM).not.toHaveBeenCalled();

    await resolveListens();

    expect(emitM).toHaveBeenCalledTimes(1);
    expect(emitM.mock.calls[0][0]).toBe("panel");
    expect(emitM.mock.calls[0][1]).toBe("panel:snapshot");
    const snap = snapAt(0);
    expect(snap.v).toBe(1);
    expect(snap.seq).toBe(1);
    expect(snap.phase).toBe("idle");
    expect(typeof snap.origin).toBe("string");
    expect(snap.origin.length).toBeGreaterThan(0);
  });

  it("2. throttles pushes into one emit per 250 ms window, carrying the latest state", async () => {
    const { rerender } = mount();
    await settle();
    expect(emitM).toHaveBeenCalledTimes(1);

    const one = line("one", 1);
    await act(async () => {
      rerender({ inputs: baseInputs({ history: [one] }), handlers: makeHandlers() });
    });
    await advance(249);
    expect(emitM).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(emitM).toHaveBeenCalledTimes(2);
    expect(lastSnap().tail).toEqual([one]);

    // Three rerenders inside one window coalesce into a single emit.
    const last = line("c", 4);
    await act(async () => {
      rerender({ inputs: baseInputs({ history: [line("a", 2)] }), handlers: makeHandlers() });
    });
    await advance(40);
    await act(async () => {
      rerender({ inputs: baseInputs({ history: [line("b", 3)] }), handlers: makeHandlers() });
    });
    await advance(40);
    await act(async () => {
      rerender({ inputs: baseInputs({ history: [last] }), handlers: makeHandlers() });
    });
    await advance(300);

    expect(emitM).toHaveBeenCalledTimes(3);
    expect(lastSnap().tail).toEqual([last]);
  });

  it("3. panel:ready flushes immediately with the next seq", async () => {
    mount();
    await settle();
    expect(emitM).toHaveBeenCalledTimes(1);
    const before = lastSnap().seq;

    await act(async () => { bridge.handlers["panel:ready"]({ payload: null }); });

    expect(emitM).toHaveBeenCalledTimes(2);
    expect(lastSnap().seq).toBe(before + 1);
  });

  it("4. forwards panel:stop, panel:camera and well-formed panel:note only", async () => {
    const handlers = makeHandlers();
    mount({ handlers });
    await settle();

    await act(async () => { bridge.handlers["panel:stop"]({ payload: null }); });
    expect(handlers.onStop).toHaveBeenCalledTimes(1);

    await act(async () => { bridge.handlers["panel:note"]({ payload: { text: "x" } }); });
    expect(handlers.onNote).toHaveBeenCalledWith("x");
    expect(handlers.onNote).toHaveBeenCalledTimes(1);

    handlers.onNote.mockClear();
    await act(async () => {
      bridge.handlers["panel:note"]({ payload: { text: 42 } });
      bridge.handlers["panel:note"]({ payload: null });
      bridge.handlers["panel:note"]({ payload: "x" });
    });
    expect(handlers.onNote).not.toHaveBeenCalled();

    // The panel's camera button. It carries nothing: the payload is the
    // request, and MAIN opens its own viewfinder (the panel must never
    // acquire a camera — it mutes main's microphone).
    await act(async () => { bridge.handlers["panel:camera"]({ payload: null }); });
    expect(handlers.onCamera).toHaveBeenCalledTimes(1);
  });

  // The panel's Screenshot button. Like the camera's it carries nothing: main
  // calls Rust's screenshot_take with origin "panel".
  it("4c. forwards panel:screenshot to onScreenshot, whatever rides on it", async () => {
    const handlers = makeHandlers();
    mount({ handlers });
    await settle();
    await act(async () => {
      bridge.handlers["panel:screenshot"]({ payload: null });
      bridge.handlers["panel:screenshot"]({ payload: { origin: "main" } });
    });
    expect(handlers.onScreenshot).toHaveBeenCalledTimes(2);
    expect(handlers.onScreenshot.mock.calls).toEqual([[], []]);
    expect(handlers.onCamera).not.toHaveBeenCalled();
  });

  // The panel's "All N images": main opens its larger view (the panel reads no
  // file). Nothing rides on it.
  it("4d. forwards panel:open-images to onOpenImages", async () => {
    const handlers = makeHandlers();
    mount({ handlers });
    await settle();
    await act(async () => { bridge.handlers["panel:open-images"]({ payload: null }); });
    expect(handlers.onOpenImages.mock.calls).toEqual([[]]);
    expect(handlers.onScreenshot).not.toHaveBeenCalled();
  });

  // MEE-236. The ask is decoded HERE (panelBridge.decodePanelAsk) so the
  // Activity's handler only ever sees one of the two shapes; junk from the
  // other webview reaches nothing. `panel:open-assist` carries nothing, like
  // the camera button: the payload is the request.
  it("4b. forwards a well-formed panel:ask as the decoded ask, drops a malformed one, and forwards panel:open-assist", async () => {
    const handlers = makeHandlers();
    mount({ handlers });
    await settle();

    const ID = "3f2b1c4d-9a8e-4f00-b1c2-0d1e2f3a4b5c";
    await act(async () => {
      bridge.handlers["panel:ask"]({ payload: { askId: ID, mode: "span", t0: 1_700_000_000_000, t1: 1_700_000_004_000, junk: true } });
    });
    expect(handlers.onAsk).toHaveBeenCalledTimes(1);
    expect(handlers.onAsk).toHaveBeenCalledWith({ askId: ID, mode: "span", t0: 1_700_000_000_000, t1: 1_700_000_004_000 });

    await act(async () => {
      bridge.handlers["panel:ask"]({ payload: { askId: ID, mode: "text", text: " Which bulb? " } });
    });
    expect(handlers.onAsk).toHaveBeenCalledTimes(2);
    expect(handlers.onAsk).toHaveBeenLastCalledWith({ askId: ID, mode: "text", text: "Which bulb?" });

    handlers.onAsk.mockClear();
    await act(async () => {
      bridge.handlers["panel:ask"]({ payload: null });
      bridge.handlers["panel:ask"]({ payload: { askId: ID, mode: "span", t0: 10, t1: 9 } });
      bridge.handlers["panel:ask"]({ payload: { askId: "bad id", mode: "text", text: "q" } });
      bridge.handlers["panel:ask"]({ payload: { askId: ID, mode: "text", text: "   " } });
      bridge.handlers["panel:ask"]({ payload: { askId: ID, text: "q" } });
    });
    expect(handlers.onAsk).not.toHaveBeenCalled();

    await act(async () => { bridge.handlers["panel:open-assist"]({ payload: null }); });
    expect(handlers.onOpenAssist).toHaveBeenCalledTimes(1);

    await act(async () => { bridge.handlers["panel:hide"]({ payload: null }); });
    expect(handlers.onHide).toHaveBeenCalledTimes(1);
  });

  // "Open in…": the panel names a key and nothing else; main reads it strictly (assistantLink.decodeOpenInAssistant)
  // and builds the message itself, so a text riding on the event never reaches the handler. The bridge's trace sink
  // (`onTrace`, which carries panel_visual lines) gets nothing for it: Rust's own lines are the record.
  it("4e. forwards panel:open-in-assistant as one known key, drops a malformed one, and writes no trace line", async () => {
    const handlers = makeHandlers();
    mount({ handlers });
    await settle();
    await act(async () => {
      bridge.handlers["panel:open-in-assistant"]({ payload: { app: "cowork" } });
      bridge.handlers["panel:open-in-assistant"]({ payload: { app: "codex", text: "zqxmerke" } });
    });
    expect(handlers.onOpenInAssistant.mock.calls).toEqual([["cowork"], ["codex"]]);
    handlers.onOpenInAssistant.mockClear();
    await act(async () => {
      for (const payload of [null, "cowork", { app: "Cowork" }, { app: "chatgpt" }, { app: 1 }, {}])
        bridge.handlers["panel:open-in-assistant"]({ payload });
    });
    expect(handlers.onOpenInAssistant).not.toHaveBeenCalled();
    expect(handlers.onOpenAssist).not.toHaveBeenCalled();
    expect(handlers.onTrace).not.toHaveBeenCalled();
  });

  it("5. shows/hides the panel on visibility TRANSITIONS only", async () => {
    const a = mount({ inputs: baseInputs({ state: "disconnected" }) });
    await settle();
    expect(invokeM).not.toHaveBeenCalled();
    await act(async () => {
      a.rerender({ inputs: baseInputs({ state: "connecting" }), handlers: makeHandlers() });
    });
    expect(invokeM).toHaveBeenCalledTimes(1);
    expect(invokeM).toHaveBeenCalledWith("panel_show");
    a.unmount();

    invokeM.mockClear();
    const b = mount({ inputs: baseInputs({ state: "live", sawLive: true }) });
    await settle();
    expect(invokeM).not.toHaveBeenCalled();
    await act(async () => {
      b.rerender({ inputs: baseInputs({ state: "disconnected" }), handlers: makeHandlers() });
    });
    expect(invokeM).toHaveBeenCalledTimes(1);
    expect(invokeM).toHaveBeenCalledWith("panel_hide");
    b.unmount();

    // No transition: same state on rerender, and a mount that starts shown.
    invokeM.mockClear();
    const c = mount({ inputs: baseInputs({ state: "disconnected" }) });
    await settle();
    await act(async () => {
      c.rerender({ inputs: baseInputs({ state: "disconnected", name: "n" }), handlers: makeHandlers() });
    });
    expect(invokeM).not.toHaveBeenCalled();
    c.unmount();

    invokeM.mockClear();
    mount({ inputs: baseInputs({ state: "connecting" }) });
    await settle();
    expect(invokeM).not.toHaveBeenCalled();
  });

  it("6. unmount unlistens, cancels the heartbeat, and undoes late-resolving listens", async () => {
    const a = mount();
    await settle();
    expect(emitM).toHaveBeenCalledTimes(1);
    const unsA = [...bridge.unlistens];
    expect(unsA).toHaveLength(LISTENERS.length);

    a.unmount();
    for (const un of unsA) expect(un).toHaveBeenCalledTimes(1);
    await advance(60_000);
    expect(emitM).toHaveBeenCalledTimes(1);

    // Listens that only resolve AFTER unmount must still be undone, and must
    // not produce the emit-on-mount flush.
    bridge.reset();
    emitM.mockClear();
    bridge.cfg.deferred = true;
    const b = mount();
    await settle();
    b.unmount();
    await resolveListens();

    const unsB = [...bridge.unlistens];
    expect(unsB).toHaveLength(LISTENERS.length);
    for (const un of unsB) expect(un).toHaveBeenCalledTimes(1);
    expect(emitM).not.toHaveBeenCalled();
    await advance(60_000);
    expect(emitM).not.toHaveBeenCalled();
  });

  it("7. survives a StrictMode mount/unmount/remount with a live scheduler", async () => {
    const { rerender } = mount({}, { wrapper: React.StrictMode });
    await settle();
    expect(emitM.mock.calls.length).toBeGreaterThan(0);
    const before = emitM.mock.calls.length;

    await act(async () => {
      rerender({ inputs: baseInputs({ history: [line("after remount", 9)] }), handlers: makeHandlers() });
    });
    await advance(250);

    expect(emitM.mock.calls.length).toBeGreaterThan(before);
    expect(lastSnap().tail).toEqual([line("after remount", 9)]);
  });

  it("8. reads the handlers live, without re-registering the listeners", async () => {
    const first = makeHandlers();
    const { rerender } = mount({ handlers: first });
    await settle();
    expect(listenM).toHaveBeenCalledTimes(LISTENERS.length);

    const second = makeHandlers();
    await act(async () => { rerender({ inputs: baseInputs(), handlers: second }); });
    await act(async () => { bridge.handlers["panel:stop"]({ payload: null }); });

    expect(second.onStop).toHaveBeenCalledTimes(1);
    expect(first.onStop).not.toHaveBeenCalled();
    expect(listenM).toHaveBeenCalledTimes(LISTENERS.length);
  });

  it("9. a change to notes ALONE pushes a fresh snapshot carrying them", async () => {
    // Every other input keeps its identity across the rerender, so the only
    // thing that can trigger the push effect is `inputs.notes` being a dep.
    const stable = baseInputs();
    const handlers = makeHandlers();
    const { rerender } = mount({ inputs: stable, handlers });
    await settle();
    expect(emitM).toHaveBeenCalledTimes(1);
    expect(lastSnap().notes).toEqual([]);

    const at = new Date(1_700_000_000_000);
    await act(async () => {
      rerender({ inputs: { ...stable, notes: [{ id: "n1", at, text: "first" }] }, handlers });
    });
    await advance(250);

    expect(emitM).toHaveBeenCalledTimes(2);
    expect(lastSnap().notes).toEqual([{ id: "n1", at: at.toISOString(), text: "first" }]);
  });

  it("10. a change to visuals ALONE pushes a fresh snapshot carrying them", async () => {
    const stable = baseInputs();
    const handlers = makeHandlers();
    const { rerender } = mount({ inputs: stable, handlers });
    await settle();
    expect(snapCalls()).toHaveLength(1);
    expect(lastSnap().visuals).toEqual([]);

    const takenAt = new Date(1_700_000_000_000);
    await act(async () => {
      rerender({ inputs: { ...stable, visuals: [{ id: "v1", file: "photo_01.png", takenAt, source: "paste", status: "pending" }] }, handlers });
    });
    await advance(250);

    expect(snapCalls()).toHaveLength(2);
    expect(lastSnap().visuals).toEqual([{ id: "v1", file: "photo_01.png", at: takenAt.toISOString(), source: "paste", status: "pending" }]);
  });

  // MEE-227. Its own test because a MISSING dep here is invisible: the 5 s
  // heartbeat re-emits the snapshot anyway, so the panel's dot would simply
  // lag by up to a heartbeat under a fully green suite. Only advancing the
  // throttle window alone (250 ms, far short of HEARTBEAT_MS) can tell the
  // dep from the heartbeat.
  it("12. a change to micMuted ALONE pushes a fresh snapshot carrying it", async () => {
    const stable = baseInputs();
    const handlers = makeHandlers();
    const { rerender } = mount({ inputs: stable, handlers });
    await settle();
    expect(snapCalls()).toHaveLength(1);
    expect(lastSnap().micMuted).toBe(false);

    await act(async () => {
      rerender({ inputs: { ...stable, micMuted: true }, handlers });
    });
    await advance(250);

    expect(snapCalls()).toHaveLength(2);
    expect(lastSnap().micMuted).toBe(true);
  });

  // MEE-236, the same dep guard as 9/10/12: only the 250 ms throttle window
  // — never the 5 s heartbeat — can tell a missing dep from a slow one.
  it("12b. a change to assists ALONE, and to assistEnabled ALONE, each pushes a fresh snapshot carrying it", async () => {
    const stable = baseInputs();
    const handlers = makeHandlers();
    const { rerender } = mount({ inputs: stable, handlers });
    await settle();
    expect(snapCalls()).toHaveLength(1);
    expect(lastSnap().assists).toEqual([]);
    expect(lastSnap().assistEnabled).toBe(false);

    await act(async () => {
      rerender({ inputs: { ...stable, assists: [{ askId: "ask-1", status: "looking", ts: 1_700_000_000, answer: "never on the wire" }] }, handlers });
    });
    await advance(250);
    expect(snapCalls()).toHaveLength(2);
    expect(lastSnap().assists).toEqual([{ askId: "ask-1", status: "looking", ts: 1_700_000_000 }]);
    expect(JSON.stringify(lastSnap())).not.toContain("never on the wire");

    await act(async () => {
      rerender({ inputs: { ...stable, assistEnabled: true }, handlers });
    });
    await advance(250);
    expect(snapCalls()).toHaveLength(3);
    expect(lastSnap().assistEnabled).toBe(true);
  });

  it("12c. a change to the offered assistants ALONE pushes a fresh snapshot carrying them", async () => {
    const stable = baseInputs({ state: "live", sawLive: true });
    const handlers = makeHandlers();
    const { rerender } = mount({ inputs: stable, handlers });
    await settle();
    expect(snapCalls()).toHaveLength(1);
    expect(lastSnap().assistants).toEqual([]);
    await act(async () => { rerender({ inputs: { ...stable, assistants: ["claude", "cowork"] }, handlers }); });
    await advance(250);
    expect(snapCalls()).toHaveLength(2);
    expect(lastSnap().assistants).toEqual(["claude", "cowork"]);
  });

  it("12d. a change to main's chosen assistant or to the sheet's entries ALONE pushes a fresh snapshot carrying them", async () => {
    const stable = baseInputs({ state: "live", sawLive: true });
    const handlers = makeHandlers();
    const { rerender } = mount({ inputs: stable, handlers });
    await settle();
    expect(snapCalls()).toHaveLength(1);
    expect(lastSnap().assistantChosen).toBeNull();
    expect(lastSnap().sheet).toBeNull();
    await act(async () => { rerender({ inputs: { ...stable, assistantChosen: "cowork" }, handlers }); });
    await advance(250);
    expect(snapCalls()).toHaveLength(2);
    expect(lastSnap().assistantChosen).toBe("cowork");
    const sheet = [{
      source: "assistant" as const, key: "assistant:0", at: new Date(2026, 11, 17, 10, 14).getTime(), precision: "minute" as const,
      name: "Claude", heading: "Price agreed", text: "Fjordlys pays.", refs: null,
    }];
    await act(async () => { rerender({ inputs: { ...stable, assistantChosen: "cowork", sheet }, handlers }); });
    await advance(250);
    expect(snapCalls()).toHaveLength(3);
    expect(lastSnap().sheet).toEqual(sheet);
    expect(lastSnap()).not.toHaveProperty("assistantNotes");
  });

  it("11. panel:visual — the ORIGINAL bytes reach onVisual, the panel gets an ack with the verdict, and the trace names the size", async () => {
    const handlers = makeHandlers();
    mount({ handlers });
    await settle();

    await act(async () => { bridge.handlers["panel:visual"]({ payload: visualPayload() }); });
    expect(handlers.onVisual).toHaveBeenCalledTimes(1);
    const [bytes, mime, source] = handlers.onVisual.mock.calls[0];
    expect(Array.from(bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(mime).toBe("image/png");
    expect(source).toBe("paste");
    expect(acks()).toEqual([["panel", { id: "p1", ok: true }]]);
    const received = handlers.onTrace.mock.calls.filter((c) => c[0] === "panel_visual");
    expect(received).toHaveLength(1);
    expect(received[0][1]).toMatchObject({ at: "received", id: "p1", source: "paste", mime: "image/png", bytes: 4, wire: 8, accepted: true });
    expect(typeof (received[0][1] as { decodeMs: unknown }).decodeMs).toBe("number");

    // addImage refusing (the meeting is over) is an ack, not silence.
    handlers.onVisual.mockReturnValueOnce(false);
    await act(async () => { bridge.handlers["panel:visual"]({ payload: visualPayload({ id: "p2" }) }); });
    expect(acks()[1]).toEqual(["panel", { id: "p2", ok: false, reason: "refused" }]);
    expect(handlers.onTrace.mock.calls.filter((c) => c[0] === "panel_visual")[1][1]).toMatchObject({ at: "received", id: "p2", accepted: false });
  });

  it("12. a malformed or oversized panel:visual never reaches onVisual; the panel is told when it can be, and the trace says why", async () => {
    const handlers = makeHandlers();
    mount({ handlers });
    await settle();

    await act(async () => {
      bridge.handlers["panel:visual"]({ payload: visualPayload({ source: "camera" }) });
      bridge.handlers["panel:visual"]({ payload: null });
      bridge.handlers["panel:visual"]({ payload: visualPayload({ id: "p3", size: PANEL_VISUAL_MAX_BYTES + 1 }) });
      bridge.handlers["panel:visual"]({ payload: visualPayload({ id: "p4", size: 5 }) });
    });
    expect(handlers.onVisual).not.toHaveBeenCalled();
    // An ack needs an id to answer to; the null payload has none.
    expect(acks()).toEqual([
      ["panel", { id: "p1", ok: false, reason: "malformed" }],
      ["panel", { id: "p3", ok: false, reason: "too_large" }],
      ["panel", { id: "p4", ok: false, reason: "malformed" }],
    ]);
    const rejected = handlers.onTrace.mock.calls.filter((c) => c[0] === "panel_visual").map((c) => c[1]);
    expect(rejected).toEqual([
      expect.objectContaining({ at: "rejected", reason: "shape", id: "p1", size: 4 }),
      expect.objectContaining({ at: "rejected", reason: "shape", id: null, size: null }),
      expect.objectContaining({ at: "rejected", reason: "too_large", id: "p3", size: PANEL_VISUAL_MAX_BYTES + 1 }),
      expect.objectContaining({ at: "rejected", reason: "corrupt", id: "p4", size: 5 }),
    ]);
  });

  it("13. panel:visual-report — the panel's own measurement lands in the trace with exactly its fields; junk does not", async () => {
    const handlers = makeHandlers();
    mount({ handlers });
    await settle();

    await act(async () => {
      bridge.handlers["panel:visual-report"]({ payload: { id: "p1", size: 12_900_000, wire: 17_200_000, encodeMs: 40, emitMs: 600, outcome: "acked", roundTripMs: 950, token: "leak" } });
      bridge.handlers["panel:visual-report"]({ payload: { id: "p1", outcome: "acked" } });
      bridge.handlers["panel:visual-report"]({ payload: "acked" });
    });
    const reports = handlers.onTrace.mock.calls.filter((c) => c[0] === "panel_visual").map((c) => c[1]);
    expect(reports).toEqual([
      { at: "report", id: "p1", size: 12_900_000, wire: 17_200_000, encodeMs: 40, emitMs: 600, outcome: "acked", roundTripMs: 950 },
    ]);
    expect(JSON.stringify(reports)).not.toContain("leak");
  });

  it("14. onVisual throwing is still an ack and a trace line — never a silent 10 s wait misread as a bridge failure", async () => {
    const handlers = makeHandlers();
    handlers.onVisual.mockImplementationOnce(() => { throw new TypeError("boom"); });
    mount({ handlers });
    await settle();

    await act(async () => { bridge.handlers["panel:visual"]({ payload: visualPayload({ id: "p5" }) }); });
    expect(acks()).toEqual([["panel", { id: "p5", ok: false, reason: "refused" }]]);
    const line = handlers.onTrace.mock.calls.filter((c) => c[0] === "panel_visual")[0][1];
    expect(line).toMatchObject({ at: "received", id: "p5", bytes: 4, accepted: false, error: "TypeError" });
    expect(JSON.stringify(line)).not.toContain("boom");
  });
});
