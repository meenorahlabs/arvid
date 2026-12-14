// What the person gives the Add page, before anything is saved: a mixed drop sorted into the one sound file and the
// photos, a photo taken in (a HEIC one becomes a JPEG), what is refused, what it costs, and the longest file in words.
import type { Translate } from "@/shell/services";
import { domWireDeps, type WireDeps } from "./imageWire";

export type RefusedWhy = "second_sound" | "video" | "sound_kind" | "kind" | "empty" | "unreadable";

/** The platform's offer, as the page has it. `photo` is 0 when photos are not paid in credits. */
export type Offer =
  | { offered: true; minute: number; photo: number; maxMinutes: number; kinds: string[]; maxBytes: number }
  | { offered: false };
type Offered = Extract<Offer, { offered: true }>;

const PICTURES = ["jpg", "jpeg", "png", "heic", "heif", "webp", "gif", "tif", "tiff", "avif"];
const VIDEOS = ["mp4", "mov", "m4v", "webm", "avi", "mkv"];
const OTHER_SOUNDS = ["aac", "aif", "aiff", "amr", "wma", "caf"];
const HEIC_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"];
const SNIFF_BYTES = 64;
const DECODE_LIMIT_MS = 20_000;
const JPEG_QUALITY = 0.92;

const endingOf = (name: string): string => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "");

/** What the first bytes say a picture is, whatever its name. */
function pictureOf(head: Uint8Array): "jpeg" | "png" | "heic" | null {
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => head[i] === b)) return "png";
  const text = String.fromCharCode(...head.slice(4, 12));
  if (text.startsWith("ftyp") && HEIC_BRANDS.includes(text.slice(4).toLowerCase())) return "heic";
  return null;
}

type Kind = "sound" | "picture" | "video" | "sound_kind" | "kind";

function kindByName(file: File, kinds: string[]): Kind {
  const ending = endingOf(file.name);
  if (kinds.includes(ending)) return "sound";
  if (PICTURES.includes(ending)) return "picture";
  if (VIDEOS.includes(ending)) return "video";
  if (OTHER_SOUNDS.includes(ending)) return "sound_kind";
  if (file.type.startsWith("image/")) return "picture";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "sound_kind";
  return "kind";
}

/** Sorts a drop into the first sound file, the photos in order, and the refused with a reason. Reads at most 64 bytes of a file. */
export async function sortFiles(files: File[], kinds: string[]): Promise<{ sound: File | null; photos: File[]; refused: { file: File; why: RefusedWhy }[] }> {
  let sound: File | null = null;
  const photos: File[] = [];
  const refused: { file: File; why: RefusedWhy }[] = [];
  for (const file of files) {
    if (file.size === 0) { refused.push({ file, why: "empty" }); continue; }
    let head: Uint8Array;
    try {
      head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
    } catch {
      refused.push({ file, why: "unreadable" });
      continue;
    }
    const kind: Kind = pictureOf(head) ? "picture" : kindByName(file, kinds);
    if (kind === "picture") photos.push(file);
    else if (kind !== "sound") refused.push({ file, why: kind });
    else if (sound) refused.push({ file, why: "second_sound" });
    else sound = file;
  }
  return { sound, photos, refused };
}

type Taken = { ok: true; bytes: Uint8Array; mime: "image/jpeg" | "image/png" } | { ok: false; why: "cant_open" | "unreadable" };

/** Gives up when the window does not answer within the limit. */
function within<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("no answer")), DECODE_LIMIT_MS); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** A JPEG or PNG as it is; anything else the window can open, as a JPEG of the same size. */
export async function takePicture(blob: Blob, deps: WireDeps = domWireDeps): Promise<Taken> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await blob.arrayBuffer());
  } catch {
    return { ok: false, why: "unreadable" };
  }
  const kind = pictureOf(bytes.subarray(0, SNIFF_BYTES));
  if (kind === "jpeg") return { ok: true, bytes, mime: "image/jpeg" };
  if (kind === "png") return { ok: true, bytes, mime: "image/png" };
  try {
    const image = await within(deps.decode(bytes, kind === "heic" ? "image/heic" : blob.type));
    return { ok: true, bytes: await within(deps.encodeJpeg(image, image.width, image.height, JPEG_QUALITY)), mime: "image/jpeg" };
  } catch {
    return { ok: false, why: "cant_open" };
  }
}

/** Why a sound file is refused before anything is saved, or null. `seconds` is what the window read. */
export function refusal(file: { name: string; size: number }, seconds: number | "unreadable" | null, offer: Offered): "kind" | "empty" | "too_large" | "too_long" | "unreadable" | null {
  const ending = endingOf(file.name);
  if (!offer.kinds.includes(ending)) return "kind";
  if (file.size === 0) return "empty";
  if (file.size > offer.maxBytes) return "too_large";
  if (seconds === "unreadable") return ["m4a", "mp3", "wav"].includes(ending) ? "unreadable" : null;
  if (seconds !== null && seconds > offer.maxMinutes * 60) return "too_long";
  return null;
}

/** The most photos the platform describes for one file (its limit, `photos` 0 to 200 in the create). Photos beyond it are
 *  saved with the meeting but not described, and not paid. */
export const MAX_DESCRIBED_PHOTOS = 200;

/** Every started minute and every described photo; nothing is known without the length. */
export function price(seconds: number | null, photos: number, offer: Offered): { minutes: number | null; credits: number | null } {
  if (seconds === null) return { minutes: null, credits: null };
  const minutes = Math.ceil(seconds / 60);
  return { minutes, credits: minutes * offer.minute + Math.min(photos, MAX_DESCRIBED_PHOTOS) * offer.photo };
}

/** The longest file in words: whole and half hours as hours, under an hour as minutes, else hours and minutes. */
export function longestWords(minutes: number, t: Translate, locale: string): string {
  if (minutes < 60) return t("capture.add.longest.minutes", { m: minutes });
  if (minutes % 30 === 0) {
    const n = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(minutes / 60);
    return t(minutes === 60 ? "capture.add.longest.hour" : "capture.add.longest.hours", { n });
  }
  return t("capture.add.longest.both", { h: Math.floor(minutes / 60), m: minutes % 60 });
}
