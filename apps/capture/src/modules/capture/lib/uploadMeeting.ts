// apps/capture/src/modules/capture/lib/uploadMeeting.ts
// MEE-146: an Upload-tab submit files the audio as a MEETING — meeting.json
// (not import.json) plus an optional one-shot notes.txt, written AT SUBMIT.
// Submit is the only moment guaranteed to exist for every file length: the
// first sync fires when the transcript lands, planFolderSync is presence-keyed
// (a file already in the marker is never re-uploaded), and brain-side
// scan_notes is report-only — so for a short mp3 the editing window after
// submit is near-zero. There is no "type notes while it transcribes" phase.
//
// The notes writer deliberately does NOT reuse useNotesSave: that hook's
// live/sawLive/holding-file lifecycle is the live meeting's notes path (MEE-120
// is the precedent for what happens when something correct in every individual
// task changes WHEN a field can be edited). This reuses the PATTERN — the same
// serializeNotes format, the tmp-then-rename write, and the never-empty guard —
// with none of the lifecycle.
import { rename, writeTextFile, BaseDirectory } from "@tauri-apps/plugin-fs";
import { metadataToJson, type MeetingMetadata } from "@/lib/meeting-metadata";
import type { StampFields } from "@/lib/meetingStamp";
import { serializeNotes } from "@arvid/core/lib/transcript";
import { RECORDED_BY } from "../storage";

const DOC = { baseDir: BaseDirectory.Document } as const;

/** What the Upload tab's document header captures for one submit. */
export interface UploadMeetingDetails {
  /** Typed title; may be blank — uploadTitle falls back to the filename. */
  title: string;
  participants?: string;
  topic?: string;
  /** ISO — parsed from the editable date field, defaulted from the file's
   *  mtime. corpus.date_of prefers meta.startedAt, so this is what gives an
   *  uploaded meeting its real date rather than its upload date. */
  startedAt: string;
  /** Raw notes text (one-shot, typed before Transcribe). "" = none. */
  notes?: string;
}

/** The typed title wins; a blank one falls back to the file's base name —
 *  which is also what the field is prefilled with, so `recording_042.mp3`
 *  only stays the title if the user leaves it there on purpose. */
export function uploadTitle(typed: string, fileBaseName: string): string {
  const t = typed.trim();
  return t !== "" ? t : fileBaseName;
}

function pad(n: number): string { return n.toString().padStart(2, "0"); }

/** Local "YYYY-MM-DD HH:MM" for prefiling the editable date field. */
export function formatUploadDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/;

/** Parse the date field back to ISO. Accepts "YYYY-MM-DD" or
 *  "YYYY-MM-DD HH:MM" (local time). Anything else — including a cleared
 *  field — falls back to the file's mtime, so a mangled edit degrades to the
 *  prefill value rather than to the upload date. */
export function parseUploadDate(text: string, fallbackMs: number): string {
  const m = DATE_RE.exec(text.trim());
  if (m) {
    const d = new Date(
      Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      m[4] !== undefined ? Number(m[4]) : 0, m[5] !== undefined ? Number(m[5]) : 0,
    );
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date(fallbackMs).toISOString();
}

/** IO seam, defaulting to the real plugin-fs calls scoped to Document —
 *  mirrors writeImportManifest's injection pattern. */
export interface UploadMeetingIo {
  writeTextFileAt(relPath: string, content: string): Promise<void>;
  renameAt(oldRelPath: string, newRelPath: string): Promise<void>;
}
const realIo: UploadMeetingIo = {
  writeTextFileAt: (path, content) => writeTextFile(path, content, DOC),
  renameAt: (oldPath, newPath) =>
    rename(oldPath, newPath, {
      oldPathBaseDir: BaseDirectory.Document,
      newPathBaseDir: BaseDirectory.Document,
    }),
};

/** Write `<folderRel>/meeting.json` (routing: meeting.json is checked FIRST by
 *  the sweep, so this single file is what classifies the folder as a meeting)
 *  and, when there are notes, `<folderRel>/notes.txt`.
 *
 *  notes.txt MUST keep exactly that name — it is the meeting sync whitelist's
 *  key (meeting-sync.ts NAME_RE); any other name silently never leaves the
 *  machine. Written tmp-then-rename (writeTextFile truncates first; a
 *  mid-write crash must not destroy a landed file), and never written empty. */
export async function writeUploadMeetingFiles(
  folderRel: string,
  details: UploadMeetingDetails,
  fileBaseName: string,
  now: Date,
  io: UploadMeetingIo = realIo,
  stamp: StampFields = { visibility: "private" },
): Promise<void> {
  const meta: MeetingMetadata = {
    name: uploadTitle(details.title, fileBaseName),
    participants: details.participants,
    topic: details.topic,
    startedAt: details.startedAt,
    source: "file-upload",
    recordedBy: RECORDED_BY,
    ...stamp,
  };
  await io.writeTextFileAt(`${folderRel}/meeting.json`, metadataToJson(meta));

  // serializeNotes returns "" for blank input — the never-empty guard keys on
  // that, so whitespace-only notes never produce (or truncate to) an empty file.
  const body = serializeNotes([{ at: now, text: details.notes ?? "" }]);
  if (body === "") return;
  const target = `${folderRel}/notes.txt`;
  await io.writeTextFileAt(`${target}.tmp`, body);
  await io.renameAt(`${target}.tmp`, target);
}
