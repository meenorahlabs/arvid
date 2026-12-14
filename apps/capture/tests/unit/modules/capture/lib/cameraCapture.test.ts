// The pure half of the camera (MEE-226): what to ask the camera for, which
// device to open, and the state machine that decides when a frame may commit.
// No DOM here — the browser primitives are in cameraCapture.dom.test.ts.
import { describe, expect, it } from "vitest";
import {
  CAMERA_DEVICE_KEY, CAMERA_IDEAL_WIDTH,
  chooseDevice, reduce, videoConstraints,
  type CameraState,
} from "@/modules/capture/lib/cameraCapture";

describe("videoConstraints", () => {
  // THE square-crop trap, measured 2026-09-09: `video: true` negotiates
  // 640x480, and constraining BOTH dimensions (ideal 4096x2160) makes WebKit
  // pick a 1:1 mode — 1920x1920 — discarding horizontal field of view. Width
  // alone gives the sensor's native 1920x1080. A camera frame has no original,
  // so either wrong shape ships permanently degraded photos.
  it("constrains WIDTH ONLY — a height key would re-open the square-crop trap", () => {
    const video = videoConstraints(null).video as MediaTrackConstraints;
    expect(video.width).toEqual({ ideal: CAMERA_IDEAL_WIDTH });
    expect("height" in video).toBe(false);
  });

  it("pins the chosen device with `exact` when one is remembered", () => {
    const video = videoConstraints("abc123").video as MediaTrackConstraints;
    expect(video.deviceId).toEqual({ exact: "abc123" });
    expect(video.width).toEqual({ ideal: CAMERA_IDEAL_WIDTH });
    expect("height" in video).toBe(false);
  });

  it("omits deviceId entirely when nothing is remembered, rather than sending an empty one", () => {
    const video = videoConstraints(null).video as MediaTrackConstraints;
    expect("deviceId" in video).toBe(false);
  });
});

describe("chooseDevice", () => {
  const cams = [{ deviceId: "built-in" }, { deviceId: "desk-view" }];

  it("takes the remembered camera when it is present", () => {
    expect(chooseDevice(cams, "desk-view")).toBe("desk-view");
  });

  // Continuity: the phone is absent whenever it is not propped up and awake.
  // Falling back is right; FORGETTING the choice is not — the stored id must
  // survive so the phone is chosen again the next time it is on the list.
  it("falls back to the default when the remembered camera is absent", () => {
    expect(chooseDevice(cams, "iphone-continuity")).toBe(null);
  });

  it("falls back when nothing is remembered, and when the list is empty", () => {
    expect(chooseDevice(cams, null)).toBe(null);
    expect(chooseDevice([], "desk-view")).toBe(null);
  });
});

describe("reduce", () => {
  const closed: CameraState = { phase: "closed" };
  const aiming: CameraState = { phase: "aiming" };
  const frozen: CameraState = { phase: "frozen" };

  it("opens only from closed", () => {
    expect(reduce(closed, { t: "open" }).phase).toBe("opening");
    expect(reduce(aiming, { t: "open" })).toBe(aiming);
    expect(reduce(frozen, { t: "open" })).toBe(frozen);
  });

  it("reaches aiming when the stream arrives, and freezes only from aiming", () => {
    expect(reduce({ phase: "opening" }, { t: "stream" }).phase).toBe("aiming");
    expect(reduce(aiming, { t: "shutter" }).phase).toBe("frozen");
    expect(reduce(closed, { t: "shutter" })).toBe(closed);
    expect(reduce({ phase: "opening" }, { t: "shutter" }).phase).toBe("opening");
  });

  // The one that costs money and cannot be undone: a photo commits, is
  // described by a paid call, appends to an append-only visual.txt and syncs.
  it("commits ONLY from frozen — keep while still aiming is a no-op", () => {
    expect(reduce(aiming, { t: "keep", photo: "p1" })).toBe(aiming);
    expect(reduce(closed, { t: "keep", photo: "p1" })).toBe(closed);
    expect(reduce({ phase: "opening" }, { t: "keep", photo: "p1" })).toEqual({ phase: "opening" });
  });

  // The sheet stays open for the next shot; the hold keeps two describe calls
  // from racing the same strip.
  it("keep goes back to AIMING (not closed), held on the photo it committed", () => {
    expect(reduce(frozen, { t: "keep", photo: "p1" })).toEqual({ phase: "aiming", waitingFor: "p1" });
  });

  describe("the hold after a keep", () => {
    const held: CameraState = { phase: "aiming", waitingFor: "p1" };
    it("refuses the shutter while held, and takes it once released", () => {
      expect(reduce(held, { t: "shutter" })).toBe(held);
      expect(reduce(reduce(held, { t: "settled", photo: "p1" }), { t: "shutter" }).phase).toBe("frozen");
    });
    it("is released only by `settled` for THAT photo", () => {
      expect(reduce(held, { t: "settled", photo: "p1" })).toEqual({ phase: "aiming" });
      expect(reduce(held, { t: "settled", photo: "p0" })).toBe(held);
      expect(reduce(aiming, { t: "settled", photo: "p1" })).toBe(aiming);
      expect(reduce(frozen, { t: "settled", photo: "p1" })).toBe(frozen);
      expect(reduce(closed, { t: "settled", photo: "p1" })).toBe(closed);
    });
    it("does not outlive the sheet: cancel closes it, and a second keep while held is a no-op", () => {
      expect(reduce(held, { t: "cancel" })).toEqual({ phase: "closed" });
      expect(reduce(held, { t: "keep", photo: "p2" })).toBe(held);
    });
  });

  it("retake returns to aiming without closing, so the stream is reused", () => {
    expect(reduce(frozen, { t: "retake" }).phase).toBe("aiming");
  });

  it("cancel closes from every live phase", () => {
    for (const s of [{ phase: "opening" } as const, aiming, frozen]) {
      expect(reduce(s, { t: "cancel" }).phase).toBe("closed");
    }
  });

  it("a vanished device and an open error both land in failed, carrying why", () => {
    expect(reduce(aiming, { t: "gone" })).toEqual({ phase: "failed", failure: "gone" });
    expect(reduce({ phase: "opening" }, { t: "error", failure: "denied" }))
      .toEqual({ phase: "failed", failure: "denied" });
  });

  it("retry re-opens from failed, and cancel leaves it", () => {
    const failed = reduce(aiming, { t: "gone" });
    expect(reduce(failed, { t: "retry" }).phase).toBe("opening");
    expect(reduce(failed, { t: "cancel" }).phase).toBe("closed");
  });
});

describe("CAMERA_DEVICE_KEY", () => {
  it("uses the app's localStorage prefix, shared by both webviews", () => {
    expect(CAMERA_DEVICE_KEY).toBe("arvid-capture.cameraDeviceId");
  });
});
