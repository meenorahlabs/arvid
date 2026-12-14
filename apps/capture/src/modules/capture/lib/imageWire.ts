// apps/capture/src/modules/capture/lib/imageWire.ts
// What a photo looks like ON THE WIRE (MEE-214 slice 2). Two hard limits sit
// between a pasted screenshot and the describer: the gateway refuses bodies
// over 900 000 bytes (a Fly `fly-replay` platform limit, from Content-Length),
// and the server caps the DECODED image at 600 KiB (routers/vision.py
// IMAGE_CAP_BYTES, 413 + maxBytes). A Retina screenshot is routinely 4–13 MB as
// PNG, so without this the first real call 413s.
//
// DECISION — the disk keeps the ORIGINAL, the wire gets a copy. The hook
// (useVisualContext) writes the bytes it was handed to photo_NN.<ext> BEFORE
// the describer runs, and the seam hands the describer those same bytes: this
// module can only ever shape the copy that goes out. The original is what
// syncs: photo_NN.jpg|png is in the meeting whitelist on both sides
// (packages/core/src/lib/meeting-sync.ts NAME_RE; the server's own, with a
// 64 MiB cap and create-only), so the full-resolution file is what lands on
// the bucket and is exactly what would let a better model re-describe the
// meeting later; a lossy 1600 px JPEG on disk would throw that away for a
// limit that belongs to today's transport. Re-encoding is therefore a WIRE
// concern, done here, in the webview's canvas, and only when the original
// does not already fit.
//
// The budget is deliberately under both caps: 450 KiB raw → 614 400 base64
// chars, plus the largest context the server accepts (20 × 500 chars, name and
// topic 200 each, every character 4 bytes in UTF-8) is ~656 KB, well inside
// 900 000. The rungs walk down from 1600 px on the long edge — the working
// resolution of every current vision model, so a larger image buys nothing —
// through lower JPEG quality and smaller edges; the first that fits is sent.
export const GATEWAY_MAX_BODY_BYTES = 900_000;
export const SERVER_IMAGE_CAP_BYTES = 600 * 1024;
export const WIRE_IMAGE_BUDGET_BYTES = 450 * 1024;

export interface WireRung { maxEdge: number; quality: number }
export const WIRE_RUNGS: readonly WireRung[] = [
  { maxEdge: 1600, quality: 0.85 },
  { maxEdge: 1600, quality: 0.7 },
  { maxEdge: 1280, quality: 0.7 },
  { maxEdge: 1024, quality: 0.6 },
  { maxEdge: 800, quality: 0.5 },
];

export interface DecodedImage {
  width: number;
  height: number;
  source: CanvasImageSource;
}

/** The two browser primitives, injectable so the ladder is testable without a
 *  canvas (jsdom has none). */
export interface WireDeps {
  decode: (bytes: Uint8Array, mime: string) => Promise<DecodedImage>;
  encodeJpeg: (image: DecodedImage, width: number, height: number, quality: number) => Promise<Uint8Array>;
}

export interface WireImage {
  bytes: Uint8Array;
  mime: string;
  reencoded: boolean;
  width?: number;
  height?: number;
}

export type WireImageFailure = "decode" | "encode" | "too-large";

export class WireImageError extends Error {
  readonly reason: WireImageFailure;
  constructor(reason: WireImageFailure) {
    super(`image wire: ${reason}`);
    this.name = "WireImageError";
    this.reason = reason;
  }
}

/** Scale so the LONGER edge is at most `maxEdge`; never upscale; never 0. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** The browser implementation: an <img> over an object URL for the decode
 *  (honours EXIF orientation like the rest of the page does), a 2D canvas for
 *  the encode. The canvas is filled WHITE before the draw: JPEG has no alpha,
 *  and a transparent PNG drawn onto a fresh (transparent black) canvas encodes
 *  its transparent areas as black. */
export const domWireDeps: WireDeps = {
  async decode(bytes, mime) {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { width: img.naturalWidth, height: img.naturalHeight, source: img };
    } finally {
      URL.revokeObjectURL(url);
    }
  },
  async encodeJpeg(image, width, height, quality) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image.source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("toBlob returned null");
    return new Uint8Array(await blob.arrayBuffer());
  },
};

/** The bytes to send for `bytes`: the original when it already fits (same
 *  object, same mime — the most faithful copy there is), otherwise the first
 *  rung's JPEG that does. Rejects with a WireImageError. */
export async function encodeForWire(
  bytes: Uint8Array, mime: string, deps: WireDeps = domWireDeps,
): Promise<WireImage> {
  if (bytes.byteLength <= WIRE_IMAGE_BUDGET_BYTES) return { bytes, mime, reencoded: false };
  let image: DecodedImage;
  try {
    image = await deps.decode(bytes, mime);
  } catch (e) {
    console.warn("[imageWire] decode failed:", e);
    throw new WireImageError("decode");
  }
  for (const rung of WIRE_RUNGS) {
    const { width, height } = fitWithin(image.width, image.height, rung.maxEdge);
    let out: Uint8Array;
    try {
      out = await deps.encodeJpeg(image, width, height, rung.quality);
    } catch (e) {
      console.warn("[imageWire] encode failed:", e);
      throw new WireImageError("encode");
    }
    if (out.byteLength <= WIRE_IMAGE_BUDGET_BYTES) {
      return { bytes: out, mime: "image/jpeg", reencoded: true, width, height };
    }
  }
  throw new WireImageError("too-large");
}
