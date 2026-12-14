// What the webview makes of Rust's `screenshot_take` answer. A taken picture
// is raw bytes (an ArrayBuffer): a PNG as the operating system wrote it, or
// pixels behind a 12-byte header (the letters RGBA, then width and height as
// little-endian u32). Every other ending is one small object
// `{ "outcome": "<word>" }`. The reader is strict: anything else is no answer
// at all. Pure apart from the default canvas encoder; no Tauri import (the
// hook passes `invoke` and the opener in).

export type ScreenshotOrigin = "panel" | "main" | "shortcut";

export type ScreenshotOutcome =
  | { outcome: "taken"; image: { format: "png"; bytes: Uint8Array } | { format: "rgba"; rgba: Uint8ClampedArray; width: number; height: number } }
  | { outcome: "cancelled" | "denied" | "unavailable" | "noImage" | "timeout" };

/** The lines the image row can show for a screenshot. */
export type ScreenshotNotice = "denied" | "unavailable" | "noImage" | "refused";

export const SCREEN_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

/** The event Rust sends to main once per Windows press, and the trace line it is written as. */
export const SCREENSHOT_STEPS_EVENT = "screenshot:steps";
export const STEPS_LINE = "screenshot_steps";

/** The report's keys, and an attempt's keys: the only ones copied into the line. */
export const STEPS_KEYS = [
  "origin", "panelOnScreen", "mainShown", "mainMinimized", "mainFocused", "panelHidden", "mainAside", "attempts",
  "clipboardMoved", "clipboardMs", "image", "imageError", "formats", "tookFrom", "outcome",
] as const;
export const ATTEMPT_KEYS = [
  "answerMs", "foreground", "status", "code", "codeKind", "reason", "keys", "hresult", "failedAt",
] as const;

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function pick(from: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (Object.prototype.hasOwnProperty.call(from, key)) out[key] = from[key];
  return out;
}

/**
 * The steps report as the line to write: only the known keys the payload has, and at most the first two
 * attempts that are objects, each reduced to its known keys. Null for anything that is not a plain object.
 */
export function readSteps(payload: unknown): Record<string, unknown> | null {
  if (!isPlainObject(payload)) return null;
  const line = pick(payload, STEPS_KEYS);
  if ("attempts" in line) {
    const attempts = line.attempts;
    line.attempts = Array.isArray(attempts)
      ? attempts.filter(isPlainObject).slice(0, 2).map((a) => pick(a, ATTEMPT_KEYS))
      : null;
  }
  return line;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RGBA_MAGIC = [0x52, 0x47, 0x42, 0x41];
const HEADER_BYTES = 12;
const WORDS = ["cancelled", "denied", "unavailable", "noImage", "timeout"] as const;

function isBuffer(x: unknown): x is ArrayBuffer {
  return Object.prototype.toString.call(x) === "[object ArrayBuffer]";
}

function startsWith(view: Uint8Array, prefix: number[]): boolean {
  return view.length >= prefix.length && prefix.every((b, i) => view[i] === b);
}

/** The answer as a typed outcome, or null when it is none of Rust's answers. Never throws. */
export function readOutcome(answer: unknown): ScreenshotOutcome | null {
  try {
    if (isBuffer(answer)) {
      const head = new Uint8Array(answer, 0, Math.min(answer.byteLength, HEADER_BYTES));
      if (startsWith(head, PNG_SIGNATURE)) {
        return { outcome: "taken", image: { format: "png", bytes: new Uint8Array(answer) } };
      }
      if (answer.byteLength >= HEADER_BYTES && startsWith(head, RGBA_MAGIC)) {
        const view = new DataView(answer);
        const width = view.getUint32(4, true);
        const height = view.getUint32(8, true);
        if (width >= 1 && height >= 1 && answer.byteLength === HEADER_BYTES + width * height * 4) {
          return { outcome: "taken", image: { format: "rgba", rgba: new Uint8ClampedArray(answer, HEADER_BYTES), width, height } };
        }
      }
      return null;
    }
    if (typeof answer === "object" && answer !== null && !Array.isArray(answer)) {
      const keys = Object.keys(answer);
      const word = (answer as { outcome?: unknown }).outcome;
      if (keys.length === 1 && keys[0] === "outcome" && (WORDS as readonly unknown[]).includes(word)) {
        return { outcome: word as (typeof WORDS)[number] };
      }
    }
  } catch { /* an odd answer is no answer */ }
  return null;
}

type TakenImage = Extract<ScreenshotOutcome, { outcome: "taken" }>["image"];

/** A taken picture's PNG bytes: a PNG as it is, pixels encoded by `rgbaToPng`. Rejects when the encoder does. */
export async function takenPng(
  image: TakenImage,
  rgbaToPng: (rgba: Uint8ClampedArray, width: number, height: number) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  if (image.format === "png") return image.bytes;
  return rgbaToPng(image.rgba, image.width, image.height);
}

/** The webview's own encoder: a 2D canvas, the pixels put as they are, `toBlob("image/png")`. */
export async function canvasRgbaToPng(rgba: Uint8ClampedArray, width: number, height: number): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("toBlob returned null");
  return new Uint8Array(await blob.arrayBuffer());
}
