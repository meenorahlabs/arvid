// apps/capture/src/modules/capture/lib/cameraCapture.ts
// Pure helpers for taking a photo with a camera (MEE-226) — no React, no
// Tauri; the DOM lives behind an injectable `CameraDeps` at the bottom. The
// hook (../hooks/useCamera.ts) owns the stream and the IO; this file owns
// every SHAPE decision: what to ask the camera for, which device to open, and
// when a frame is allowed to commit. Mirrors the visualContext.ts / hook and
// imageWire.ts / domWireDeps split.
//
// MAIN-WINDOW ONLY — this must never be imported from `panel/`. Measured on
// 2026-09-09 (MEE-226 Step 0): acquiring a camera in the PANEL webview
// PERMANENTLY MUTES the microphone the MAIN webview holds. Five live meetings
// lost their own-voice audio to it — `MediaStreamTrack.muted` flips to `true`
// while `readyState` stays `live`, releasing the camera does not restore it,
// and every health signal (write errors, byte rate, STT-degraded episodes)
// stays green while the meeting records digital silence. Same-webview capture
// is unaffected, including under a live meeting.

/** The permanent file's quality. A camera frame has NO original: `toBlob` output
 *  is the only copy that will ever exist, unlike a pasted file whose untouched
 *  bytes are kept on disk. The wire copy is downscaled separately by
 *  imageWire.ts, so a large capture costs nothing per describe call. */
export const CAMERA_JPEG_QUALITY = 0.92;

/** MEASURED 2026-09-09, and the reason `videoConstraints` sets no height:
 *  `video: true` → 640x480; `width+height ideal 4096x2160` → 1920x1920, a
 *  SQUARE (both constraints are minimised jointly and a 1:1 mode wins);
 *  `width: { ideal: 1920 }` alone → 1920x1080, the sensor's native 16:9. */
export const CAMERA_IDEAL_WIDTH = 1920;

/** `localStorage`, not the `store` capability: the panel's manifest is
 *  `core:event:default` only, and nothing persists the microphone today, so
 *  there was no existing idiom to mirror. Only MAIN reads or writes this — the
 *  panel never touches it, since the panel never opens a camera. */
export const CAMERA_DEVICE_KEY = "arvid-capture.cameraDeviceId";

export type CameraFailure = "denied" | "notFound" | "busy" | "gone" | "unknown";

export type CameraState =
  | { phase: "closed" }
  | { phase: "opening" }
  // `waitingFor` is the id of a photo that was just kept and has no result yet:
  // the stream is live but the shutter is held (see `reduce`).
  | { phase: "aiming"; waitingFor?: string }
  | { phase: "frozen" }
  | { phase: "failed"; failure: CameraFailure };

export type CameraEvent =
  | { t: "open" }
  | { t: "stream" }
  | { t: "shutter" }
  | { t: "keep"; photo: string }
  | { t: "settled"; photo: string }
  | { t: "retake" }
  | { t: "cancel" }
  | { t: "gone" }
  | { t: "error"; failure: CameraFailure }
  | { t: "retry" };

/** What `getUserMedia` is asked for. WIDTH ONLY — see CAMERA_IDEAL_WIDTH. */
export function videoConstraints(deviceId: string | null): MediaStreamConstraints {
  const video: MediaTrackConstraints = { width: { ideal: CAMERA_IDEAL_WIDTH } };
  if (deviceId !== null) video.deviceId = { exact: deviceId };
  return { video };
}

/** The remembered camera when it is on the list, else the platform default.
 *  Returning `null` does NOT clear the stored id: Continuity's phone is absent
 *  whenever it is not propped up, and forgetting the choice would mean picking
 *  it again every session. Only an explicit pick writes the key. */
export function chooseDevice(
  devices: readonly { deviceId: string }[],
  persisted: string | null,
): string | null {
  if (persisted === null) return null;
  return devices.some((d) => d.deviceId === persisted) ? persisted : null;
}

/** The whole commit rule in one function. `keep` is reachable ONLY from
 *  `frozen`: a photo that commits is irreversible — it writes `photo_NN.jpg`,
 *  appends to an append-only `visual.txt`, records in `meeting.json`, fires a
 *  paid vision call and syncs, with no delete path. Keep returns to `aiming`
 *  (the sheet stays open for the next shot) HELD on that photo: the shutter is
 *  refused until `settled` names it, so one describe call finishes before the
 *  next frame is taken — the hook raises `settled` on described / failed or at
 *  the describe cap, and a `settled` for any other photo changes nothing. */
export function reduce(state: CameraState, event: CameraEvent): CameraState {
  switch (event.t) {
    case "open":
      return state.phase === "closed" ? { phase: "opening" } : state;
    case "stream":
      return state.phase === "opening" ? { phase: "aiming" } : state;
    case "shutter":
      return state.phase === "aiming" && state.waitingFor === undefined ? { phase: "frozen" } : state;
    case "keep":
      return state.phase === "frozen" ? { phase: "aiming", waitingFor: event.photo } : state;
    case "settled":
      return state.phase === "aiming" && state.waitingFor === event.photo ? { phase: "aiming" } : state;
    case "retake":
      return state.phase === "frozen" ? { phase: "aiming" } : state;
    case "cancel":
      return { phase: "closed" };
    case "gone":
      return { phase: "failed", failure: "gone" };
    case "error":
      return { phase: "failed", failure: event.failure };
    case "retry":
      return state.phase === "failed" ? { phase: "opening" } : state;
  }
}

/** The browser primitives, injectable so the hook is testable without a real
 *  camera (jsdom has neither a canvas backend nor video playback). Same idiom
 *  as imageWire.ts's `WireDeps` / `domWireDeps`. */
export interface CameraDeps {
  open: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  /** `videoinput` only — labels are EMPTY until permission is granted, which
   *  is why the first open doubles as the permission step. */
  enumerate: () => Promise<MediaDeviceInfo[]>;
  attach: (video: HTMLVideoElement, stream: MediaStream) => Promise<void>;
  grabJpeg: (video: HTMLVideoElement) => Promise<Blob>;
  onDeviceChange: (cb: () => void) => () => void;
}

/** Long enough that a slow camera still shows a viewfinder, short enough that
 *  a stuck one does not strand the user with the light on. */
const PLAY_TIMEOUT_MS = 3000;

export const domCameraDeps: CameraDeps = {
  open: (constraints) => navigator.mediaDevices.getUserMedia(constraints),

  enumerate: async () =>
    (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput"),

  attach: async (video, stream) => {
    video.srcObject = stream;
    // Raced, never awaited bare: a play() that neither resolves nor rejects
    // would leave the viewfinder open with the camera running and no way out.
    // A rejection is not fatal either — frames can arrive without play().
    let play: Promise<unknown>;
    try {
      play = video.play();
    } catch {
      return;
    }
    await Promise.race([
      Promise.resolve(play).catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, PLAY_TIMEOUT_MS)),
    ]);
  },

  // Sized to the TRACK's own dimensions, not a constant: this blob is the only
  // copy of the frame that will ever exist, so nothing here may rescale it.
  grabJpeg: (video) =>
    new Promise((resolve, reject) => {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) { reject(new Error("camera: no 2d context")); return; }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("camera: encode produced nothing"))),
        "image/jpeg",
        CAMERA_JPEG_QUALITY,
      );
    }),

  // Continuity: the phone leaves the list the moment someone picks it up.
  onDeviceChange: (cb) => {
    navigator.mediaDevices.addEventListener("devicechange", cb);
    return () => navigator.mediaDevices.removeEventListener("devicechange", cb);
  },
};
