// apps/capture/src/modules/capture/lib/panelBridge.ts
/** The wire contract between the main webview (which owns the meeting
 *  pipeline) and the floating panel webview (a read-only live view of it).
 *  Main emits full snapshots on the `panel:snapshot` Tauri event, throttled
 *  with a heartbeat; the panel derives elapsed time and staleness locally.
 *
 *  This module is the ONLY place the shape is defined, and it is PURE — no
 *  React, no Tauri, no DOM, so both sides can share it and it stays testable.
 *  (`btoa`/`atob`, used by the photo codec below, are WindowOrWorkerGlobalScope
 *  globals — present in both webviews and in Node ≥ 16 — not DOM API; the one
 *  DOM-shaped thing about them is that `atob` throws a DOMException.)
 *  Deliberately not formatDuration from @arvid/core/lib/transcript: that one
 *  prints m:ss, the panel needs a zero-padded HH:MM:SS clock.
 *
 *  The imports below are TYPE-ONLY (erased at build), but for `weave` from
 *  ./noteSheet, which is pure (types and functions only): the assist frame is
 *  the server's shape and is defined once, in @arvid/core/lib/assist, which
 *  both modules and the panel read; lib/assistFrame re-exports it (the open
 *  build keeps its own copy there). */
import type { AssistFrame, AssistStatus } from "@/modules/capture/lib/assistFrame";
import type { AssistantKey } from "@/lib/assistantLink";
import { weave, type SheetEntry } from "./noteSheet";
import type { PhotoLimit } from "./visualContext";

export interface PanelLine {
  kind: "source" | "translation";
  text: string;
  ts: number;
  lang?: string;
  speaker?: "you" | "them";
}

/** One note on the wire. `at` is ISO text: a Date does not survive the event
 *  JSON, and the panel only ever displays it. */
export interface PanelNote {
  id: string;
  at: string;
  text: string;
}

/** Where a photo came from — structurally MeetingVisual["source"], kept here
 *  so this contract has no RUNTIME @arvid/core dependency (see SnapshotInputs;
 *  the imports above are type-only). */
// Mirrors MeetingVisual["source"] (packages/core). `camera` (MEE-226) is here
// so the panel can DISPLAY a camera-sourced photo in its list; whether the
// panel may SEND one is a separate question, decided by decodeVisual's
// runtime allowlist below. `screen` is a screenshot: the panel can display
// one, and decodeVisual still refuses one from the panel.
export type VisualSource = "paste" | "file" | "camera" | "screen";

/** One photo on the wire (MEE-214 slice 3): useVisualContext's VisualEntry
 *  projected the way PanelNote is from NoteEntry — `at` is the ISO capture
 *  stamp, `text` the description once it lands. `model` never travels: the
 *  panel shows what was added and how it fared, not the provenance. A refused
 *  photo carries its `photoLimit`, so the panel says why. */
export interface PanelVisual {
  id: string;
  file: string;
  at: string;
  source: VisualSource;
  status: "pending" | "described" | "failed";
  text?: string;
  failure?: "unavailable" | "failed";
  photoLimit?: PhotoLimit;
  kind?: "screenshot";
}

export type PanelPhase =
  | "idle"
  | "starting"
  | "live"
  | "reconnecting"
  | "interrupted"
  | "finalizing"
  | "ended";

/** Relay connection state as the main webview sees it. */
export type RelayState = "disconnected" | "connecting" | "live" | "reconnecting" | "interrupted";

/** Caption-stream lifecycle, which outlives the relay connection. */
export type CaptionsPhase = "live" | "finalizing" | "ended";

export interface PanelSnapshot {
  /** Contract version — the panel ignores anything that isn't 1. */
  v: 1;
  /** Random id per main page load: a reload means a new origin. */
  origin: string;
  /** Per-origin, +1 per emit (first emit = 1). Trace only — never a reason to
   *  reject a snapshot; the panel always renders the newest thing it got. */
  seq: number;
  sentAt: number;
  phase: PanelPhase;
  legStatus: { you: boolean | null; them: boolean | null };
  degradedLegs: { you: boolean; them: boolean; unattributed: boolean };
  /** MEE-227: the OS has silenced the microphone, so the YOU leg is recording
   *  digital silence. Sent, not derived — nothing else on the wire can see it. */
  micMuted: boolean;
  dual: boolean;
  startedAt: string | null;
  name: string;
  eventId: string | null;
  interim: { text: string; speaker?: "you" | "them" } | null;
  tail: PanelLine[];
  /** The most recent PANEL_NOTES of main's notes, oldest first. Main is the
   *  only writer; the panel appends via `panel:note` and never edits. */
  notes: PanelNote[];
  /** The photos added to the running meeting, oldest first — main's
   *  useVisualContext entries, capped at PANEL_VISUALS. The panel adds one via
   *  `panel:visual` (below) and this list is its receipt. */
  visuals: PanelVisual[];
  /** How many images the meeting holds: `visuals` is only the latest
   *  IMAGE_ROW_LINES, and "All N images" needs N. */
  visualsTotal: number;
  /** Main takes a photo right now — the main strip's own gate, sent rather
   *  than re-derived: `phase` alone cannot see an auto-end (see imagesOpen). */
  imagesOpen: boolean;
  /** Arvid Help is on for this meeting (MEE-236) — the create response's
   *  word, so the panel's tab can say "not enabled" instead of failing an ask. */
  assistEnabled: boolean;
  /** The most recent PANEL_ASSISTS asks, NEWEST FIRST: what was asked and how
   *  it fared. State only — the answer is read in the main window and never
   *  crosses to the panel (assistsOf). */
  assists: PanelAssist[];
  /** This build's meeting server reads a screenshot (the pipeline seam's
   *  SCREENSHOTS_READ, passed in by main): a waiting screenshot says "reading…". */
  screenshotsRead: boolean;
  /** The panel key's label while the system holds it ("⇧⌘1"): the Hide button names it. Absent or null: the key is
   *  not held (refused, or none on this computer), so the button names none. */
  hideKey?: string | null;
  /** The assistants main offers to open this meeting in, as keys only (none outside the recording phases, none when
   *  the edition offers none). Always present; no label, message or meeting text crosses for it. */
  assistants: AssistantKey[];
  /** The assistant main chose for the button (its remembered pick, while offered); the panel stores nothing. */
  assistantChosen: AssistantKey | null;
  /** The last 20 entries of every writer in the sheet's order, cut to the door's limits; null when main holds none or the read said off. */
  sheet: SheetEntry[] | null;
  /** Who sees the running meeting, exactly as main's line shows it; null or absent: main shows no choice, so the panel
   *  draws none. The panel decides nothing: a press goes to main as `panel:visibility`. */
  team?: "team" | "private" | null;
}

/** One ask on the wire: four fields of the server's frame, nothing else. */
export interface PanelAssist {
  askId: string;
  status: AssistStatus;
  question?: string;
  /** Server unix seconds, as the frame carries it; the panel's `looking…`
   *  counter is `now − ts`. */
  ts: number;
}

/** What rides `panel:ask` (MEE-236): the panel's two taps as a clock span
 *  (epoch ms — Date.now() at each tap; the panel never acquires audio, the
 *  server cuts the span from the meeting's own stream), or a typed question. */
export type PanelAsk =
  | { askId: string; mode: "span"; t0: number; t1: number }
  | { askId: string; mode: "text"; text: string };

/** What main builds; the scheduler stamps seq/sentAt at emit time. */
export type SnapshotBody = Omit<PanelSnapshot, "seq" | "sentAt">;

export interface SnapshotInputs {
  state: RelayState;
  sawLive: boolean;
  captionsPhase: CaptionsPhase;
  legStatus: { you: boolean | null; them: boolean | null };
  degradedLegs: { you: boolean; them: boolean; unattributed: boolean };
  micMuted: boolean;
  dual: boolean;
  startedAt: Date | null;
  name: string;
  folderSeed: string;
  eventId: string | null;
  source: { text: string; isFinal: boolean; speaker?: "you" | "them" };
  /** App passes useCaptions' CaptionEntry[], structurally a superset of
   *  PanelLine — accepted structurally on purpose, so this module keeps no
   *  RUNTIME dependency on @arvid/core (its one import is type-only). */
  history: readonly PanelLine[];
  /** App passes useNotesSave's NoteEntry[] — accepted structurally for the
   *  same reason as `history`: nothing of @arvid/core in the built contract. */
  notes: readonly { id: string; at: Date; text: string }[];
  /** App passes useVisualContext's VisualEntry[] — structural, as above. */
  visuals: readonly VisualEntryLike[];
  assistEnabled: boolean;
  /** App passes the merged assist list (useAssistFrames + local pseudo-frames). */
  assists: readonly AssistFrame[];
  /** The build reads screenshots; absent means it does not. */
  screenshotsRead?: boolean;
  /** The panel key's label while it is held. */
  panelHideKey?: string | null;
  /** The assistants main offers now; copied into the snapshot. */
  assistants?: readonly AssistantKey[];
  /** Main's remembered choice among them; copied into the snapshot. */
  assistantChosen?: AssistantKey | null;
  /** The sheet's entries main holds (null: none held); cut for the snapshot. */
  sheet?: readonly SheetEntry[] | null;
  /** Main's running-meeting choice (`team.during`); anything but exactly "team" or "private" is no choice. */
  team?: "team" | "private" | null;
}

/** The fields of a VisualEntry this contract reads. `model` is accepted so
 *  the real entry type fits, and dropped by visualsOf. */
interface VisualEntryLike {
  id: string;
  file: string;
  takenAt: Date;
  source: VisualSource;
  status: PanelVisual["status"];
  text?: string;
  failure?: PanelVisual["failure"];
  photoLimit?: PhotoLimit;
  kind?: "screenshot";
  model?: string;
}

export const PANEL_TAIL = 60;
export const PANEL_NOTES = 100;
export const PANEL_VISUALS = 100;
/** The door's limits for an assistant note, in code points as the door counts them: the panel gets the newest 20,
 *  each part cut to these. The sources are one line: 3 x 300 and two ", " joins. */
export const PANEL_ASSISTANT_NOTES = 20;
export const PANEL_NOTE_HEADING = 120;
export const PANEL_NOTE_TEXT = 800;
export const PANEL_NOTE_SOURCES = 910;
/** The image lines both windows show; the rest are behind "All N images". */
export const IMAGE_ROW_LINES = 3;
export const PANEL_ASSISTS = 3;
/** The longest typed question the bridge accepts; the panel's field caps at
 *  the same number so the two ends cannot disagree. */
export const PANEL_ASK_TEXT_MAX = 2000;
export const SNAPSHOT_THROTTLE_MS = 250;
export const HEARTBEAT_MS = 5000;
export const STALE_AFTER_MS = 10_000;

/** Collapse relay state + captions lifecycle into the one phase the panel
 *  renders. While connecting — or connected but with no `live` seen yet — the
 *  panel says "starting"; once disconnected the captions lifecycle takes over. */
export function derivePhase(a: {
  state: RelayState;
  sawLive: boolean;
  captionsPhase: CaptionsPhase;
}): PanelPhase {
  if (a.state !== "disconnected") {
    if (a.state === "connecting" || !a.sawLive) return "starting";
    return a.state;
  }
  if (a.captionsPhase === "finalizing") return "finalizing";
  if (a.captionsPhase === "ended") return "ended";
  return "idle";
}

/** The last `n` history entries in arrival order, projected down to exactly
 *  the five PanelLine fields — CaptionEntry's `id`/`sourceIds` must not reach
 *  the wire. Optional keys are omitted when absent to keep the JSON small. */
export function tailOf(history: readonly PanelLine[], n = PANEL_TAIL): PanelLine[] {
  return history.slice(Math.max(0, history.length - n)).map((entry) => {
    const out: PanelLine = { kind: entry.kind, text: entry.text, ts: entry.ts };
    if (entry.lang !== undefined) out.lang = entry.lang;
    if (entry.speaker !== undefined) out.speaker = entry.speaker;
    return out;
  });
}

/** The last `n` notes in arrival order, `at` serialised to ISO. */
export function notesOf(
  notes: readonly { id: string; at: Date; text: string }[],
  n = PANEL_NOTES,
): PanelNote[] {
  return notes
    .slice(Math.max(0, notes.length - n))
    .map((note) => ({ id: note.id, at: note.at.toISOString(), text: note.text }));
}

function cutPoints(s: string, max: number): string {
  const points = Array.from(s);
  return points.length > max ? `${points.slice(0, max).join("")}…` : s;
}

/** The last `n` entries in the sheet's order (by time, no time last), each a new object with every field as it is
 *  and its heading, text and refs cut after their limit in code points with "…"; main's own entries are untouched. */
export function sheetEntriesOf(entries: readonly SheetEntry[], n = PANEL_ASSISTANT_NOTES): SheetEntry[] {
  const ordered = weave([], entries).head;
  return ordered.slice(Math.max(0, ordered.length - n)).map((e) => ({
    ...e,
    heading: e.heading === null ? null : cutPoints(e.heading, PANEL_NOTE_HEADING),
    text: cutPoints(e.text, PANEL_NOTE_TEXT),
    refs: e.refs === null ? null : cutPoints(e.refs, PANEL_NOTE_SOURCES),
  }));
}

/** The last `n` visuals in capture order, `takenAt` serialised to ISO, the
 *  optional keys omitted when absent (small JSON, exact wire shape). */
export function visualsOf(entries: readonly VisualEntryLike[], n = PANEL_VISUALS): PanelVisual[] {
  return entries.slice(Math.max(0, entries.length - n)).map((e) => {
    const out: PanelVisual = { id: e.id, file: e.file, at: e.takenAt.toISOString(), source: e.source, status: e.status };
    if (e.text !== undefined) out.text = e.text;
    if (e.failure !== undefined) out.failure = e.failure;
    if (e.photoLimit !== undefined) out.photoLimit = e.photoLimit;
    if (e.kind !== undefined) out.kind = e.kind;
    return out;
  });
}

/** The last `n` asks, NEWEST FIRST (mergeAssist keeps first-seen order, so
 *  the last entry is the most recently asked), projected to exactly the four
 *  PanelAssist fields: the answer, its sources and the cost ledger stay in
 *  main. `question` is omitted when absent (a spoken ask's first `looking`). */
export function assistsOf(frames: readonly AssistFrame[], n = PANEL_ASSISTS): PanelAssist[] {
  return frames.slice(Math.max(0, frames.length - n)).reverse().map((f) => {
    const out: PanelAssist = { askId: f.askId, status: f.status, ts: f.ts };
    if (f.question !== undefined) out.question = f.question;
    return out;
  });
}

/** The server's askId rule (`^[A-Za-z0-9_-]{1,64}$`); newAskId's UUID fits. */
const ASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Main's check of a `panel:ask` payload: exactly one of the two shapes, with
 *  only its own fields, or null — wire data from the other webview reaches the
 *  Activity's handler in no other form. A span needs two finite positive
 *  epoch-ms bounds with t1 ≥ t0 (a double tap is the server's to judge); a
 *  text ask needs a non-blank question of at most PANEL_ASK_TEXT_MAX after
 *  trimming, and the trimmed text is what travels. */
export function decodePanelAsk(payload: unknown): PanelAsk | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.askId !== "string" || !ASK_ID_RE.test(p.askId)) return null;
  if (p.mode === "span") {
    const { t0, t1 } = p;
    if (typeof t0 !== "number" || typeof t1 !== "number") return null;
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t0 <= 0 || t1 < t0) return null;
    return { askId: p.askId, mode: "span", t0, t1 };
  }
  if (p.mode === "text") {
    if (typeof p.text !== "string") return null;
    const text = p.text.trim();
    if (text === "" || text.length > PANEL_ASK_TEXT_MAX) return null;
    return { askId: p.askId, mode: "text", text };
  }
  return null;
}

/** Whether main takes a photo right now — the main strip's `imagesEnabled`
 *  (`inSession && !meetingOver`, views/CaptureView.tsx) reduced to the wire's
 *  inputs: relay up, `live` seen, captions not ended. Computed HERE and sent
 *  as a field, not re-derived in the panel from `phase`: derivePhase keeps the
 *  relay state while the relay is up, so an auto-end (event_end over SSE with
 *  the relay still connected — STT death, max duration) leaves `phase` at
 *  `live` while main already refuses. The strip closes on it; the panel's +
 *  must close with it, or it invites a refusal the strip would not. */
export function imagesOpen(a: Pick<SnapshotInputs, "state" | "sawLive" | "captionsPhase">): boolean {
  return a.state !== "disconnected" && a.sawLive && a.captionsPhase !== "ended";
}

/** Build the snapshot body from the main webview's live state. `seq`/`sentAt`
 *  are added by the scheduler at emit time, so this stays a pure projection. */
export function buildSnapshot(inputs: SnapshotInputs, origin: string): SnapshotBody {
  const { source } = inputs;
  return {
    v: 1,
    origin,
    phase: derivePhase(inputs),
    legStatus: inputs.legStatus,
    degradedLegs: inputs.degradedLegs,
    micMuted: inputs.micMuted,
    dual: inputs.dual,
    startedAt: inputs.startedAt ? inputs.startedAt.toISOString() : null,
    name: inputs.name.trim() || inputs.folderSeed,
    eventId: inputs.eventId,
    interim:
      !source.isFinal && source.text.trim() !== ""
        ? { text: source.text, speaker: source.speaker }
        : null,
    tail: tailOf(inputs.history),
    notes: notesOf(inputs.notes),
    visuals: visualsOf(inputs.visuals, IMAGE_ROW_LINES),
    visualsTotal: inputs.visuals.length,
    imagesOpen: imagesOpen(inputs),
    assistEnabled: inputs.assistEnabled,
    assists: assistsOf(inputs.assists),
    screenshotsRead: inputs.screenshotsRead === true,
    hideKey: inputs.panelHideKey ?? null,
    assistants: [...(inputs.assistants ?? [])],
    assistantChosen: inputs.assistantChosen ?? null,
    sheet: inputs.sheet ? sheetEntriesOf(inputs.sheet) : null,
    team: inputs.team === "team" || inputs.team === "private" ? inputs.team : null,
  };
}

// ---------------------------------------------------------------------------
// panel:visual — a photo from the panel to main (MEE-214 slice 3)
//
// The panel has no fs and no http: it acquires the bytes (picker, ⌘V) and
// hands them to main over the event bridge, and main's useVisualContext does
// everything else — the file, the describer, visual.txt. The bytes go as
// base64 inside the event JSON: a Uint8Array nested in an invoke argument is
// JSON-stringified into an object of numeric keys, and the disk deliberately
// keeps ORIGINALS (imageWire.ts), so nothing here re-encodes the image —
// base64 is lossless, and main gets back byte for byte what the panel read.
//
// The bridge has only ever carried short strings. Whether a Tauri event
// survives a 13 MB photo (17 MB on the wire), and how slowly, is UNMEASURED —
// and the two halves fail differently: the panel's emitTo is an IPC POST whose
// promise rejects if Rust refuses it, but delivery to main is an eval Rust
// never reports on, so a payload that dies there is silent. Hence the ACK:
// main answers every `panel:visual` with `panel:visual-ack` (below), the panel
// waits VISUAL_ACK_TIMEOUT_MS for it, and reports its own measurement of the
// send (`panel:visual-report`) so the session trace names the size and the
// outcome on every add, whichever half failed.
// ---------------------------------------------------------------------------

/** The largest photo the panel will put on the bridge. The number is the
 *  server's per-photo sync cap — photo_NN.jpg|png is create-only with a
 *  64 MiB limit (the meeting server) — so a photo over it would land
 *  in the folder and never reach the bucket, and the main window's own picker
 *  sets no lower bar. It bounds nothing about the BRIDGE: what the bridge
 *  tolerates is what the `panel_visual` trace lines measure on the first real
 *  use. Lower this to the measured number when it exists; both ends read it. */
export const PANEL_VISUAL_MAX_BYTES = 64 * 1024 * 1024;
/** The cap as base64 characters — what main checks on the wire BEFORE it
 *  decodes anything: ceil(n / 3) * 4 is exactly base64's length for n bytes. */
export const PANEL_VISUAL_MAX_WIRE = Math.ceil(PANEL_VISUAL_MAX_BYTES / 3) * 4;

/** How long the panel waits for main's ack before telling the operator. The
 *  panel's own stale window: it already declares main gone after this much
 *  silence, so a photo unacknowledged for as long is reported the same way. A
 *  later ack still lands (`acked_late` in the trace). */
export const VISUAL_ACK_TIMEOUT_MS = STALE_AFTER_MS;
/** How many timed-out sends the panel remembers for a late ack. A main that
 *  is really gone times out every retry, and only the recent ones are worth
 *  an `acked_late` line; the rest would sit in a map nothing ever collects. */
export const VISUAL_LATE_ACKS_MAX = 16;
/** The longest error text a report carries — bounded on both ends. */
export const REPORT_ERROR_MAX = 200;

/** What rides `panel:visual`. `size` is the byte count the panel read;
 *  `data` those bytes as base64. Both ends check them against each other. */
export interface PanelVisualPayload {
  v: 1;
  id: string;
  mime: string;
  source: VisualSource;
  size: number;
  data: string;
}

/** Main's answer on `panel:visual-ack`. `refused` is `addImage` saying no
 *  (the meeting is no longer running); the other two are the payload itself. */
export interface PanelVisualAck {
  id: string;
  ok: boolean;
  reason?: "refused" | "malformed" | "too_large";
}

/** The panel's measurement of one send, on `panel:visual-report`, traced by
 *  main as `panel_visual at:report`. `wire` is the base64 length; `emitMs` is
 *  the emitTo promise (IPC accepted), `roundTripMs` call-to-ack. */
export interface PanelVisualReport {
  id: string;
  size: number;
  wire: number;
  encodeMs: number;
  emitMs: number;
  outcome: "acked" | "acked_late" | "refused" | "emit_failed" | "no_ack" | "too_large";
  roundTripMs?: number;
  error?: string;
}

/** What sendVisual resolves to — one word per thing the panel can show. */
export type VisualSendOutcome = "ok" | "refused" | "tooLarge" | "emitFailed" | "noAck";

const B64_CHUNK = 0x8000;

/** Uint8Array → base64, in 32 KiB chunks: `String.fromCharCode(...bytes)`
 *  spreads the whole buffer onto the stack and a 13 MB photo overflows it. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + B64_CHUNK) as unknown as number[]);
  }
  return btoa(binary);
}

/** base64 → Uint8Array. Throws (atob's DOMException) on text that is not base64. */
export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function encodeVisual(a: { id: string; bytes: Uint8Array; mime: string; source: VisualSource }): PanelVisualPayload {
  return { v: 1, id: a.id, mime: a.mime, source: a.source, size: a.bytes.byteLength, data: bytesToBase64(a.bytes) };
}

export type DecodedVisual =
  | { ok: true; id: string; bytes: Uint8Array; mime: string; source: VisualSource; size: number; wire: number }
  | { ok: false; reason: "shape" | "too_large" | "corrupt"; id: string | null; size: number | null; wire: number | null };

/** Main's check of a `panel:visual` payload. Whatever is readable of id, size
 *  and wire length rides out of a rejection so the trace can name them. The
 *  size gate runs on the DECLARED size and on the wire length, both before
 *  any decoding: a payload over the cap is refused without paying for it, on
 *  the webview that carries the audio. */
export function decodeVisual(payload: unknown): DecodedVisual {
  const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const id = typeof p.id === "string" ? p.id : null;
  const size = typeof p.size === "number" ? p.size : null;
  const wire = typeof p.data === "string" ? p.data.length : null;
  const shape = (): DecodedVisual => ({ ok: false, reason: "shape", id, size, wire });
  if (p.v !== 1 || id === null || size === null || wire === null) return shape();
  if (typeof p.mime !== "string") return shape();
  if (p.source !== "paste" && p.source !== "file") return shape();
  if (size > PANEL_VISUAL_MAX_BYTES || wire > PANEL_VISUAL_MAX_WIRE) return { ok: false, reason: "too_large", id, size, wire };
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(p.data as string);
  } catch {
    return { ok: false, reason: "corrupt", id, size, wire };
  }
  if (bytes.byteLength !== size) return { ok: false, reason: "corrupt", id, size, wire };
  return { ok: true, id, bytes, mime: p.mime, source: p.source, size, wire };
}

const REPORT_OUTCOMES: ReadonlySet<string> = new Set(["acked", "acked_late", "refused", "emit_failed", "no_ack", "too_large"]);

/** Main's check of a `panel:visual-report`: exactly the known fields, the
 *  error text bounded, or null — nothing else reaches the trace. */
export function readVisualReport(payload: unknown): PanelVisualReport | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.id !== "string" || typeof p.outcome !== "string" || !REPORT_OUTCOMES.has(p.outcome)) return null;
  for (const k of ["size", "wire", "encodeMs", "emitMs"]) if (typeof p[k] !== "number") return null;
  const out: PanelVisualReport = {
    id: p.id, size: p.size as number, wire: p.wire as number, encodeMs: p.encodeMs as number,
    emitMs: p.emitMs as number, outcome: p.outcome as PanelVisualReport["outcome"],
  };
  if (typeof p.roundTripMs === "number") out.roundTripMs = p.roundTripMs;
  if (typeof p.error === "string") out.error = p.error.slice(0, REPORT_ERROR_MAX);
  return out;
}

/** "12.9 MB" / "480 KB" / "12 B" — decimal units, the way a photo's size is
 *  spoken of; one decimal only at MB, where it carries information. */
export function formatBytes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  if (n >= 1000) return `${Math.round(n / 1000)} KB`;
  return `${n} B`;
}

export interface SnapshotScheduler {
  push(body: SnapshotBody): void;
  flush(): void;
  dispose(): void;
}

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

/** Trailing throttle plus heartbeat. `push` coalesces bursts into one emit per
 *  `throttleMs` window (the window opens on the FIRST push and carries whatever
 *  is latest when it closes — a throttle, not a debounce). After every emit the
 *  heartbeat is re-armed, so a quiet pipeline still re-sends the last snapshot
 *  every `heartbeatMs` with a fresh seq/sentAt — that is what lets the panel
 *  tell "nothing changed" apart from "main is gone" (see isStale). */
export function createSnapshotScheduler(opts: {
  emit: (snapshot: PanelSnapshot) => void;
  throttleMs?: number;
  heartbeatMs?: number;
  now?: () => number;
  setTimeout?: typeof globalThis.setTimeout;
  clearTimeout?: typeof globalThis.clearTimeout;
}): SnapshotScheduler {
  const throttleMs = opts.throttleMs ?? SNAPSHOT_THROTTLE_MS;
  const heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
  const now = opts.now ?? (() => Date.now());
  const setT = (fn: () => void, ms: number): TimerHandle =>
    opts.setTimeout ? opts.setTimeout(fn, ms) : globalThis.setTimeout(fn, ms);
  const clearT = (handle: TimerHandle): void => {
    if (opts.clearTimeout) opts.clearTimeout(handle);
    else globalThis.clearTimeout(handle);
  };

  let latest: SnapshotBody | null = null;
  let seq = 0;
  let throttleTimer: TimerHandle | null = null;
  let heartbeatTimer: TimerHandle | null = null;
  let disposed = false;

  // No disposed check here on purpose: dispose() clears both timers, which is
  // the only thing that can reach send() after disposal.
  function send(): void {
    if (!latest) return;
    seq += 1;
    opts.emit({ ...latest, seq, sentAt: now() });
    if (heartbeatTimer !== null) clearT(heartbeatTimer);
    heartbeatTimer = setT(() => {
      heartbeatTimer = null;
      send();
    }, heartbeatMs);
  }

  return {
    push(body: SnapshotBody): void {
      if (disposed) return;
      latest = body;
      if (throttleTimer !== null) return;
      throttleTimer = setT(() => {
        throttleTimer = null;
        send();
      }, throttleMs);
    },

    flush(): void {
      if (disposed) return;
      if (throttleTimer !== null) {
        clearT(throttleTimer);
        throttleTimer = null;
      }
      send();
    },

    dispose(): void {
      disposed = true;
      if (throttleTimer !== null) clearT(throttleTimer);
      if (heartbeatTimer !== null) clearT(heartbeatTimer);
      throttleTimer = null;
      heartbeatTimer = null;
    },
  };
}

/** The panel has heard nothing for too long — main is gone, not merely quiet
 *  (a live main heartbeats every HEARTBEAT_MS). True at exactly the threshold. */
export function isStale(lastReceivedAt: number, now: number, staleAfterMs = STALE_AFTER_MS): boolean {
  return now - lastReceivedAt >= staleAfterMs;
}

/** Whole seconds since the meeting started, derived panel-side so the clock
 *  keeps ticking between snapshots. 0 for a missing or unparsable timestamp. */
export function elapsedSeconds(startedAtIso: string | null, now: number): number {
  if (!startedAtIso) return 0;
  const started = Date.parse(startedAtIso);
  if (Number.isNaN(started)) return 0;
  return Math.max(0, Math.floor((now - started) / 1000));
}

function pad(n: number): string {
  return n.toString().padStart(2, "0");
}

/** "HH:MM:SS", two-digit hours, floored and clamped at zero. */
export function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}
