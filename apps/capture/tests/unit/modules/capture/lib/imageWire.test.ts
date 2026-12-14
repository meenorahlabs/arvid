// What goes on the wire for a photo (MEE-214 slice 2, the describer wiring).
// The file on disk is the ORIGINAL bytes — the hook writes them before the
// describer ever sees them — and this module decides what a copy small enough
// for the gateway looks like. Pure over injected decode/encode primitives; the
// DOM defaults are tested in imageWire.dom.test.ts.
import { describe, expect, it, vi } from "vitest";
import {
  GATEWAY_MAX_BODY_BYTES, SERVER_IMAGE_CAP_BYTES, WIRE_IMAGE_BUDGET_BYTES, WIRE_RUNGS,
  WireImageError, encodeForWire, fitWithin,
  type DecodedImage, type WireDeps,
} from "@/modules/capture/lib/imageWire";
import { NAME_MAX_CHARS, TAIL_MAX_CHARS, TAIL_MAX_LINES } from "@/modules/capture/lib/visionApi";

const bytesOf = (n: number, fill = 7) => new Uint8Array(n).fill(fill);

/** A decode that reports the given size; an encoder whose output size is
 *  decided by the test, per (width, height, quality). */
function fakeDeps(
  size: { width: number; height: number },
  sizeFor: (w: number, h: number, q: number) => number,
): WireDeps & { decode: ReturnType<typeof vi.fn>; encodeJpeg: ReturnType<typeof vi.fn> } {
  const image: DecodedImage = { ...size, source: {} as CanvasImageSource };
  return {
    decode: vi.fn(async () => image),
    encodeJpeg: vi.fn(async (_img: DecodedImage, w: number, h: number, q: number) => bytesOf(sizeFor(w, h, q), 9)),
  };
}

describe("the budget", () => {
  it("the two platform limits are their sources' numbers — the gateway's fly-replay 900 000 and vision.py's 600 KiB — not whatever this file says", () => {
    // Neither is read by production code (the budget below is what runs), so
    // without these literals a drift here would leave every test green.
    expect(GATEWAY_MAX_BODY_BYTES).toBe(900_000);
    expect(SERVER_IMAGE_CAP_BYTES).toBe(614_400);
  });

  it("sits under the server's decoded-image cap, and a budget-sized image plus the largest allowed context fits the gateway body limit at JSON's worst byte class", () => {
    expect(WIRE_IMAGE_BUDGET_BYTES).toBeLessThan(SERVER_IMAGE_CAP_BYTES);
    // base64 grows 4/3. JSON.stringify's most expensive code point is a C0
    // control or lone surrogate — `\uXXXX`, 6 bytes — so the tail is
    // 20 × 500 × 6 plus its quotes and commas, name and topic 200 × 6 each
    // plus their keys, and the fixed framing. (A 4-byte model understates by
    // ~21 KB; the conclusion still holds, this just says so honestly.)
    const base64Chars = Math.ceil(WIRE_IMAGE_BUDGET_BYTES / 3) * 4;
    const worstContext = TAIL_MAX_LINES * (TAIL_MAX_CHARS * 6 + 3) + 2 * (NAME_MAX_CHARS * 6 + 12) + 120;
    expect(worstContext).toBeGreaterThan(62_000);
    expect(base64Chars + worstContext).toBeLessThan(GATEWAY_MAX_BODY_BYTES);
  });

  it("the rungs descend: a later rung never produces a larger image than an earlier one", () => {
    expect(WIRE_RUNGS.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < WIRE_RUNGS.length; i++) {
      expect(WIRE_RUNGS[i].maxEdge).toBeLessThanOrEqual(WIRE_RUNGS[i - 1].maxEdge);
      expect(WIRE_RUNGS[i].quality).toBeLessThanOrEqual(WIRE_RUNGS[i - 1].quality);
      expect(WIRE_RUNGS[i]).not.toEqual(WIRE_RUNGS[i - 1]);
    }
  });
});

describe("fitWithin", () => {
  it("scales the LONGER edge down to maxEdge, keeps the aspect, never upscales, never reaches 0", () => {
    expect(fitWithin(3200, 2000, 1600)).toEqual({ width: 1600, height: 1000 });
    expect(fitWithin(2000, 3200, 1600)).toEqual({ width: 1000, height: 1600 });
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });     // already inside: untouched
    expect(fitWithin(1600, 1600, 1600)).toEqual({ width: 1600, height: 1600 });
    expect(fitWithin(2999, 1, 1000)).toEqual({ width: 1000, height: 1 });      // rounds, floors at 1
  });
});

describe("encodeForWire", () => {
  it("under budget: the original bytes, the original mime, untouched — nothing is decoded", async () => {
    const deps = fakeDeps({ width: 4000, height: 3000 }, () => 1);
    const original = bytesOf(WIRE_IMAGE_BUDGET_BYTES);
    const out = await encodeForWire(original, "image/png", deps);
    expect(out.bytes).toBe(original);         // identity: not a copy
    expect(out.mime).toBe("image/png");
    expect(out.reencoded).toBe(false);
    expect(deps.decode).not.toHaveBeenCalled();
    expect(deps.encodeJpeg).not.toHaveBeenCalled();
  });

  it("over budget: decodes once, walks the rungs in order, and returns the first JPEG that fits — at that rung's dimensions", async () => {
    // A 4000×3000 screenshot: the first rung (1600 long edge) is still too
    // big at its first quality; the second attempt fits.
    const deps = fakeDeps({ width: 4000, height: 3000 }, (_w, _h, q) =>
      q === WIRE_RUNGS[0].quality ? WIRE_IMAGE_BUDGET_BYTES + 1 : WIRE_IMAGE_BUDGET_BYTES);
    const original = bytesOf(WIRE_IMAGE_BUDGET_BYTES + 1, 1);
    const out = await encodeForWire(original, "image/png", deps);
    expect(deps.decode).toHaveBeenCalledTimes(1);
    // Identity, not toHaveBeenCalledWith: a deep equal walks 460 KB element
    // by element (1.5 s alone, a timeout under load), and identity is the
    // stronger claim anyway.
    expect(deps.decode.mock.calls[0][0]).toBe(original);
    expect(deps.decode.mock.calls[0][1]).toBe("image/png");
    expect(deps.encodeJpeg).toHaveBeenCalledTimes(2);
    const first = fitWithin(4000, 3000, WIRE_RUNGS[0].maxEdge);
    expect(deps.encodeJpeg.mock.calls[0].slice(1)).toEqual([first.width, first.height, WIRE_RUNGS[0].quality]);
    const second = fitWithin(4000, 3000, WIRE_RUNGS[1].maxEdge);
    expect(deps.encodeJpeg.mock.calls[1].slice(1)).toEqual([second.width, second.height, WIRE_RUNGS[1].quality]);
    // Sizes and a content probe, not a deep equal: vitest walks a typed
    // array element by element, and 460 KB of that is a 10 s test.
    expect(out).toMatchObject({ mime: "image/jpeg", reencoded: true, width: second.width, height: second.height });
    expect(out.bytes.byteLength).toBe(WIRE_IMAGE_BUDGET_BYTES);
    expect(out.bytes.every((b) => b === 9)).toBe(true);        // the encoder's output, not the input
    // The caller's bytes are what they were: the disk copy is never touched.
    expect(original.byteLength).toBe(WIRE_IMAGE_BUDGET_BYTES + 1);
    expect(original.every((b) => b === 1)).toBe(true);
  });

  it("every rung tried and none fits: too-large, after the LAST rung", async () => {
    const deps = fakeDeps({ width: 4000, height: 3000 }, () => WIRE_IMAGE_BUDGET_BYTES + 1);
    await expect(encodeForWire(bytesOf(WIRE_IMAGE_BUDGET_BYTES + 1), "image/jpeg", deps))
      .rejects.toMatchObject({ reason: "too-large" });
    expect(deps.encodeJpeg).toHaveBeenCalledTimes(WIRE_RUNGS.length);
    const last = WIRE_RUNGS[WIRE_RUNGS.length - 1];
    const dims = fitWithin(4000, 3000, last.maxEdge);
    expect(deps.encodeJpeg.mock.calls.at(-1)!.slice(1)).toEqual([dims.width, dims.height, last.quality]);
  });

  it("a decode failure is 'decode' and no encode is attempted; an encode failure is 'encode' — both WireImageError", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = fakeDeps({ width: 1, height: 1 }, () => 1);
    bad.decode.mockRejectedValueOnce(new Error("not an image"));
    const e1 = await encodeForWire(bytesOf(WIRE_IMAGE_BUDGET_BYTES + 1), "image/png", bad).catch((e) => e);
    expect(e1).toBeInstanceOf(WireImageError);
    expect(e1.reason).toBe("decode");
    expect(bad.encodeJpeg).not.toHaveBeenCalled();

    const worse = fakeDeps({ width: 4000, height: 3000 }, () => 1);
    worse.encodeJpeg.mockRejectedValueOnce(new Error("no 2d context"));
    const e2 = await encodeForWire(bytesOf(WIRE_IMAGE_BUDGET_BYTES + 1), "image/png", worse).catch((e) => e);
    expect(e2).toBeInstanceOf(WireImageError);
    expect(e2.reason).toBe("encode");
    warn.mockRestore();
  });
});
