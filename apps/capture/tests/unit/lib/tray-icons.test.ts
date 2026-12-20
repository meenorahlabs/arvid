// The menu bar icon (Mac) and the tray icon (Windows): three small PNGs, each made by one written command from Arvid's
// small mark. The Mac file is black at any opacity, because macOS
// paints a template image in the menu bar's own colour; the Windows files are the mark in cream on a rounded slate
// tile, or on Arvid Staging's orange tile, and nothing else. Rust takes them in with `tauri::include_image!`, which
// reads only an 8-bit RGBA PNG, and draws the recording dot into a copy (src-tauri/src/tray_tests.rs).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ORANGE } from "../../../staging-icon.mjs";

const file = (name: string) => readFileSync(fileURLToPath(new URL(`../../../src-tauri/icons-tray/${name}`, import.meta.url)));
const SLATE = [0x31, 0x47, 0x53];
const CREAM = [0xf0, 0xed, 0xdf];

// Decode an 8-bit RGBA, non-interlaced PNG into raw pixels (no PNG library in the repo; app-icon.test.ts's reader).
function decodeRgbaPng(buf: Buffer) {
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  expect([buf[24], buf[25], buf[28]], "bit depth 8, colour type 6, not interlaced").toEqual([8, 6, 0]);
  const idat: Buffer[] = [];
  for (let at = 8; at < buf.length; ) {
    const len = buf.readUInt32BE(at);
    if (buf.toString("latin1", at + 4, at + 8) === "IDAT") idat.push(buf.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const left = i >= 4 ? px[y * stride + i - 4] : 0;
      const up = y > 0 ? px[(y - 1) * stride + i] : 0;
      const upLeft = y > 0 && i >= 4 ? px[(y - 1) * stride + i - 4] : 0;
      const p = left + up - upLeft;
      const paeth = [left, up, upLeft].reduce((a, b) => (Math.abs(p - b) < Math.abs(p - a) ? b : a));
      const predict = [0, left, up, (left + up) >> 1, paeth][filter];
      px[y * stride + i] = (x + predict) & 255;
    }
  }
  return { width, height, px };
}
type Png = ReturnType<typeof decodeRgbaPng>;
const at = (img: Png, x: number, y: number) => [...img.px.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
const pixels = (img: Png) =>
  Array.from({ length: img.width * img.height }, (_, i) => ({ x: i % img.width, y: Math.floor(i / img.width), p: [...img.px.subarray(i * 4, i * 4 + 4)] }));
const sameColour = (p: number[], c: readonly number[]) => p[0] === c[0] && p[1] === c[1] && p[2] === c[2];

describe("the menu bar and tray icons", () => {
  it("each file is an 8-bit RGBA PNG of its size: the Mac one 31 × 36, the two Windows ones 32 × 32", () => {
    for (const [name, w, h] of [["menu-bar.png", 31, 36], ["tray.png", 32, 32], ["tray-staging.png", 32, 32]] as const) {
      const img = decodeRgbaPng(file(name));
      expect([img.width, img.height], name).toEqual([w, h]);
      expect(img.px.length, name).toBe(w * h * 4);
    }
  });

  it("each file is the one its written command makes", () => {
    const sha = (name: string) => createHash("sha256").update(file(name)).digest("hex");
    expect(sha("menu-bar.png")).toBe("45337c333618e61f40d50c8591e76b9b7f35f7102093026909d86fcf8a00c131");
    expect(sha("tray.png")).toBe("a830034f177dcb1c937cc8c0012900bb683d21475571b3059f0a1df679bd727e");
    expect(sha("tray-staging.png")).toBe("46a9fd9dae3c0d26ec4ca68012ed809b0d4a384c86f26640473d39d16c845c5c");
  });

  it("the Mac file is only black at any opacity: solid where the mark is, clear around it", () => {
    const all = pixels(decodeRgbaPng(file("menu-bar.png")));
    expect(all.filter(({ p }) => !sameColour(p, [0, 0, 0])), "no colour but black: macOS paints a template in the menu bar's colour").toEqual([]);
    expect(all.filter(({ p }) => p[3] === 255), "the mark's solid strokes").toHaveLength(136);
    expect(all.filter(({ p }) => p[3] === 0), "clear around the mark").toHaveLength(413);
  });

  for (const [name, tile, edition] of [["tray.png", SLATE, "production's slate"], ["tray-staging.png", ORANGE, "Arvid Staging's orange"]] as const) {
    it(`${name}: ${edition} tile fills the square to every edge, and its rounded corners are only the tile's colour`, () => {
      const img = decodeRgbaPng(file(name));
      for (const [x, y] of [[16, 0], [0, 16], [31, 16], [16, 31], [6, 0], [25, 31], [0, 6], [31, 25]]) {
        expect(at(img, x, y), `no clear margin: the tile reaches the edge at (${x}, ${y})`).toEqual([...tile, 255]);
      }
      for (const [x, y] of [[0, 0], [31, 0], [0, 31], [31, 31]]) expect(at(img, x, y)[3], `the corner (${x}, ${y}) is round`).toBe(0);
      const all = pixels(img);
      expect(all.filter(({ p }) => p[3] === 0), "the clear corner pixels").toHaveLength(24);
      const soft = all.filter(({ p }) => p[3] > 0 && p[3] < 255);
      expect(soft, "the soft corner pixels").toHaveLength(40);
      expect(soft.filter(({ p }) => !sameColour(p, tile)), "a soft corner is the tile at part opacity, never a ripple colour").toEqual([]);
    });

    it(`${name}: the mark is cream, 26 px tall and 22 wide in the middle, and every pixel is the tile, cream or a blend of the two`, () => {
      const all = pixels(decodeRgbaPng(file(name)));
      const mark = all.filter(({ p }) => !sameColour(p, tile));
      const xs = mark.map(({ x }) => x);
      const ys = mark.map(({ y }) => y);
      expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], "x 5-26 and y 3-28: 22 × 26, centred").toEqual([5, 26, 3, 28]);
      expect(mark.filter(({ p }) => sameColour(p, CREAM)).length, "solid cream strokes").toBeGreaterThanOrEqual(40);
      const most = [0, 1, 2].reduce((a, b) => (Math.abs(CREAM[b] - tile[b]) > Math.abs(CREAM[a] - tile[a]) ? b : a));
      for (const { x, y, p } of all) {
        const k = (p[most] - tile[most]) / (CREAM[most] - tile[most]);
        expect(k >= 0 && k <= 1, `(${x}, ${y}) ${p}: between the tile and cream`).toBe(true);
        for (const c of [0, 1, 2]) {
          expect(Math.abs(p[c] - (tile[c] + k * (CREAM[c] - tile[c]))), `(${x}, ${y}) ${p}: on the line from the tile to cream`).toBeLessThanOrEqual(1);
        }
      }
    });
  }

  it("production's tile and Arvid Staging's carry the same mark at the same places and the same opacities", () => {
    const slate = decodeRgbaPng(file("tray.png"));
    const orange = decodeRgbaPng(file("tray-staging.png"));
    const shape = (img: Png, tile: readonly number[]) => pixels(img).filter(({ p }) => !sameColour(p, tile)).map(({ x, y }) => `${x},${y}`);
    expect(shape(orange, ORANGE)).toEqual(shape(slate, SLATE));
    expect(shape(slate, SLATE).length, "the mark is there to compare").toBe(385);
    expect(pixels(orange).map(({ p }) => p[3])).toEqual(pixels(slate).map(({ p }) => p[3]));
    expect([...ORANGE], "Arvid Staging's orange is its app icon's").toEqual([194, 87, 26]);
  });
});
