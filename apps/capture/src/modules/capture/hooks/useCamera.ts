// apps/capture/src/modules/capture/hooks/useCamera.ts
// The camera shot, end to end (MEE-226). Every SHAPE decision — what to ask
// the camera for, which device to open, when a frame may commit — is in
// ../lib/cameraCapture.ts; this file owns the STREAM, the IO and the window
// dance, the same split as visualContext.ts / useVisualContext.ts.
//
// MAIN-WINDOW ONLY, because acquiring a camera in the PANEL webview
// permanently mutes the microphone MAIN holds (measured, MEE-226 Step 0, five
// meetings lost their own-voice audio to it).
//
// What keeps it out of the panel bundle is `panel-imports.test.ts`'s
// FORBIDDEN_LOCAL, which this PR widened from `activity` to
// `(activity|hooks)` — NOT the fact that this file imports `invoke`/`listen`.
// The pre-existing guard scanned `activity/` only and would have let a panel
// file import this hook straight through, hoisting `invoke` into the shared
// chunk with the guard still green (the 0.0.58 shape). The guard is also
// direct-specifier only: a panel file importing something that imports THIS
// is still invisible to it, which is what Step 6's `main_present` grep on the
// built chunks is for.
//
// The button is on the panel, though, and main may be off screen (⌘H, or a
// close-while-busy). So a shot is three moves, and the middle one is the
// dangerous one:
//
//  1. `main_present` raises main and answers whether it was ALREADY visible.
//  2. The camera runs PER SHOT, in main.
//  3. `main_restore` puts main away again — ONLY after a user's Cancel (Done),
//     and ONLY when (1) answered exactly `false`. Keep does not close the sheet:
//     the next shot follows, so the stream and main stay up until Done.
//
// Two rules protect step 3, and both are load-bearing:
//
//  * A close caused by `enabled` going false, by `main:hidden`, or by unmount
//    NEVER restores. When the meeting ends Rust shows main FOR THE RECAP; a
//    restore arriving then hides a dialog inside an invisible window — the
//    MEE-212 hang, force-quit the only way out. (Rust refuses it too when the
//    panel is down; belt and braces, both must exist.)
//  * Anything but an explicit `false` — `undefined`, a rejection — means
//    "main was visible, leave it alone". The Activity-level tests' invoke mock
//    resolves `undefined`, and a lost IPC answer must never hide a window the
//    user had in front of them.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  CAMERA_DEVICE_KEY, chooseDevice, domCameraDeps, reduce, videoConstraints,
  type CameraDeps, type CameraEvent, type CameraFailure, type CameraState,
} from "@/modules/capture/lib/cameraCapture";
import { SETTLE_CAP_MS, type VisualEntry } from "@/modules/capture/lib/visualContext";

export type CameraNotice = "defaultCamera" | "refused" | "grabFailed";

export interface UseCameraOpts {
  /** A meeting is in session and not over. Going false cancels the shot WITHOUT restoring main. */
  enabled: boolean;
  /** The Activity's addImage(bytes, "image/jpeg", "camera"): the new photo's id, or false = refused. Called at most once per kept frame. */
  onKeep: (bytes: Uint8Array) => string | false;
  /** The strip's entries (id + status only are read): the kept photo's result ends the hold on the shutter. */
  visuals: readonly Pick<VisualEntry, "id" | "status">[];
  onTrace?: (type: string, data?: unknown) => void;
  /** Injectable; defaults to domCameraDeps. */
  deps?: CameraDeps;
}

export interface CameraValue {
  state: CameraState;
  /** Callback ref for the sheet's <video>; the hook attaches the live stream whenever both exist (element may mount before or after the stream). */
  videoRef: (el: HTMLVideoElement | null) => void;
  /** Object URL of the frozen JPEG while `frozen`, else null. Revoked on retake / keep / cancel. */
  frozenUrl: string | null;
  devices: MediaDeviceInfo[];
  /** The active camera id, or null for the platform default. */
  deviceId: string | null;
  notice: CameraNotice | null;
  open: () => void;
  shutter: () => void;
  /** Commits the frozen frame and goes back to aiming; the sheet stays open until cancel. */
  keep: () => void;
  retake: () => void;
  cancel: () => void;
  retry: () => void;
  pickDevice: (id: string) => void;
}

/** Why the sheet closed. Only "user" may put main away again. */
type CloseReason = "user" | "disabled" | "hidden" | "unmount";

/** WebKit's OverconstrainedError is not always an Error instance — read the
 *  name off whatever arrived rather than gating on `instanceof`. */
function errorName(e: unknown): string {
  const name = (e as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" ? name : typeof e;
}

function mapFailure(name: string): CameraFailure {
  switch (name) {
    case "NotAllowedError": return "denied";
    case "NotFoundError": return "notFound";
    case "NotReadableError":
    case "AbortError": return "busy";
    default: return "unknown";
  }
}

function stopTracks(stream: MediaStream | null): void {
  if (stream === null) return;
  for (const track of stream.getTracks()) track.stop();
}

export function useCamera(opts: UseCameraOpts): CameraValue {
  // Latest-value refs (usePanelBridge's idiom): the sheet re-creates these
  // every render, and depending on them would tear the listeners down.
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const depsRef = useRef<CameraDeps>(opts.deps ?? domCameraDeps);
  depsRef.current = opts.deps ?? domCameraDeps;

  // The state machine lives in a ref and is MIRRORED to React state: every
  // action reads the current phase synchronously (a click cannot wait for a
  // render), and every transition goes through cameraCapture's `reduce` —
  // this file must not re-encode the commit rule.
  const stateRef = useRef<CameraState>({ phase: "closed" });
  const [state, setStateRaw] = useState<CameraState>(stateRef.current);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [notice, setNotice] = useState<CameraNotice | null>(null);
  const [frozenUrl, setFrozenUrlRaw] = useState<string | null>(null);
  // Read once, at mount. Only pickDevice ever writes it back.
  const [deviceId, setDeviceIdRaw] = useState<string | null>(() => localStorage.getItem(CAMERA_DEVICE_KEY));

  /** What localStorage remembers. A camera that is merely ABSENT (Continuity's
   *  phone, not propped up) must not clear it, so the fallbacks below move
   *  `deviceIdRef` and leave this alone. */
  const persistedRef = useRef<string | null>(deviceId);
  /** The camera this shot is using, or null for the platform default. */
  const deviceIdRef = useRef<string | null>(deviceId);

  /** Bumped by every close, retry and device swap. Each await in an open
   *  compares against its own copy: a stream arriving under a stale token is
   *  stopped, never shown. */
  const genRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const elRef = useRef<HTMLVideoElement | null>(null);
  const attachedRef = useRef<{ el: HTMLVideoElement; stream: MediaStream } | null>(null);
  const frozenUrlRef = useRef<string | null>(null);
  const bytesRef = useRef<Uint8Array | null>(null);
  /** `main_present`'s answer for THIS shot; null when main was never presented. */
  const wasVisibleRef = useRef<boolean | null>(null);

  const setActive = useCallback((id: string | null) => {
    deviceIdRef.current = id;
    setDeviceIdRaw(id);
  }, []);

  const dispatch = useCallback((event: CameraEvent) => {
    const next = reduce(stateRef.current, event);
    stateRef.current = next;
    setStateRaw(next);
  }, []);

  const trace = useCallback((data: Record<string, unknown>) => {
    try { optsRef.current.onTrace?.("camera", data); } catch { /* a tracer must never break the shot */ }
  }, []);

  const clearFrozen = useCallback(() => {
    bytesRef.current = null;
    const url = frozenUrlRef.current;
    if (url === null) return;
    frozenUrlRef.current = null;
    URL.revokeObjectURL(url);
    setFrozenUrlRaw(null);
  }, []);

  // Indirection so `releaseStream` can remove the listener without depending
  // on the handler, which in turn needs `releaseStream`.
  const endedRef = useRef<() => void>(() => {});
  const onTrackEnded = useCallback(() => { endedRef.current(); }, []);

  const releaseStream = useCallback(() => {
    trackRef.current?.removeEventListener("ended", onTrackEnded);
    trackRef.current = null;
    stopTracks(streamRef.current);
    streamRef.current = null;
    attachedRef.current = null;
  }, [onTrackEnded]);

  /** One (element, stream) pair attaches once, whichever arrives second. */
  const attachIfReady = useCallback(() => {
    const el = elRef.current;
    const stream = streamRef.current;
    if (el === null || stream === null) return;
    const done = attachedRef.current;
    if (done !== null && done.el === el && done.stream === stream) return;
    attachedRef.current = { el, stream };
    void depsRef.current.attach(el, stream).catch(() => {});
  }, []);

  /** Labels are empty until permission is granted, so this only runs once a
   *  stream is up. `chooseDevice` is what the select shows: the active camera
   *  when the list has it, the platform default when it does not. */
  const refreshDevices = useCallback(async () => {
    let list: MediaDeviceInfo[];
    try { list = await depsRef.current.enumerate(); } catch { return; }
    setDevices(list);
    setActive(chooseDevice(list, deviceIdRef.current));
  }, [setActive]);

  const maybeRestore = useCallback(() => {
    const wasVisible = wasVisibleRef.current;
    wasVisibleRef.current = null;
    if (wasVisible !== false) return;
    trace({ at: "restore" });
    void invoke("main_restore", { wasVisible: false }).catch(() => {});
  }, [trace]);

  const acquire = useCallback(async (gen: number, wanted: string | null): Promise<void> => {
    let id = wanted;
    for (;;) {
      let stream: MediaStream;
      try {
        stream = await depsRef.current.open(videoConstraints(id));
      } catch (e) {
        if (genRef.current !== gen) return;
        const name = errorName(e);
        // A remembered camera this machine will not open: fall back to the
        // default ONCE. `id` is null on the retry, so there is no second one —
        // and a NotFoundError from THAT attempt is a real verdict.
        if (id !== null && (name === "OverconstrainedError" || name === "NotFoundError")) {
          id = null;
          setActive(null);
          setNotice("defaultCamera");
          continue;
        }
        const failure = mapFailure(name);
        dispatch({ t: "error", failure });
        trace({ at: "failed", failure, name });
        return;
      }
      // Cancelled while getUserMedia was still asking — StrictMode's double
      // mount, or a TCC dialog answered after Cancel. The green light must
      // never outlive the viewfinder.
      if (genRef.current !== gen) { stopTracks(stream); return; }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0] ?? null;
      trackRef.current = track;
      track?.addEventListener("ended", onTrackEnded);
      dispatch({ t: "stream" });
      const settings = track?.getSettings?.();
      trace({
        at: "opened", deviceId: id,
        ...(settings?.width === undefined ? {} : { width: settings.width }),
        ...(settings?.height === undefined ? {} : { height: settings.height }),
      });
      attachIfReady();
      void refreshDevices();
      return;
    }
  }, [attachIfReady, dispatch, onTrackEnded, refreshDevices, setActive, trace]);

  const closeShot = useCallback((reason: CloseReason) => {
    if (stateRef.current.phase === "closed") return;
    genRef.current += 1;
    releaseStream();
    clearFrozen();
    dispatch({ t: "cancel" });
    trace({ at: "cancelled", reason });
    // THE dangerous case (file header): only a user's Cancel may hide main.
    if (reason === "user") maybeRestore();
    else wasVisibleRef.current = null;
  }, [clearFrozen, dispatch, maybeRestore, releaseStream, trace]);

  endedRef.current = () => {
    const phase = stateRef.current.phase;
    if (phase !== "aiming" && phase !== "frozen") return;
    genRef.current += 1;
    releaseStream();
    clearFrozen();
    // The device is gone; Retry must ask for the default, not for it again.
    // localStorage keeps the choice for the next time it is on the list.
    setActive(null);
    dispatch({ t: "gone" });
    trace({ at: "gone" });
  };

  const open = useCallback(() => {
    // The button that asks for a shot is in the PANEL, whose `enabled` is a
    // snapshot that may be a tick stale — main is the only place that knows
    // whether the meeting is still running when the request lands. Refused
    // BEFORE `main_present`, so a request after the end never fronts a window.
    if (!optsRef.current.enabled) return;
    // The sheet stays open between shots, so a second press from the panel
    // only brings main forward again; the FIRST answer stays the shot's.
    if (stateRef.current.phase !== "closed") { void invoke("main_present").catch(() => {}); return; }
    const gen = (genRef.current += 1);
    dispatch({ t: "open" });
    setNotice(null);
    // A fresh shot starts from what is REMEMBERED, so a phone that was absent
    // last time is tried again this time.
    const id = persistedRef.current;
    setActive(id);
    void (async () => {
      let wasVisible = true;
      try {
        const answer = await invoke<unknown>("main_present");
        wasVisible = answer !== false;
      } catch {
        wasVisible = true;
      }
      if (genRef.current !== gen) return;
      wasVisibleRef.current = wasVisible;
      trace({ at: "present", wasVisible });
      await acquire(gen, id);
    })();
  }, [acquire, dispatch, setActive, trace]);

  const cancel = useCallback(() => { closeShot("user"); }, [closeShot]);

  const shutter = useCallback(() => {
    const s = stateRef.current;
    if (s.phase !== "aiming" || s.waitingFor !== undefined) return;
    const el = elRef.current;
    if (el === null) { setNotice("grabFailed"); return; }
    const gen = genRef.current;
    void (async () => {
      let blob: Blob;
      try {
        blob = await depsRef.current.grabJpeg(el);
      } catch {
        if (genRef.current === gen) setNotice("grabFailed");
        return;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const now = stateRef.current;
      if (genRef.current !== gen || now.phase !== "aiming" || now.waitingFor !== undefined) return;
      // Freeze is a GRAB, not a pause: the preview IS the JPEG Keep sends, so
      // what the user approved is byte-for-byte what the meeting gets. The
      // stream stays open underneath, which is what makes Retake instant.
      bytesRef.current = bytes;
      const url = URL.createObjectURL(blob);
      frozenUrlRef.current = url;
      setFrozenUrlRaw(url);
      setNotice(null);
      dispatch({ t: "shutter" });
    })();
  }, [dispatch]);

  const keep = useCallback(() => {
    if (stateRef.current.phase !== "frozen") return;
    const bytes = bytesRef.current;
    if (bytes === null) return;
    const photo = optsRef.current.onKeep(bytes);
    if (photo === false) {
      // The meeting ended under the sheet. Stay frozen — the enabled->false
      // path closes the sheet, and until then Done is the way out.
      setNotice("refused");
      trace({ at: "refused" });
      return;
    }
    trace({ at: "kept", bytes: bytes.byteLength });
    // Back to aiming on the SAME stream (no gen bump, no release, no restore):
    // the sheet closes on Done / Escape, the meeting ending, main being hidden or unmount.
    clearFrozen();
    dispatch({ t: "keep", photo });
  }, [clearFrozen, dispatch, trace]);

  const retake = useCallback(() => {
    if (stateRef.current.phase !== "frozen") return;
    clearFrozen();
    dispatch({ t: "retake" });
  }, [clearFrozen, dispatch]);

  const retry = useCallback(() => {
    if (stateRef.current.phase !== "failed") return;
    const gen = (genRef.current += 1);
    dispatch({ t: "retry" });
    // No `main_present`: main is already up, and `wasVisibleRef` still holds
    // its answer for this shot.
    void acquire(gen, deviceIdRef.current);
  }, [acquire, dispatch]);

  const pickDevice = useCallback((id: string) => {
    localStorage.setItem(CAMERA_DEVICE_KEY, id);
    persistedRef.current = id;
    setActive(id);
    const phase = stateRef.current.phase;
    if (phase !== "aiming" && phase !== "frozen") return;
    const gen = (genRef.current += 1);
    releaseStream();
    clearFrozen();
    dispatch({ t: "cancel" });
    dispatch({ t: "open" });
    void acquire(gen, id);
  }, [acquire, clearFrozen, dispatch, releaseStream, setActive]);

  const videoRef = useCallback((el: HTMLVideoElement | null) => {
    elRef.current = el;
    if (el !== null) attachIfReady();
  }, [attachIfReady]);

  const closeRef = useRef(closeShot);
  closeRef.current = closeShot;

  // The meeting ending. Closes the shot; never restores main.
  const { enabled } = opts;
  useEffect(() => { if (!enabled) closeRef.current("disabled"); }, [enabled]);

  // Only Rust sees main being closed mid-shot (it prevents the close, hides
  // the window and emits this). Mount-once and StrictMode-safe: a `listen`
  // that resolves after the cleanup is undone rather than left live.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen("main:hidden", () => { closeRef.current("hidden"); })
      .then((un) => { if (disposed) { un(); return; } unlisten = un; })
      .catch(() => {});
    return () => { disposed = true; if (unlisten !== null) unlisten(); };
  }, []);

  useEffect(() => () => { closeRef.current("unmount"); }, []);

  // The hold a Keep puts on the shutter (see `reduce`) ends when that photo is
  // `described` or `failed` — the same two statuses in both builds, since both
  // describe through useVisualContext — or after the describe cap, whichever
  // comes first. Close, the meeting ending and unmount all leave `waitingFor`
  // and clear the timer. A photo missing from the strip is NOT a result: only
  // the cap ends that wait.
  const waitingFor = state.phase === "aiming" ? state.waitingFor : undefined;
  useEffect(() => {
    if (waitingFor === undefined) return;
    const timer = setTimeout(() => { dispatch({ t: "settled", photo: waitingFor }); }, SETTLE_CAP_MS);
    return () => clearTimeout(timer);
  }, [waitingFor, dispatch]);
  const kept = waitingFor === undefined ? undefined : opts.visuals.find((e) => e.id === waitingFor)?.status;
  useEffect(() => {
    if (waitingFor !== undefined && (kept === "described" || kept === "failed")) dispatch({ t: "settled", photo: waitingFor });
  }, [waitingFor, kept, dispatch]);

  // Continuity: the phone leaves the list the moment someone picks it up.
  const sheetOpen = state.phase !== "closed";
  useEffect(() => {
    if (!sheetOpen) return;
    return depsRef.current.onDeviceChange(() => { void refreshDevices(); });
  }, [sheetOpen, refreshDevices]);

  return { state, videoRef, frozenUrl, devices, deviceId, notice, open, shutter, keep, retake, cancel, retry, pickDevice };
}
