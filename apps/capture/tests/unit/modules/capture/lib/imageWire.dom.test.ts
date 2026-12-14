// @vitest-environment jsdom
// The browser half of imageWire (MEE-214 slice 2): the <img>/object-URL decode
// and the canvas JPEG encode. jsdom has no image decoder and no canvas
// backend, so both primitives are stubbed at the DOM boundary and the test
// pins the CALL sequence — which is where the two real traps live: a
// transparent PNG drawn onto an unfilled canvas encodes as black, and an
// object URL never revoked is a leak per photo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { domWireDeps, type DecodedImage } from "@/modules/capture/lib/imageWire";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

describe("domWireDeps.decode", () => {
  const created: Blob[] = [];
  let revoked: string[] = [];
  let decodeCalls = 0;
  let decodedBeforeRevoke = false;

  beforeEach(() => {
    created.length = 0; revoked = []; decodeCalls = 0; decodedBeforeRevoke = false;
    vi.stubGlobal("Image", class {
      src = "";
      naturalWidth = 3024;
      naturalHeight = 1964;
      async decode() { decodeCalls += 1; decodedBeforeRevoke = revoked.length === 0; }
    });
    URL.createObjectURL = vi.fn((b: Blob) => { created.push(b); return "blob:test/1"; });
    URL.revokeObjectURL = vi.fn((u: string) => { revoked.push(u); });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("wraps the bytes in a Blob of the given mime, decodes through an <img>, reports the natural size, and revokes the URL only after the decode", async () => {
    const out = await domWireDeps.decode(PNG, "image/png");
    expect(created).toHaveLength(1);
    expect(created[0].type).toBe("image/png");
    expect(created[0].size).toBe(PNG.byteLength);
    expect(decodeCalls).toBe(1);
    expect(decodedBeforeRevoke).toBe(true);
    expect(revoked).toEqual(["blob:test/1"]);
    expect(out.width).toBe(3024);
    expect(out.height).toBe(1964);
    expect((out.source as { src: string }).src).toBe("blob:test/1");
  });

  it("revokes the URL even when the decode rejects, and lets the rejection through", async () => {
    vi.stubGlobal("Image", class {
      src = "";
      async decode() { throw new Error("EncodingError"); }
    });
    await expect(domWireDeps.decode(PNG, "image/png")).rejects.toThrow("EncodingError");
    expect(revoked).toEqual(["blob:test/1"]);
  });
});

describe("domWireDeps.encodeJpeg", () => {
  const calls: string[] = [];
  let ctx: Record<string, unknown> | null;
  let blobOut: Blob | null;
  let canvasDims: { width?: number; height?: number } = {};
  const source = {} as CanvasImageSource;
  const image: DecodedImage = { width: 3024, height: 1964, source };

  beforeEach(() => {
    calls.length = 0; canvasDims = {};
    blobOut = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" });
    ctx = {
      fillStyle: "",
      fillRect: vi.fn((...a: unknown[]) => { calls.push(`fillRect(${a.join(",")}) fill=${(ctx as { fillStyle: string }).fillStyle}`); }),
      drawImage: vi.fn((src: unknown, ...a: unknown[]) => { calls.push(`drawImage(${src === source ? "source" : "?"},${a.join(",")})`); }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      canvasDims = { width: this.width, height: this.height };
      return ctx as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb, type, quality) {
      calls.push(`toBlob(${String(type)},${String(quality)})`);
      cb(blobOut);
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("sizes the canvas to the target, fills it WHITE before drawing the image scaled into it, and encodes as image/jpeg at the given quality", async () => {
    const out = await domWireDeps.encodeJpeg(image, 1600, 1039, 0.85);
    expect(canvasDims).toEqual({ width: 1600, height: 1039 });
    expect(calls).toEqual([
      "fillRect(0,0,1600,1039) fill=#ffffff",
      "drawImage(source,0,0,1600,1039)",
      "toBlob(image/jpeg,0.85)",
    ]);
    expect(Array.from(out)).toEqual([0xff, 0xd8, 0xff, 0xe0]);
  });

  it("throws when the canvas yields no 2D context, and when toBlob yields null — never a silent empty image", async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => null);
    await expect(domWireDeps.encodeJpeg(image, 10, 10, 0.5)).rejects.toThrow(/2d context/);
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
    blobOut = null;
    await expect(domWireDeps.encodeJpeg(image, 10, 10, 0.5)).rejects.toThrow(/toBlob/);
  });
});
