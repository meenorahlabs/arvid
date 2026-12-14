// @vitest-environment jsdom
// The browser half of the camera (MEE-226): the canvas grab that produces the
// permanent file, and the <video> attach. jsdom has no canvas backend and
// cannot play video, so both primitives are stubbed at the DOM boundary and
// the test pins the CALL SHAPE — which is where the traps live: a canvas sized
// to anything but the track's own dimensions silently rescales the only copy
// of the frame that will ever exist, and a play() that never settles would
// strand the viewfinder with the camera light on and no way out.
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAMERA_JPEG_QUALITY, domCameraDeps } from "@/modules/capture/lib/cameraCapture";

interface FakeCanvas {
  width: number; height: number;
  getContext: ReturnType<typeof vi.fn>;
  toBlob: ReturnType<typeof vi.fn>;
}

function stubCanvas(): { canvas: FakeCanvas; drawn: unknown[][] } {
  const drawn: unknown[][] = [];
  const canvas: FakeCanvas = {
    width: 0, height: 0,
    getContext: vi.fn(() => ({ drawImage: (...a: unknown[]) => { drawn.push(a); } })),
    toBlob: vi.fn((cb: (b: Blob | null) => void) => cb(new Blob(["jpeg"], { type: "image/jpeg" }))),
  };
  vi.spyOn(document, "createElement").mockReturnValue(canvas as unknown as HTMLElement);
  return { canvas, drawn };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("domCameraDeps.grabJpeg", () => {
  it("sizes the canvas to the track's own dimensions — never a fixed size", async () => {
    const { canvas, drawn } = stubCanvas();
    const video = { videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;

    await domCameraDeps.grabJpeg(video);

    expect(canvas.width).toBe(1920);
    expect(canvas.height).toBe(1080);
    expect(drawn).toEqual([[video, 0, 0, 1920, 1080]]);
  });

  // A camera frame has NO original — this quality is the only copy forever.
  it("encodes JPEG at the declared quality", async () => {
    const { canvas } = stubCanvas();
    await domCameraDeps.grabJpeg({ videoWidth: 640, videoHeight: 480 } as HTMLVideoElement);

    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", CAMERA_JPEG_QUALITY);
    expect(CAMERA_JPEG_QUALITY).toBe(0.92);
  });

  it("rejects rather than resolving null when the encoder gives nothing back", async () => {
    const { canvas } = stubCanvas();
    canvas.toBlob.mockImplementation((cb: (b: Blob | null) => void) => cb(null));

    await expect(domCameraDeps.grabJpeg({ videoWidth: 4, videoHeight: 4 } as HTMLVideoElement))
      .rejects.toThrow();
  });
});

describe("domCameraDeps.attach", () => {
  it("attaches the stream and awaits play()", async () => {
    const play = vi.fn(() => Promise.resolve());
    const video = { play } as unknown as HTMLVideoElement;
    const stream = {} as MediaStream;

    await domCameraDeps.attach(video, stream);

    expect(video.srcObject).toBe(stream);
    expect(play).toHaveBeenCalledOnce();
  });

  // Measured in the spike: play() resolved every time in WebKit. It is raced
  // anyway because a promise that never settles would strand the viewfinder.
  it("gives up on a play() that never settles instead of hanging forever", async () => {
    vi.useFakeTimers();
    const video = { play: () => new Promise<void>(() => {}) } as unknown as HTMLVideoElement;

    const done = domCameraDeps.attach(video, {} as MediaStream);
    await vi.advanceTimersByTimeAsync(3100);
    await expect(done).resolves.toBeUndefined();
    vi.useRealTimers();
  });
});
