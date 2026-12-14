// The open build's twin of storage.ts: the same exports, with its own meetings
// folder and its own mark. Shell spec §5.2 says every module's folder is
// `arvid-<id>`; this is the one exception. `Arvid` is the folder customers see
// in Documents, and it is plainly different from closed Arvid's
// `arvid-capture`, so the two builds on one computer never share meetings.
// The name is fixed in every installed build once chosen. The folder is the
// build's own (`Arvid`, or `Arvid Staging` for the staging edition), set at
// build time; the same strings sit in src-tauri/src/identity.rs
// (OPEN_MEETINGS_ROOT, STAGING_MEETINGS_ROOT, OPEN_RECORDED_BY); a test
// compares them, and the open capability in tauri.open.conf.json scopes the
// same folder.
export const CAPTURE_ROOT = __ARVID_MEETINGS_ROOT__;

/** Written to meeting.json as `recordedBy`; the uploader accepts only folders
 *  that carry it. */
export const RECORDED_BY: string | undefined = "arvid-open";

/** One folder per meeting: transcript, summaries, audio, notes, meeting.json. */
export const EVENTS_DIR = `${CAPTURE_ROOT}/events`;

/** Per-session JSONL diagnostic traces, beside the events. */
export const LOGS_DIR = `${CAPTURE_ROOT}/logs`;

/** Pre-Start notes: under the root but outside events/, so no sync sweep can
 *  see it. */
export const NOTES_HOLDING_PATH = `${CAPTURE_ROOT}/notes-draft.txt`;

/** The prep document's header (title + byline), held beside its body. */
export const DRAFT_META_PATH = `${CAPTURE_ROOT}/notes-draft.meta.json`;
