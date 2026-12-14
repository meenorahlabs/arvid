// @vitest-environment jsdom
// The camera hook (MEE-226 step 4) — MAIN's side of a photo taken from the
// panel's button. The shapes it stands on (constraints, device choice, the
// commit rule) are cameraCapture.ts's and are tested next door; what is tested
// HERE is everything that only exists because the camera lives in main and the
// button lives in the panel:
//
//   * main is PRESENTED before the camera is touched, and put back afterwards
//     ONLY when a user's Cancel (Done) ended the shot and `main_present`
//     answered exactly `false`. Every other close — the meeting ending, Rust
//     hiding main, unmount — must leave main alone: Rust shows main for the
//     end-of-meeting recap, and hiding it then buries a dialog in an invisible
//     window, the MEE-212 force-quit shape.
//   * the green light never outlives the viewfinder: a stream that resolves
//     after a cancel (StrictMode's double mount, a TCC dialog answered late)
//     is stopped on arrival.
//   * the remembered camera survives an absence (Continuity) — a fallback
//     never writes localStorage, and only an explicit pick does.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import React from "react";

const bridge = vi.hoisted(() => {
  const handlers: Record<string, (e: { payload: unknown }) => void> = {};
  const unlistens: Array<ReturnType<typeof vi.fn>> = [];
  /** What the Rust `main_present` answers. `value` is deliberately `unknown`:
   *  the repo's Activity-level invoke mock resolves `undefined`, and that must
   *  read as "main was visible", never as "hide it again". */
  const present: { value: unknown; reject: boolean } = { value: true, reject: false };
  const reset = (): void => {
    for (const k of Object.keys(handlers)) delete handlers[k];
    unlistens.length = 0;
    present.value = true;
    present.reject = false;
  };
  return { handlers, unlistens, present, reset };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, handler: (e: { payload: unknown }) => void) => {
    bridge.handlers[name] = handler;
    const un = vi.fn();
    bridge.unlistens.push(un);
    return Promise.resolve(un);
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd !== "main_present") return undefined;
    if (bridge.present.reject) throw new Error("ipc lost");
    return bridge.present.value;
  }),
}));

import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { CAMERA_DEVICE_KEY, CAMERA_IDEAL_WIDTH, type CameraDeps } from "@/modules/capture/lib/cameraCapture";
import { SETTLE_CAP_MS } from "@/modules/capture/lib/visualContext";
import { useCamera, type CameraValue } from "@/modules/capture/hooks/useCamera";

const listenM = vi.mocked(listen);
const invokeM = vi.mocked(invoke);

const JPEG = [0xff, 0xd8, 0xff];
const domError = (name: string): Error => Object.assign(new Error(name), { name });
const dev = (deviceId: string): MediaDeviceInfo =>
  ({ deviceId, kind: "videoinput", label: `cam ${deviceId}`, groupId: "g", toJSON: () => ({}) }) as MediaDeviceInfo;

interface FakeTrack {
  kind: string;
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => MediaTrackSettings;
  addEventListener: (t: string, cb: () => void) => void;
  removeEventListener: (t: string, cb: () => void) => void;
  /** Fire "ended" at whoever is still listening — a Continuity phone picked up. */
  end: () => void;
}
interface FakeStream { track: FakeTrack; getTracks: () => FakeTrack[]; getVideoTracks: () => FakeTrack[] }

function makeStream(): FakeStream {
  let listeners: Array<() => void> = [];
  const track: FakeTrack = {
    kind: "video",
    stop: vi.fn(),
    getSettings: () => ({ width: 1920, height: 1080 }),
    addEventListener: (t, cb) => { if (t === "ended") listeners.push(cb); },
    removeEventListener: (t, cb) => { if (t === "ended") listeners = listeners.filter((f) => f !== cb); },
    end: () => { for (const cb of [...listeners]) cb(); },
  };
  return { track, getTracks: () => [track], getVideoTracks: () => [track] };
}

function makeCam() {
  const streams: FakeStream[] = [];
  const errors: unknown[] = [];
  const resolvers: Array<() => void> = [];
  const cfg = { deferred: false };
  const state: { devices: MediaDeviceInfo[]; deviceChange: (() => void) | null } = { devices: [], deviceChange: null };
  const unsubscribe = vi.fn();

  const open = vi.fn(async (_c: MediaStreamConstraints): Promise<MediaStream> => {
    const err = errors.length > 0 ? errors.shift() : undefined;
    if (cfg.deferred) await new Promise<void>((resolve) => resolvers.push(resolve));
    if (err !== undefined) throw err;
    const stream = makeStream();
    streams.push(stream);
    return stream as unknown as MediaStream;
  });
  const enumerate = vi.fn(async () => state.devices);
  const attach = vi.fn(async (_el: HTMLVideoElement, _s: MediaStream) => {});
  const grabJpeg = vi.fn(async () => new Blob([new Uint8Array(JPEG)], { type: "image/jpeg" }));
  const onDeviceChange = vi.fn((cb: () => void) => { state.deviceChange = cb; return unsubscribe; });

  const deps: CameraDeps = { open, enumerate, attach, grabJpeg, onDeviceChange };
  return {
    deps, open, enumerate, attach, grabJpeg, onDeviceChange, unsubscribe,
    streams, errors, cfg, state,
    flush: () => { for (const r of resolvers.splice(0)) r(); },
  };
}
type Cam = ReturnType<typeof makeCam>;

interface Props {
  enabled: boolean;
  onKeep: (bytes: Uint8Array) => string | false;
  visuals: readonly { id: string; status: "pending" | "described" | "failed" }[];
  onTrace: (type: string, data?: unknown) => void;
}

function mount(cam: Cam, over: Partial<Props> = {}, wrapper?: React.ComponentType<{ children: React.ReactNode }>) {
  const props: Props = { enabled: true, onKeep: vi.fn(() => "p1"), visuals: [], onTrace: vi.fn(), ...over };
  const view = renderHook((p: Props) => useCamera({ ...p, deps: cam.deps }), { initialProps: props, wrapper });
  return { ...view, props };
}

/** Drain the microtask chain (present -> getUserMedia -> enumerate) inside act. */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => {});
}

/** Open with a <video> already mounted, and land in `aiming`. */
async function aim(result: { current: CameraValue }, cam: Cam): Promise<HTMLVideoElement> {
  const el = document.createElement("video");
  act(() => { result.current.videoRef(el); });
  act(() => { result.current.open(); });
  await settle();
  expect(cam.open).toHaveBeenCalled();
  return el;
}

const constraintsAt = (cam: Cam, i: number) => cam.open.mock.calls[i][0].video as MediaTrackConstraints;
const presents = () => invokeM.mock.calls.filter((c) => c[0] === "main_present");
const restores = () => invokeM.mock.calls.filter((c) => c[0] === "main_restore");
type Trace = ReturnType<typeof vi.fn>;
const traced = (onTrace: Trace, at: string) =>
  onTrace.mock.calls.filter((c) => c[0] === "camera").map((c) => c[1] as Record<string, unknown>).filter((d) => d.at === at);

let urlSeq = 0;

beforeEach(() => {
  bridge.reset();
  listenM.mockClear();
  invokeM.mockClear();
  localStorage.clear();
  // jsdom has no object-URL backing store; the hook must not carry a guard for
  // something only the test can be missing, so the test supplies it.
  URL.createObjectURL = vi.fn(() => `blob:camera/${(urlSeq += 1)}`);
  URL.revokeObjectURL = vi.fn();
});

describe("useCamera", () => {
  it("1. presents main BEFORE touching the camera, and is `opening` the instant the button is pressed", async () => {
    const cam = makeCam();
    const { result } = mount(cam);
    await settle();

    act(() => { result.current.open(); });
    expect(result.current.state.phase).toBe("opening");
    expect(cam.open).not.toHaveBeenCalled();

    await settle();
    expect(presents()).toHaveLength(1);
    expect(cam.open).toHaveBeenCalledTimes(1);
    expect(cam.open.mock.invocationCallOrder[0]).toBeGreaterThan(invokeM.mock.invocationCallOrder[0]);
    expect(result.current.state.phase).toBe("aiming");
  });

  it("2. opens the REMEMBERED camera directly and width-only; with none remembered it sends no deviceId and writes nothing", async () => {
    localStorage.setItem(CAMERA_DEVICE_KEY, "cam-a");
    const cam = makeCam();
    const a = mount(cam);
    await settle();
    await aim(a.result, cam);

    const video = constraintsAt(cam, 0);
    expect(video.deviceId).toEqual({ exact: "cam-a" });
    expect(video.width).toEqual({ ideal: CAMERA_IDEAL_WIDTH });
    expect("height" in video).toBe(false);
    a.unmount();

    localStorage.clear();
    const cam2 = makeCam();
    const b = mount(cam2);
    await settle();
    await aim(b.result, cam2);
    act(() => { b.result.current.shutter(); });
    await settle();
    act(() => { b.result.current.keep(); });
    await settle();

    expect("deviceId" in constraintsAt(cam2, 0)).toBe(false);
    expect(localStorage.getItem(CAMERA_DEVICE_KEY)).toBeNull();
  });

  it("3. pickDevice remembers the choice and swaps a live stream without presenting main again", async () => {
    const cam = makeCam();
    cam.state.devices = [dev("a"), dev("b")];
    const { result } = mount(cam);
    await settle();
    await aim(result, cam);
    const first = cam.streams[0];

    act(() => { result.current.pickDevice("b"); });
    await settle();

    expect(localStorage.getItem(CAMERA_DEVICE_KEY)).toBe("b");
    expect(first.track.stop).toHaveBeenCalledTimes(1);
    expect(cam.open).toHaveBeenCalledTimes(2);
    expect(constraintsAt(cam, 1).deviceId).toEqual({ exact: "b" });
    expect(presents()).toHaveLength(1);
    expect(result.current.state.phase).toBe("aiming");
    expect(result.current.deviceId).toBe("b");
  });

  it("4. keep hands the frozen JPEG's own bytes over once, goes back to aiming on the SAME stream and revokes the preview", async () => {
    const cam = makeCam();
    const onKeep = vi.fn((_b: Uint8Array): string | false => "p1");
    const { result } = mount(cam, { onKeep });
    await settle();
    await aim(result, cam);

    act(() => { result.current.shutter(); });
    await settle();
    expect(result.current.state.phase).toBe("frozen");
    const url = result.current.frozenUrl;
    expect(url).toBeTruthy();

    act(() => { result.current.keep(); });
    await settle();

    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(Array.from(onKeep.mock.calls[0][0])).toEqual(JPEG);
    expect(cam.streams[0].track.stop).not.toHaveBeenCalled();
    expect(cam.open).toHaveBeenCalledTimes(1);
    expect(result.current.state).toEqual({ phase: "aiming", waitingFor: "p1" });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
    expect(result.current.frozenUrl).toBeNull();
  });

  it("5. retake throws the frame away and keeps the camera running — nothing reaches the meeting", async () => {
    const cam = makeCam();
    const onKeep = vi.fn((_b: Uint8Array): string | false => "p1");
    const { result } = mount(cam, { onKeep });
    await settle();
    await aim(result, cam);

    act(() => { result.current.shutter(); });
    await settle();
    const url = result.current.frozenUrl;

    act(() => { result.current.retake(); });
    await settle();

    expect(onKeep).not.toHaveBeenCalled();
    expect(cam.streams[0].track.stop).not.toHaveBeenCalled();
    expect(cam.open).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe("aiming");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
    expect(result.current.frozenUrl).toBeNull();
  });

  const RESTORE_CASES = [
    { label: "answered false — main was hidden, so put it back", present: { value: false as unknown, reject: false }, restores: true },
    { label: "answered true — main was on screen, leave it", present: { value: true as unknown, reject: false }, restores: false },
    { label: "answered undefined — a stubbed or lost answer is NOT permission to hide", present: { value: undefined as unknown, reject: false }, restores: false },
    { label: "rejected — a dead IPC is NOT permission to hide", present: { value: undefined as unknown, reject: true }, restores: false },
  ];
  it.each(RESTORE_CASES)("6. Done restores main only when main_present $label", async ({ present, restores: shouldRestore }) => {
    bridge.present.value = present.value;
    bridge.present.reject = present.reject;
    const cam = makeCam();
    const onTrace = vi.fn();
    const { result } = mount(cam, { onTrace });
    await settle();
    await aim(result, cam);

    act(() => { result.current.shutter(); });
    await settle();
    act(() => { result.current.keep(); });
    await settle();

    // Keep itself never hides main — the sheet is still up for the next shot.
    expect(result.current.state.phase).toBe("aiming");
    expect(restores()).toEqual([]);
    act(() => { result.current.cancel(); });
    await settle();

    expect(result.current.state.phase).toBe("closed");
    if (shouldRestore) {
      expect(restores()).toEqual([["main_restore", { wasVisible: false }]]);
      expect(traced(onTrace, "restore")).toHaveLength(1);
    } else {
      expect(restores()).toEqual([]);
      expect(traced(onTrace, "restore")).toHaveLength(0);
    }
  });

  it("7. the user's Cancel stops the camera and puts main back", async () => {
    bridge.present.value = false;
    const cam = makeCam();
    const onTrace = vi.fn();
    const { result } = mount(cam, { onTrace });
    await settle();
    await aim(result, cam);

    act(() => { result.current.cancel(); });
    await settle();

    expect(cam.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe("closed");
    expect(restores()).toEqual([["main_restore", { wasVisible: false }]]);
    expect(traced(onTrace, "cancelled")).toEqual([{ at: "cancelled", reason: "user" }]);
  });

  it("8. the meeting ending closes the shot but must NEVER hide main — the recap is about to appear there", async () => {
    bridge.present.value = false;
    const cam = makeCam();
    const onTrace = vi.fn();
    const { result, rerender, props } = mount(cam, { onTrace });
    await settle();
    await aim(result, cam);
    expect(traced(onTrace, "present")).toEqual([{ at: "present", wasVisible: false }]);

    await act(async () => { rerender({ ...props, enabled: false }); });

    expect(cam.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe("closed");
    expect(restores()).toEqual([]);
    expect(traced(onTrace, "cancelled")).toEqual([{ at: "cancelled", reason: "disabled" }]);
  });

  it("9. main:hidden — Rust took main away mid-shot; cancel, and do not hide it a second time", async () => {
    bridge.present.value = false;
    const cam = makeCam();
    const onTrace = vi.fn();
    const { result } = mount(cam, { onTrace });
    await settle();
    await aim(result, cam);

    await act(async () => { bridge.handlers["main:hidden"]({ payload: null }); });

    expect(cam.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe("closed");
    expect(restores()).toEqual([]);
    expect(traced(onTrace, "cancelled")).toEqual([{ at: "cancelled", reason: "hidden" }]);
  });

  it("10. unmount releases the camera and restores nothing", async () => {
    bridge.present.value = false;
    const cam = makeCam();
    const onTrace = vi.fn();
    const { result, unmount } = mount(cam, { onTrace });
    await settle();
    await aim(result, cam);

    unmount();

    expect(cam.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(restores()).toEqual([]);
    expect(traced(onTrace, "cancelled")).toEqual([{ at: "cancelled", reason: "unmount" }]);
  });

  it("11. a stream that arrives AFTER Cancel is released at once and never becomes a viewfinder", async () => {
    const cam = makeCam();
    cam.cfg.deferred = true;
    const { result } = mount(cam);
    await settle();
    const el = document.createElement("video");
    act(() => { result.current.videoRef(el); });
    act(() => { result.current.open(); });
    await settle();
    expect(cam.open).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe("opening");

    act(() => { result.current.cancel(); });
    expect(result.current.state.phase).toBe("closed");

    await act(async () => { cam.flush(); });
    await settle();

    expect(cam.streams).toHaveLength(1);
    expect(cam.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(cam.attach).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe("closed");
  });

  it("12. a camera that vanishes mid-aim fails `gone`; Retry falls back to the default WITHOUT forgetting the remembered one", async () => {
    localStorage.setItem(CAMERA_DEVICE_KEY, "cam-a");
    const cam = makeCam();
    cam.state.devices = [dev("cam-a")];
    const onTrace = vi.fn();
    const { result } = mount(cam, { onTrace });
    await settle();
    await aim(result, cam);
    const first = cam.streams[0];

    await act(async () => { first.track.end(); });

    expect(result.current.state).toEqual({ phase: "failed", failure: "gone" });
    expect(first.track.stop).toHaveBeenCalledTimes(1);
    expect(traced(onTrace, "gone")).toEqual([{ at: "gone" }]);

    act(() => { result.current.retry(); });
    await settle();

    expect(cam.open).toHaveBeenCalledTimes(2);
    expect("deviceId" in constraintsAt(cam, 1)).toBe(false);
    expect(localStorage.getItem(CAMERA_DEVICE_KEY)).toBe("cam-a");
    expect(presents()).toHaveLength(1);
    expect(result.current.state.phase).toBe("aiming");
  });

  it("13. devicechange re-enumerates while the sheet is open, and the subscription goes when it closes", async () => {
    const cam = makeCam();
    cam.state.devices = [dev("a")];
    const { result } = mount(cam);
    await settle();
    expect(cam.onDeviceChange).not.toHaveBeenCalled();

    await aim(result, cam);
    expect(cam.onDeviceChange).toHaveBeenCalledTimes(1);
    expect(result.current.devices.map((d) => d.deviceId)).toEqual(["a"]);
    const before = cam.enumerate.mock.calls.length;

    cam.state.devices = [dev("a"), dev("b")];
    await act(async () => { cam.state.deviceChange?.(); });
    await settle();

    expect(cam.enumerate.mock.calls.length).toBe(before + 1);
    expect(result.current.devices.map((d) => d.deviceId)).toEqual(["a", "b"]);

    act(() => { result.current.cancel(); });
    await settle();
    expect(cam.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["NotAllowedError", "denied"],
    ["NotFoundError", "notFound"],
    ["NotReadableError", "busy"],
    ["AbortError", "busy"],
    ["SecurityError", "unknown"],
  ] as const)("14. %s from getUserMedia lands in failed(%s) with nothing held open", async (name, failure) => {
    const cam = makeCam();
    cam.errors.push(domError(name));
    const onTrace = vi.fn();
    const { result } = mount(cam, { onTrace });
    await settle();
    act(() => { result.current.open(); });
    await settle();

    expect(result.current.state).toEqual({ phase: "failed", failure });
    expect(cam.open).toHaveBeenCalledTimes(1);
    expect(cam.streams).toHaveLength(0);
    expect(traced(onTrace, "failed")).toEqual([{ at: "failed", failure, name }]);
  });

  it("15. a pinned camera that will not open falls back to the default EXACTLY once", async () => {
    localStorage.setItem(CAMERA_DEVICE_KEY, "cam-a");

    const cam = makeCam();
    cam.errors.push(domError("OverconstrainedError"));
    const a = mount(cam);
    await settle();
    act(() => { a.result.current.open(); });
    await settle();

    expect(cam.open).toHaveBeenCalledTimes(2);
    expect(constraintsAt(cam, 0).deviceId).toEqual({ exact: "cam-a" });
    expect("deviceId" in constraintsAt(cam, 1)).toBe(false);
    expect(a.result.current.notice).toBe("defaultCamera");
    expect(a.result.current.state.phase).toBe("aiming");
    expect(localStorage.getItem(CAMERA_DEVICE_KEY)).toBe("cam-a");
    a.unmount();

    // NotFoundError while a device is PINNED is the same story, not a verdict.
    const cam2 = makeCam();
    cam2.errors.push(domError("NotFoundError"));
    const b = mount(cam2);
    await settle();
    act(() => { b.result.current.open(); });
    await settle();

    expect(cam2.open).toHaveBeenCalledTimes(2);
    expect(b.result.current.state.phase).toBe("aiming");
    b.unmount();

    // Failing again after the fallback IS the verdict — never a third attempt.
    const cam3 = makeCam();
    cam3.errors.push(domError("OverconstrainedError"), domError("NotFoundError"));
    const c = mount(cam3);
    await settle();
    act(() => { c.result.current.open(); });
    await settle();

    expect(cam3.open).toHaveBeenCalledTimes(2);
    expect(c.result.current.state).toEqual({ phase: "failed", failure: "notFound" });
  });

  it("16. a second open mid-shot brings main forward again but opens no second stream and keeps the FIRST answer", async () => {
    const cam = makeCam();
    cam.cfg.deferred = true;
    const a = mount(cam);
    await settle();
    act(() => { a.result.current.open(); });
    await settle();
    expect(a.result.current.state.phase).toBe("opening");

    act(() => { a.result.current.open(); });
    await settle();
    expect(cam.open).toHaveBeenCalledTimes(1);
    a.unmount();

    invokeM.mockClear();
    const cam2 = makeCam();
    const b = mount(cam2);
    await settle();
    await aim(b.result, cam2);

    // The sheet stays open between shots, so the panel's button may be pressed
    // with main behind another app: it is presented again (answer ignored).
    act(() => { b.result.current.open(); });
    await settle();
    expect(presents()).toHaveLength(2);
    expect(cam2.open).toHaveBeenCalledTimes(1);
  });

  it("16b. the first answer stays the shot's: hidden at first, a later present answers true, Done still restores", async () => {
    bridge.present.value = false;
    const cam = makeCam();
    const { result } = mount(cam);
    await settle();
    await aim(result, cam);
    bridge.present.value = true;
    act(() => { result.current.open(); });
    await settle();
    act(() => { result.current.cancel(); });
    await settle();
    expect(restores()).toEqual([["main_restore", { wasVisible: false }]]);
  });

  it("17. onKeep refusing leaves the frame frozen and the camera running — Cancel is still the way out", async () => {
    const cam = makeCam();
    const onKeep = vi.fn((_b: Uint8Array): string | false => false);
    const onTrace = vi.fn();
    const { result } = mount(cam, { onKeep, onTrace });
    await settle();
    await aim(result, cam);
    act(() => { result.current.shutter(); });
    await settle();
    const url = result.current.frozenUrl;

    act(() => { result.current.keep(); });
    await settle();

    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(result.current.notice).toBe("refused");
    expect(result.current.state.phase).toBe("frozen");
    expect(result.current.frozenUrl).toBe(url);
    expect(cam.streams[0].track.stop).not.toHaveBeenCalled();
    expect(restores()).toEqual([]);
    expect(traced(onTrace, "refused")).toEqual([{ at: "refused" }]);
  });

  it("18. a grab that fails says so and leaves the viewfinder alone", async () => {
    const cam = makeCam();
    const { result } = mount(cam);
    await settle();
    await aim(result, cam);
    cam.grabJpeg.mockRejectedValueOnce(domError("InvalidStateError"));

    act(() => { result.current.shutter(); });
    await settle();

    expect(result.current.notice).toBe("grabFailed");
    expect(result.current.state.phase).toBe("aiming");
    expect(result.current.frozenUrl).toBeNull();
    expect(cam.streams[0].track.stop).not.toHaveBeenCalled();
  });

  it("19. StrictMode's double mount leaves exactly one live stream and one live main:hidden listener", async () => {
    const cam = makeCam();
    const { result, unmount } = mount(cam, {}, React.StrictMode);
    await settle();

    expect(listenM.mock.calls.filter((c) => c[0] === "main:hidden").length).toBeGreaterThanOrEqual(1);
    expect(bridge.unlistens.filter((un) => un.mock.calls.length === 0)).toHaveLength(1);

    await aim(result, cam);

    expect(cam.open).toHaveBeenCalledTimes(1);
    expect(cam.streams).toHaveLength(1);
    for (const s of cam.streams.slice(0, -1)) expect(s.track.stop).toHaveBeenCalled();
    expect(cam.streams[cam.streams.length - 1].track.stop).not.toHaveBeenCalled();

    unmount();

    expect(cam.streams[0].track.stop).toHaveBeenCalledTimes(1);
    for (const un of bridge.unlistens) expect(un).toHaveBeenCalledTimes(1);
  });

  it("20. the <video> attaches exactly once, whether it mounts before or after the stream", async () => {
    const cam = makeCam();
    const a = mount(cam);
    await settle();
    const el1 = document.createElement("video");
    act(() => { a.result.current.videoRef(el1); });
    act(() => { a.result.current.open(); });
    await settle();
    expect(cam.attach.mock.calls).toEqual([[el1, cam.streams[0]]]);
    a.unmount();

    const cam2 = makeCam();
    const b = mount(cam2);
    await settle();
    act(() => { b.result.current.open(); });
    await settle();
    expect(cam2.attach).not.toHaveBeenCalled();

    const el2 = document.createElement("video");
    act(() => { b.result.current.videoRef(el2); });
    await settle();
    expect(cam2.attach.mock.calls).toEqual([[el2, cam2.streams[0]]]);

    // The sheet re-renders and hands back the SAME element: no re-attach.
    act(() => { b.result.current.videoRef(el2); });
    await settle();
    expect(cam2.attach).toHaveBeenCalledTimes(1);
  });

  it("21. open while `enabled` is false is ignored — no main_present, no camera, no sheet", async () => {
    // The button that sends `panel:camera` lives in ANOTHER window and its own
    // gate is a snapshot that can be one tick stale; main is the only place
    // that knows whether the meeting is still running when the request lands.
    const cam = makeCam();
    const { result } = mount(cam, { enabled: false });
    await settle();

    act(() => { result.current.open(); });
    await settle();

    expect(result.current.state.phase).toBe("closed");
    expect(presents()).toHaveLength(0);
    expect(cam.open).not.toHaveBeenCalled();
  });

  describe("the hold after a Keep", () => {
    /** Aim, take, keep: lands in `aiming` held on "p1". */
    async function kept(over: Partial<Props> = {}) {
      const cam = makeCam();
      const m = mount(cam, over);
      await settle();
      await aim(m.result, cam);
      act(() => { m.result.current.shutter(); });
      await settle();
      act(() => { m.result.current.keep(); });
      await settle();
      expect(m.result.current.state).toEqual({ phase: "aiming", waitingFor: "p1" });
      return { cam, ...m };
    }
    const take = async (result: { current: CameraValue }) => {
      act(() => { result.current.shutter(); });
      await settle();
    };

    it("22. the kept photo's id comes from onKeep, and the shutter is held while it is pending", async () => {
      const { cam, result, rerender, props } = await kept({ visuals: [] });
      rerender({ ...props, visuals: [{ id: "p1", status: "pending" }] });
      await take(result);
      expect(result.current.state).toEqual({ phase: "aiming", waitingFor: "p1" });
      expect(cam.grabJpeg).toHaveBeenCalledTimes(1);   // the first shot only
      expect(result.current.frozenUrl).toBeNull();
    });

    it.each(["described", "failed"] as const)("23. %s on THAT photo releases the shutter; another photo's result does not", async (status) => {
      const { result, rerender, props } = await kept();
      rerender({ ...props, visuals: [{ id: "other", status }, { id: "p1", status: "pending" }] });
      await settle();
      expect(result.current.state).toEqual({ phase: "aiming", waitingFor: "p1" });
      rerender({ ...props, visuals: [{ id: "other", status }, { id: "p1", status }] });
      await settle();
      expect(result.current.state).toEqual({ phase: "aiming" });
      await take(result);
      expect(result.current.state.phase).toBe("frozen");
    });

    it("24. with no result at all the hold ends at the describe cap — not before", async () => {
      vi.useFakeTimers();
      try {
        const { result } = await kept({ visuals: [{ id: "p1", status: "pending" }] });
        act(() => { vi.advanceTimersByTime(SETTLE_CAP_MS - 1); });
        expect(result.current.state).toEqual({ phase: "aiming", waitingFor: "p1" });
        act(() => { vi.advanceTimersByTime(1); });
        expect(result.current.state).toEqual({ phase: "aiming" });
      } finally { vi.useRealTimers(); }
    });

    it("25. Done during the hold clears the timer — nothing fires into the closed sheet — and so does unmount", async () => {
      vi.useFakeTimers();
      try {
        const a = await kept();
        act(() => { a.result.current.cancel(); });
        expect(vi.getTimerCount()).toBe(0);
        expect(a.result.current.state.phase).toBe("closed");
        act(() => { vi.advanceTimersByTime(SETTLE_CAP_MS * 2); });
        expect(a.result.current.state.phase).toBe("closed");
        a.unmount();

        const b = await kept();
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        b.unmount();
        expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });

    it("27. a grab still in flight when Keep lands is dropped — no stale preview in the held aiming state", async () => {
      const cam = makeCam();
      const m = mount(cam);
      await settle();
      await aim(m.result, cam);
      const rs: Array<(b: Blob) => void> = [];
      cam.grabJpeg.mockImplementation(() => new Promise<Blob>((r) => { rs.push(r); }));
      act(() => { m.result.current.shutter(); m.result.current.shutter(); });
      expect(rs).toHaveLength(2);
      await act(async () => { rs[0](new Blob([new Uint8Array(JPEG)], { type: "image/jpeg" })); });
      await settle();
      act(() => { m.result.current.keep(); });
      await settle();
      await act(async () => { rs[1](new Blob([new Uint8Array(JPEG)], { type: "image/jpeg" })); });
      await settle();
      expect(m.result.current.state).toEqual({ phase: "aiming", waitingFor: "p1" });
      expect(m.result.current.frozenUrl).toBeNull();
    });

    it("26. the meeting ending during the hold closes the sheet without restoring main", async () => {
      bridge.present.value = false;
      const { result, rerender, props } = await kept();
      rerender({ ...props, enabled: false });
      await settle();
      expect(result.current.state.phase).toBe("closed");
      expect(restores()).toEqual([]);
    });
  });
});
