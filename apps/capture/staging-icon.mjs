// Makes src-tauri/icons-staging/icon.png (Arvid Staging's icon) from production's src-tauri/icons/icon.png:
// the same drawing on an orange tile instead of the slate one.
// Regenerate with: node staging-icon.mjs, then `npx tauri icon src-tauri/icons-staging/icon.png -o <scratch folder>`
// and copy 32x32.png, 128x128.png, 128x128@2x.png, icon.icns and icon.ico into icons-staging/.
// The icon test re-runs `recolour` on production's pixels and compares every pixel.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

export const TILE = [51, 73, 89];
export const ORANGE = [194, 87, 26];

// Returns a new buffer: the tile becomes orange, white and black stay, values between move in proportion.
export function recolour(px) {
  const out = Buffer.alloc(px.length);
  for (let i = 0; i < px.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const p = px[i + c];
      const s = TILE[c];
      const t = ORANGE[c];
      out[i + c] = p <= s ? Math.round((p * t) / s) : Math.round(t + ((p - s) * (255 - t)) / (255 - s));
    }
    out[i + 3] = px[i + 3];
  }
  return out;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function decodePng(buf) {
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (buf[24] !== 8 || buf[25] !== 6 || buf[28] !== 0) throw new Error("icon.png is not an 8-bit RGBA, non-interlaced PNG");
  const idat = [];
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
      px[y * stride + i] = (x + [0, left, up, (left + up) >> 1, paeth][filter]) & 255;
    }
  }
  return { width, height, px };
}

function encodePng(width, height, px) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) px.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const here = dirname(fileURLToPath(import.meta.url));
  try {
    const { width, height, px } = decodePng(readFileSync(join(here, "src-tauri/icons/icon.png")));
    const png = encodePng(width, height, recolour(px));
    const dir = join(here, "src-tauri/icons-staging");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "icon.png"), png);
    console.log(join(dir, "icon.png"), createHash("sha256").update(png).digest("hex"));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
