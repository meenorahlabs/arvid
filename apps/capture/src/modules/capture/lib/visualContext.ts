// apps/capture/src/modules/capture/lib/visualContext.ts
// Pure helpers for the visual-context record (MEE-214 slice 1) — no Tauri, no
// DOM. The hook (../hooks/useVisualContext.ts) owns the IO and the state; this
// file owns every SHAPE decision: what a photo is called, what a visual.txt
// line looks like, and what meeting.json records about it. Mirrors the
// transcript.ts / useTranscriptSave split.
//
// The record is `visual.txt`, a sibling of notes.txt in the event folder with
// exactly its line shape (`[HH:MM:SS] text`), so arvid-brain and the Nexus
// exporter can merge it the way they already merge notes — appended under a
// banner, never interleaved into transcript.txt, which stays strictly
// as-spoken (transcript.ts, translationFileName). One line per photo (a
// screenshot's line breaks are written as ` ¶ `), first
// token the photo's file name so a later reader can find the image, stamped
// with the CAPTURE moment — not the description's arrival — so it interleaves
// with what was being said when the photo was taken.
//
// Panel-importable: views/ and the panel window read this file. Keep it free
// of anything that reaches Tauri — never import visionApi.ts or imageWire.ts
// (plugin-http, canvas) from here. panel-imports.test.ts scans the panel's
// own specifiers, not their imports; a non-type import here would hoist
// `plugin:http` into the shared chunk panel.html preloads with the guard
// still green (the 0.0.58 lesson). visionApi imports THIS file, type-only.
//
// NOT in meeting-sync's NAME_RE, on purpose: the mint is all-or-nothing on
// names, so a client that knows a name the deployed server does not strands
// every meeting's sync. The server whitelists first; meeting-sync.test.ts pins
// both names as non-syncable until then.
import { formatNoteLine } from "@arvid/core/lib/transcript";
import type { MeetingVisual } from "@/lib/meeting-metadata";
import type { Translate } from "@/shell/services";
import { LIMIT_MAX, readPayerName } from "./credits";

/** How the image is processed, apart from how it came in. Absent for a photo. */
export type VisualKind = "screenshot";
export type VisualSource = MeetingVisual["source"] | "screen";
/** The record meeting.json holds for one image: core's type with the source
 *  widened and the kind added. Core's writer passes both through unchanged. */
export type CaptureVisual = Omit<MeetingVisual, "source"> & { source: VisualSource; kind?: VisualKind };
export type VisualStatus = MeetingVisual["status"];
/** Why an entry has no description. `unavailable` = no describer is wired
 *  (the fail-closed default — MEE-214 §0a: never a guessed vendor, never a
 *  silent blank); `failed` = the describer rejected or returned nothing.
 *  The same two words reach meeting.json (`MeetingVisual.failure`). */
export type VisualFailure = NonNullable<MeetingVisual["failure"]>;
/** Why a describe was refused at a photo limit, read once when it was
 *  refused: the hour's figure is used up (`minutes` until more, 1-60), the
 *  meeting's is (no more this meeting), or the trial's `limit` photos are
 *  (1-1000), or the account's photos are (nothing more to describe until a
 *  pack is bought). */
export type PhotoLimit =
  | { kind: "hour"; minutes: number }
  | { kind: "meeting" }
  | { kind: "trial"; limit: number }
  | { kind: "photos" }
  | { kind: "credits"; limit: number; payer?: string };

export interface VisualEntry {
  id: string;
  /** `photo_NN.<ext>`, the file beside visual.txt in the event folder. */
  file: string;
  takenAt: Date;
  source: VisualSource;
  /** Set for a screenshot only; a photo has no `kind` key. */
  kind?: VisualKind;
  status: VisualStatus;
  /** The one-line description, once `described`. */
  text?: string;
  failure?: VisualFailure;
  /** Set on a `failed` entry whose describe was refused at a photo limit.
   *  Only its kind's "not added" marker is written to visual.txt; never in
   *  meeting.json. It travels to the panel, whose Images tab says why the
   *  photo was refused. */
  photoLimit?: PhotoLimit;
  model?: string;
}

/** The photo limit a describe rejection carries: its own `photoLimit` when
 *  that is an object of a known kind, else undefined. Never throws. */
export function photoLimitOf(rejection: unknown): PhotoLimit | undefined {
  if (typeof rejection !== "object" || rejection === null) return undefined;
  const limit = (rejection as { photoLimit?: unknown }).photoLimit;
  if (typeof limit !== "object" || limit === null) return undefined;
  const kind = (limit as { kind?: unknown }).kind;
  if (kind === "credits") {
    const n = (limit as { limit?: unknown }).limit;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > LIMIT_MAX) return undefined;
    const raw = (limit as { payer?: unknown }).payer;
    if (raw === undefined) return { kind: "credits", limit: n };
    const payer = readPayerName(raw);
    return payer === null ? undefined : { kind: "credits", limit: n, payer };
  }
  return kind === "hour" || kind === "meeting" || kind === "trial" || kind === "photos" ? (limit as PhotoLimit) : undefined;
}

/** The words for a photo limit, shared by the photo list and the panel. */
export function photoLimitText(limit: PhotoLimit, t: Translate, _locale: string = "en"): string {
  switch (limit.kind) {
    case "photos": return t("capture.visual.photosUsed");
    case "credits":
      return limit.payer !== undefined
        ? t("capture.visual.creditsLimitPayer", { name: limit.payer })
        : t("capture.visual.creditsLimit");
    case "hour":
      return limit.minutes === 1
        ? t("capture.visual.hourUsedOne")
        : t("capture.visual.hourUsed", { minutes: limit.minutes });
    case "meeting": return t("capture.visual.meetingUsed");
    case "trial":
      return limit.limit === 1
        ? t("capture.visual.trialUsedOne")
        : t("capture.visual.trialUsed", { limit: limit.limit });
  }
}

/** The seam the vision call plugs into. The hook hands over the image facts
 *  only — no transcript, no gateway, no HTTP — so whoever implements this (the
 *  Activity, through visionApi.ts's makeDescribeImage, closing over the
 *  gateway settings and the caption history) owns that context. Same idiom as
 *  `SyncDeps.fetchImpl`. Capture never calls a vision vendor directly. */
export type DescribeImage = (input: {
  bytes: Uint8Array;
  mime: string;
  takenAt: Date;
  kind?: VisualKind;
}) => Promise<{ text: string; model?: string }>;

/** How long `settle()` waits for in-flight descriptions before writing the
 *  file with them marked pending. Awaited inside `beforeSync`, so it must sit
 *  well inside the Activity's 60 s post-meeting drain (DRAIN_MAX_MS) beside
 *  the notes flush and the sync itself. */
export const SETTLE_CAP_MS = 15_000;

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
};

/** The mimes this slice takes — the one list the picker's `accept`, the paste
 *  filter and the file name all derive from. */
export const ACCEPTED_IMAGE_MIMES: readonly string[] = Object.keys(EXTENSION_BY_MIME);

/** The file extension for an image mime, or null for anything this slice does
 *  not take. The extension follows the BYTES: a pasted macOS screenshot is a
 *  PNG, and naming it `.jpg` would be a lie in the folder. */
export function imageExtension(mime: string): string | null {
  return EXTENSION_BY_MIME[mime] ?? null;
}

/** What a paste's or a picker's file list offers: the first image this slice
 *  takes; `unsupported` when it carries images but none of them; null when it
 *  carries no image at all — a text paste, not ours to touch. Shared by the
 *  main window's strip (views/visuals.tsx) and the panel's Images tab, so
 *  both take exactly the same thing. Reads only `type`, so a File-shaped
 *  object is enough. */
export function pickImage<F extends { type: string }>(files: ArrayLike<F> | null | undefined): F | "unsupported" | null {
  if (!files) return null;
  let sawImage = false;
  for (const f of Array.from(files)) {
    if (imageExtension(f.type) !== null) return f;
    if (f.type.startsWith("image/")) sawImage = true;
  }
  return sawImage ? "unsupported" : null;
}

/** `photo_NN.<ext>` — zero-padded, sequential per meeting, one path segment,
 *  one family whatever the extension (a later `clip_NN.mp4` sits beside it).
 *  Past 99 the number keeps growing rather than wrapping. */
export function photoFileName(index: number, ext: string): string {
  return `photo_${index.toString().padStart(2, "0")}.${ext}`;
}

/** Newline runs → one space; trimmed. One entry is one line for every
 *  consumer (parseNotesFile would fold continuations, but nothing should have
 *  to). The hook applies this when a description lands, so the entry holds
 *  the one canonical form; formatVisualLine applies it again so a hand-built
 *  entry cannot break the line either. Idempotent. */
export function collapseDescription(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

/** Written between a reading's lines in visual.txt, which holds one line per
 *  image. */
export const READING_BREAK = " ¶ ";

/** A screenshot's reading as the entry holds it: each line trimmed, blank
 *  lines dropped, the rest joined with `\n`. Idempotent. */
export function readingText(text: string): string {
  return text.split(/\r?\n|\r/).map((l) => l.trim()).filter((l) => l !== "").join("\n");
}

/** The text up to its first line break (all of it when there is none): the
 *  sentence a reading opens with, which names what the screenshot shows. */
export function firstLine(text: string): string {
  const at = text.indexOf("\n");
  return at === -1 ? text : text.slice(0, at);
}

/** The word a waiting image shows: "reading…" for a screenshot in a build
 *  whose meeting server reads it, "describing…" otherwise. */
export function pendingKey(
  kind: VisualKind | undefined,
  screenshotsRead: boolean,
): "capture.visual.reading" | "capture.visual.pending" {
  return kind === "screenshot" && screenshotsRead ? "capture.visual.reading" : "capture.visual.pending";
}

/** The markers are part of the on-disk FORMAT, like `YOU:` and `[src 3,4]` —
 *  fixed English, never localized: a data record read by machines and merged
 *  downstream, not UI copy. A photo with no description is still on the
 *  record, with its time and its reason. A photo refused at a photo limit
 *  reads `(not added — no credits left)` (credits or photos ran out) or
 *  `(not added — photo limit reached)` (the hour's, the meeting's or the
 *  trial's limit). */
function describeText(entry: VisualEntry): string {
  switch (entry.status) {
    case "described":
      return entry.kind === "screenshot"
        ? readingText(entry.text ?? "").split("\n").join(READING_BREAK)
        : collapseDescription(entry.text ?? "");
    case "pending": return "(description pending)";
    case "failed": {
      const limit = entry.photoLimit?.kind;
      if (limit === "credits" || limit === "photos") return "(not added — no credits left)";
      if (limit) return "(not added — photo limit reached)";
      return `(no description — ${entry.failure ?? "failed"})`;
    }
  }
}

/** One visual.txt line: `[HH:MM:SS] photo_NN.ext: text\n`, through
 *  formatNoteLine so the stamp is byte-for-byte the notes.txt stamp. */
export function formatVisualLine(entry: VisualEntry): string {
  return formatNoteLine(`${entry.file}: ${describeText(entry)}`, entry.takenAt);
}

/** The whole visual.txt body, in the order given (capture order). "" when
 *  there is nothing, which is what the writer's never-empty guard keys on. */
export function serializeVisuals(entries: readonly VisualEntry[]): string {
  let out = "";
  for (const e of entries) out += formatVisualLine(e);
  return out;
}

/** The meeting.json projection. Deliberately without the text: meeting.json
 *  syncs today and visual.txt does not, and the description belongs to the
 *  record, not the index. The failure reason DOES travel: "no describer in
 *  this build" and "the describer errored" must stay distinguishable in the
 *  file that syncs, or a later reader cannot tell a meeting that predates
 *  the vision pipeline from one where the gateway failed. The two call sites
 *  hand it to core's writer with a cast: that type stays three sources. */
export function visualsProvenance(entries: readonly VisualEntry[]): CaptureVisual[] {
  return entries.map((e) => ({
    file: e.file,
    takenAt: e.takenAt.toISOString(),
    source: e.source,
    status: e.status,
    ...(e.kind ? { kind: e.kind } : {}),
    ...(e.failure ? { failure: e.failure } : {}),
  }));
}
