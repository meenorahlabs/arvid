// Pure helpers for meeting metadata — no Tauri, no DOM. The
// useMeetingMetadataSave hook + App render drive these. See the metadata
// design spec (docs/superpowers/specs/2026-06-29-meeting-metadata-design.md).

/** meeting.json schema version. v1 = the MEE-35 shape (no version field);
 *  v2 adds the MEE-46 sync fields below. */
export const MEETING_SCHEMA_VERSION = 2;

export interface MeetingMetadata {
  name?: string;
  participants?: string;
  topic?: string;
  references?: string;
  // auto-captured (not user-entered) — JSON only, never in the header
  startedAt?: string; // ISO
  dual?: boolean;
  yourLang?: string;
  theirLang?: string;
  // MEE-46 sync fields — auto-captured, JSON only
  endedAt?: string; // ISO, set by the stop-flush finalize patch
  durationSeconds?: number;
  /** Written (true) only when the server ended the meeting because transcription was lost. Arvid then keeps the voice
   *  files of the meeting, so the person still has the sound. */
  transcriptLost?: boolean;
  /** Wall-clock seconds the mic track was reported muted by the UA — the
   *  source stopped supplying audio. The consumer rounds, so 0 means tracked
   *  and under half a second; absent means an older file that never knew. */
  micMutedSeconds?: number;
  eventId?: string; // server event id
  micDevice?: string; // selected mic label
  appVersion?: string;
  personId?: string; // legacy label, no longer written by the app (0.0.28+) — attribution is the sync token / bucket path (MEE-46 S6); kept for old files
  /** MEE-146: set on meetings created by the Upload tab (audio off the user's
   *  own disk). A deliberate key, not decoration — it reaches `item.meta` in
   *  arvid-brain, so it is the hook for a future monologue gate and the
   *  migration marker if uploads are ever re-kinded. Live meetings omit it.
   *  `ask` (MEE-236): a standalone assist ask's folder — no transcript, so
   *  every consumer's no-transcript skip applies; the key exists so a reader
   *  can tell it from a meeting. */
  source?: "file-upload" | "ask";
  /** When a sound file was added as a meeting (ISO); `startedAt` is then the meeting's own time. */
  addedAt?: string;
  /** The languages spoken in an added file; the serializer leaves out anything but a list of texts. */
  languages?: string[];
  /** The added sound file's own name, which the page shows in the facts and which tells the clearing what ending Arvid's copy has. */
  soundFile?: string;
  /** MEE-214: provenance for the photos added during a live meeting — one
   *  record per `photo_NN.*` in the event folder. The description text lives
   *  in `visual.txt` (the notes-shaped sibling), never here; this is the
   *  machine-readable index of it: which file, when (ISO — the line format
   *  carries no date or zone), how it came in, and whether a description was
   *  produced. Omitted when there are none. */
  visuals?: MeetingVisual[];
  calendarEvent?: CalendarEventRecord;
  /** Which build recorded the meeting. Only the open build sets it; the
   *  closed build leaves it unset, so its meeting.json is unchanged. */
  recordedBy?: string;
  /** Whose meeting it is. Written from the kind's own keys only. */
  owner?: MeetingOwner;
  /** Which computer recorded it (a random id this install made). */
  deviceId?: string;
  /** "team" when the live meeting was shared with the team's storage, "private" for every other meeting and writer;
   *  the writers set it, the serializer adds no default. */
  visibility?: Visibility;
  /** What made the transcript, summary and pictures. */
  madeWith?: MadeWith;
}

/** Who may see a meeting: "team" is shared with the team's storage, "private" stays with the owner. */
export type Visibility = "team" | "private";

export type OwnerKind = "google" | "microsoft" | "arvid-account";

export interface MeetingOwner {
  kind: OwnerKind;
  id?: string;
  email?: string;
  company?: string;
  account?: string;
  person?: string;
}

export type MadeWithService = "arvid-platform" | "google-vertex" | "azure";

export interface MadeBy {
  service: MadeWithService;
  profile?: number;
  model?: string;
}

export interface MadeWith {
  transcript?: MadeBy;
  summary?: MadeBy;
  pictures?: MadeBy;
}

export interface MeetingVisual {
  file: string;
  takenAt: string; // ISO
  /** How the photo was acquired. `camera` (MEE-226) is a frame the user took
   *  with a camera; unlike `paste` and `file` it has NO original on disk to
   *  re-describe from, so what was captured is the only copy that will exist. */
  source: "paste" | "file" | "camera";
  status: "pending" | "described" | "failed";
  /** Why `status` is `failed`. `unavailable` = no describer was wired in the
   *  build that wrote this (the record predates the vision pipeline);
   *  `failed` = a describer ran and errored. Kept apart because THIS file
   *  syncs: a later reader must not mistake "never attempted" for "the
   *  gateway failed", or the other way round. */
  failure?: "unavailable" | "failed";
  model?: string;
}

/** MEE-275: the calendar event a live meeting was linked to at Start (the
 *  running one, or the one starting within 15 min). Written by Capture from
 *  what Rust answers (`calendar_linked_event`); this file syncs, so the record
 *  reaches the bucket and arvid-brain's `item.meta`. `provider` is the
 *  provider's id ("google"; others later) — a string here on purpose, so a new
 *  provider changes nothing in this file. `attendees` is present only when the
 *  person switched "Add attendees to the meeting record" on — absent means
 *  "not shared", never "nobody came". Times are RFC 3339 UTC. */
export interface CalendarEventRecord {
  provider: string;
  id: string;
  title: string;
  start: string;
  end: string;
  conference: { kind: string; url: string } | null;
  link: string | null;
  organizer: string | null;
  attendees?: Array<{ email: string; name: string | null; response: string }>;
}

/** Trim; map whitespace-only / undefined to undefined. */
function clean(s: string | undefined): string | undefined {
  const t = (s ?? "").trim();
  return t === "" ? undefined : t;
}

/** Render the transcript header block. Only non-empty user fields produce a
 *  line; references newlines flatten to ", ". Returns "" when there is nothing
 *  to show (so a blank meeting writes no header). When non-empty, ends with a
 *  40-dash separator line and a trailing newline. */
export function metadataToHeader(meta: MeetingMetadata): string {
  const lines: string[] = [];
  const name = clean(meta.name);
  const participants = clean(meta.participants);
  const topic = clean(meta.topic);
  const references = clean(meta.references);
  if (name) lines.push(`# Meeting: ${name}`);
  if (participants) lines.push(`# Participants: ${participants}`);
  if (topic) lines.push(`# Topic: ${topic}`);
  if (references) lines.push(`# References: ${references.replace(/\s*\n\s*/g, ", ")}`);
  if (lines.length === 0) return "";
  return lines.join("\n") + "\n" + "-".repeat(40) + "\n";
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The owner record from its kind's known keys, in a fixed order; undefined for an unknown kind. */
function ownerForJson(owner: unknown): Record<string, string> | undefined {
  if (!owner || typeof owner !== "object") return undefined;
  const o = owner as Record<string, unknown>;
  const keys =
    o.kind === "google" || o.kind === "microsoft" ? ["id", "email", "company"]
    : o.kind === "arvid-account" ? ["account", "person"]
    : undefined;
  if (!keys) return undefined;
  const out: Record<string, string> = { kind: o.kind as string };
  for (const k of keys) if (isText(o[k])) out[k] = o[k] as string;
  return out;
}

/** One madeWith entry: the service, then a profile number (platform) or a model (a company's own cloud). */
function madeByForJson(by: unknown): Record<string, unknown> | undefined {
  if (!by || typeof by !== "object") return undefined;
  const b = by as Record<string, unknown>;
  if (b.service === "arvid-platform") {
    const out: Record<string, unknown> = { service: b.service };
    if (typeof b.profile === "number" && Number.isInteger(b.profile) && b.profile >= 1) out.profile = b.profile;
    return out;
  }
  if (b.service === "google-vertex" || b.service === "azure") {
    const out: Record<string, unknown> = { service: b.service };
    if (isText(b.model)) out.model = b.model;
    return out;
  }
  return undefined;
}

function madeWithForJson(madeWith: unknown): Record<string, unknown> | undefined {
  if (!madeWith || typeof madeWith !== "object") return undefined;
  const m = madeWith as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ["transcript", "summary", "pictures"]) {
    const by = madeByForJson(m[k]);
    if (by) out[k] = by;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Serialize to a pretty JSON string for meeting.json (trailing newline).
 *  Empty user fields are omitted; auto fields are included when present. */
export function metadataToJson(meta: MeetingMetadata): string {
  const out: Record<string, unknown> = { schemaVersion: MEETING_SCHEMA_VERSION };
  const name = clean(meta.name);
  const participants = clean(meta.participants);
  const topic = clean(meta.topic);
  const references = clean(meta.references);
  if (name) out.name = name;
  if (participants) out.participants = participants;
  if (topic) out.topic = topic;
  if (references) out.references = references;
  if (meta.startedAt) out.startedAt = meta.startedAt;
  if (typeof meta.dual === "boolean") out.dual = meta.dual;
  if (meta.yourLang) out.yourLang = meta.yourLang;
  if (meta.theirLang) out.theirLang = meta.theirLang;
  if (meta.endedAt) out.endedAt = meta.endedAt;
  if (meta.transcriptLost === true) out.transcriptLost = true;
  if (typeof meta.durationSeconds === "number") out.durationSeconds = meta.durationSeconds;
  if (typeof meta.micMutedSeconds === "number") out.micMutedSeconds = meta.micMutedSeconds;
  if (meta.eventId) out.eventId = meta.eventId;
  if (meta.micDevice) out.micDevice = meta.micDevice;
  if (meta.appVersion) out.appVersion = meta.appVersion;
  if (meta.personId) out.personId = meta.personId;
  if (meta.source) out.source = meta.source;
  if (meta.addedAt) out.addedAt = meta.addedAt;
  if (Array.isArray(meta.languages) && meta.languages.length > 0 && meta.languages.every(isText)) out.languages = meta.languages;
  if (isText(meta.soundFile)) out.soundFile = meta.soundFile;
  if (meta.visuals && meta.visuals.length > 0) out.visuals = meta.visuals;
  if (meta.calendarEvent) out.calendarEvent = meta.calendarEvent;
  if (meta.recordedBy) out.recordedBy = meta.recordedBy;
  const owner = ownerForJson(meta.owner);
  if (owner) out.owner = owner;
  if (isText(meta.deviceId)) out.deviceId = meta.deviceId;
  if (meta.visibility === "team" || meta.visibility === "private") out.visibility = meta.visibility;
  const madeWith = madeWithForJson(meta.madeWith);
  if (madeWith) out.madeWith = madeWith;
  return JSON.stringify(out, null, 2) + "\n";
}
