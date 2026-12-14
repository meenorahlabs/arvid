// When an added sound file or photo was made. Each reader looks at a small part of the file and gives up quietly.

const MP4_EPOCH_SECONDS = 2_082_844_800;   // 1904-01-01 to 1970-01-01
const MAX_BOXES = 64;
const EXIF_WINDOW = 600_000;

export interface SoundDate { date: Date; how: "inside" | "name" | "saved" | "none" }

const plausible = (d: Date, now: Date) => d.getFullYear() >= 2000 && d.getTime() <= now.getTime();

/** A date made of these parts, or null when one is out of range (31 February, month 99). */
function made(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): Date | null {
  const out = new Date(y, mo - 1, d, h, mi, s);
  const same = out.getFullYear() === y && out.getMonth() === mo - 1 && out.getDate() === d && out.getHours() === h && out.getMinutes() === mi && out.getSeconds() === s;
  return same ? out : null;
}

async function bytesAt(file: Blob, at: number, length: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(at, at + length).arrayBuffer());
}

const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const tag = (b: Uint8Array, at: number) => String.fromCharCode(...b.slice(at, at + 4));

/** The time in the `moov`/`mvhd` box of an m4a or 3gp: the boxes are walked by their sizes, 16 bytes read of each. */
async function insideTime(file: Blob): Promise<Date | null> {
  let at = 0;
  for (let i = 0; i < MAX_BOXES && at < file.size; i += 1) {
    const head = await bytesAt(file, at, 16);
    if (head.length < 8) return null;
    // A size of 1 says the real size follows the name, in 64 bits.
    const size = u32(head, 0) === 1 ? u32(head, 8) * 2 ** 32 + u32(head, 12) : u32(head, 0);
    if (tag(head, 4) === "moov") {
      const inner = await bytesAt(file, at + 8, 16);
      if (inner.length < 16 || tag(inner, 4) !== "mvhd" || inner[8] !== 0) return null;
      return new Date((u32(inner, 12) - MP4_EPOCH_SECONDS) * 1000);
    }
    if (size < 8) return null;
    at += size;
  }
  return null;
}

/** A date, with or without a time, written in a file name: 2026-11-30 08.15, 20261130_081500, REC_20261130. */
function nameTime(name: string): Date | null {
  const m = /(?<!\d)(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})(?:[ T_.-]?(\d{2})[.:_-]?(\d{2})(?:[.:_-]?(\d{2}))?)?/.exec(name);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const time = m[4] === undefined ? null : made(y, mo, d, Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
  return time ?? made(y, mo, d, 12);
}

export async function soundDate(file: File, now: Date): Promise<SoundDate> {
  const ext = file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "m4a" || ext === "3gp") {
    const inside = await insideTime(file).catch(() => null);
    if (inside && plausible(inside, now)) return { date: inside, how: "inside" };
  }
  const named = nameTime(file.name);
  if (named && plausible(named, now)) return { date: named, how: "name" };
  const saved = new Date(file.lastModified);
  if (plausible(saved, now)) return { date: saved, how: "saved" };
  return { date: now, how: "none" };
}

/** The earliest `YYYY:MM:DD HH:MM:SS` in the first 600 kB of a picture, as local time; null when there is none. */
export async function photoTime(file: Blob): Promise<Date | null> {
  let text: string;
  try {
    text = new TextDecoder("latin1").decode(await bytesAt(file, 0, EXIF_WINDOW));
  } catch {
    return null;
  }
  let earliest: Date | null = null;
  for (const m of text.matchAll(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/g)) {
    const at = made(...(m.slice(1).map(Number) as [number, number, number, number, number, number]));
    if (at && (!earliest || at < earliest)) earliest = at;
  }
  return earliest;
}
