// The app wears Arvid's own icon, not Tauri's default, and the open build inherits it.
// Arvid Staging wears the same drawing on an orange tile, made by staging-icon.mjs.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ORANGE, TILE, recolour } from "../../../staging-icon.mjs";

// sha256 of each file in Tauri's default icon set (icon.png, 32x32.png, 128x128.png, 128x128@2x.png, icon.icns, icon.ico).
const TAURI_DEFAULT_ICON_SHA256 = new Set([
  "273cd669e07c455ad1c7c095890a37984652157cee73128a867300067dfb80e7",
  "1c6782dc65c8111c12cbc1882a0fea5e71ab8e51b18da2ce9580f5c88860ed02",
  "19b4fec485db7df51a691fcce72a3dd6f983e754fc4262da7154e4a4c688f69e",
  "6c7660390d65217fe8de0892862254f47aee77e0af7096c75b8bfe168c5403f7",
  "3dc10493b7de48a61de58f768f8a5708d3a44a068c148cedf0502b9b9b71ba5d",
  "392206b573a809997f3ff16fe68f456a52e931c372107eade9572b329bbe3321",
]);
const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

// Decode an 8-bit RGBA, non-interlaced PNG into raw pixels (no PNG library in the repo).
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
const readJson = (rel: string) => JSON.parse(readFileSync(path(rel), "utf-8"));

describe("the app icon", () => {
  it("icon.png and every bundle.icon file is not Tauri's default", () => {
    const icons: string[] = readJson("../../../src-tauri/tauri.conf.json").bundle.icon;
    for (const f of new Set(["icons/icon.png", ...icons])) {
      const sha = createHash("sha256").update(readFileSync(path(`../../../src-tauri/${f}`))).digest("hex");
      expect(TAURI_DEFAULT_ICON_SHA256.has(sha), f).toBe(false);
    }
  });

  it("every bundle.icon path in tauri.conf.json exists", () => {
    const icons: string[] = readJson("../../../src-tauri/tauri.conf.json").bundle.icon;
    expect(icons.length).toBeGreaterThan(0);
    for (const i of icons) expect(existsSync(path(`../../../src-tauri/${i}`)), i).toBe(true);
  });

  it("the open build sets no bundle.icon, so it uses the same icon", () => {
    expect(readJson("../../../tauri.open.conf.json").bundle?.icon).toBeUndefined();
  });

  it("the icon's drawing is white, not cream", () => {
    const { width, height, px } = decodeRgbaPng(readFileSync(path("../../../src-tauri/icons/icon.png")));
    let opaque = 0;
    let white = 0;
    for (let y = Math.floor(height * 0.2); y < height * 0.8; y++) {
      for (let x = Math.floor(width * 0.2); x < width * 0.8; x++) {
        const o = (y * width + x) * 4;
        if (px[o + 3] !== 255) continue;
        opaque++;
        if (px[o] >= 250 && px[o + 1] >= 250 && px[o + 2] >= 250) white++;
      }
    }
    expect(opaque).toBeGreaterThan(0);
    expect(white / opaque).toBeGreaterThanOrEqual(0.02);
  });

  it("Arvid Staging's icon is production's drawing on an orange tile, made by the committed recolour", () => {
    expect(TILE).toEqual([51, 73, 89]);
    expect(ORANGE).toEqual([194, 87, 26]);
    const file = readFileSync(path("../../../src-tauri/icons-staging/icon.png"));
    expect(createHash("sha256").update(file).digest("hex")).toBe(
      "6add2062beb2f8ce79224b3bcdc29e2812df272298a5be72681375649e65a4a9",
    );
    const prod = decodeRgbaPng(readFileSync(path("../../../src-tauri/icons/icon.png")));
    const staging = decodeRgbaPng(file);
    expect([staging.width, staging.height]).toEqual([prod.width, prod.height]);
    expect(staging.px.equals(recolour(prod.px)), "every pixel is the recolour of production's").toBe(true);
    const o = (100 * staging.width + 100) * 4;
    expect([...staging.px.subarray(o, o + 4)], "the tile").toEqual([194, 87, 26, 255]);
  }, 30_000);

  it("every Arvid Staging icon file exists and is neither production's nor Tauri's default", () => {
    const sha = (rel: string) => createHash("sha256").update(readFileSync(path(`../../../src-tauri/${rel}`))).digest("hex");
    const production = new Set(["icons/icon.png", ...readJson("../../../src-tauri/tauri.conf.json").bundle.icon].map(sha));
    const staging: string[] = readJson("../../../tauri.staging.conf.json").bundle.icon;
    expect(staging.length).toBeGreaterThan(0);
    for (const f of new Set(["icons-staging/icon.png", ...staging])) {
      expect(existsSync(path(`../../../src-tauri/${f}`)), f).toBe(true);
      expect(TAURI_DEFAULT_ICON_SHA256.has(sha(f)), f).toBe(false);
      expect(production.has(sha(f)), f).toBe(false);
    }
  });

  it("the recolour turns the tile orange and keeps white, black, alpha and its input", () => {
    const input = Buffer.from([51, 73, 89, 255, 255, 255, 255, 255, 0, 0, 0, 128, 51, 73, 89, 0]);
    const before = Buffer.from(input);
    const out = recolour(input);
    expect([...out]).toEqual([194, 87, 26, 255, 255, 255, 255, 255, 0, 0, 0, 128, 194, 87, 26, 0]);
    expect(input.equals(before), "the input is left as it was").toBe(true);
    expect(out).not.toBe(input);
  });
});
