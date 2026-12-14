// An Arvid account meeting's folder.
//
// The mark. `arvid-account.json`, `{ "arvidAccount": true, "eventId": "m-…" }`, is
// written once beside transcript.txt, so a later recovery can find the meeting's
// event. A meeting on the person's own cloud gets none. (It is not in
// meeting.json: that file's writer owns its shape.)
//
// "Saved". After a clean end the app tells the platform it has the meeting's
// text, with `POST <server>/api/events/<id>/saved`, and the platform deletes its
// temporary copy. It is sent once, and only when every one of these holds:
//   - the meeting is an account meeting, `event_end` has arrived, and the mark
//     has no `savedAt`;
//   - the stream delivered every frame without a gap and the end carried the next
//     id (the holder's `incomplete` / `cleanEnd`, see noteFrameId): an
//     `event_end` alone does not prove the app has every line;
//   - every committed source line is in transcript.txt on disk (read back, up to
//     20 times 500 ms apart; a meeting with no lines passes).
// In every other ending nothing is sent and the platform's own expiry deletes the
// copy. The answers: 200 writes `savedAt` into the mark; 409 (`not_ended`) is
// tried again after Retry-After, 15 calls at most; 503 and a network failure the
// same, 10 calls at most; Retry-After is capped at 10 s; 404 and every other
// answer stop at once (a removed key is never retried).
//
// The key. When the step ends, sent or not, the holder drops its copy. It also
// drops it when the meeting is over and no `event_end` came within NO_END_MS of
// Stop, and after
// a Start that never went live.
//
// Traced: `saved {at, ...}` with a status or a count, never an address, key or token.
import { useEffect, useRef } from "react";
import { BaseDirectory, mkdir, readFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { dropAccountKey, getSnapshot } from "./accountMeeting";

export interface AccountFolderArgs {
  folderName: string | null;
  eventId: string | null;
  rootDir: string;
  /** `event_end` has arrived. */
  ended: boolean;
  /** The committed lines (only `kind: "source"` entries are looked for on disk). */
  history: ReadonlyArray<{ kind: string; text: string }>;
  /** The meeting is over (or never went live): the key leaves memory if no end comes. */
  over: boolean;
  onTrace?: (type: string, data?: unknown) => void;
}

export interface AccountFolderDeps {
  mkdir: (path: string) => Promise<void>;
  writeText: (path: string, content: string) => Promise<void>;
  readText: (path: string) => Promise<string>;
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
}

const DEFAULT_DEPS: AccountFolderDeps = {
  mkdir: (p) => mkdir(p, { baseDir: BaseDirectory.Document, recursive: true }),
  writeText: (p, c) => writeTextFile(p, c, { baseDir: BaseDirectory.Document }),
  // Bytes and a TextDecoder: the open window may read files but has no read-text-file permission.
  readText: async (p) => new TextDecoder().decode(await readFile(p, { baseDir: BaseDirectory.Document })),
  fetchImpl: tauriFetch as unknown as typeof fetch,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => new Date(),
};

export const ACCOUNT_MARK = "arvid-account.json";
export const READ_BACK_TRIES = 20;
export const READ_BACK_GAP_MS = 500;
export const NOT_ENDED_CALLS = 15;
export const UNAVAILABLE_CALLS = 10;
export const RETRY_AFTER_CAP_S = 10;
/** How long the key waits for an `event_end` after Stop. The platform sends it only after its whole
 *  wrap-up: the drain (15 s and a 2 s grace), two folder flushes of up to 10 s, and the summary, one
 *  attempt of up to 150 s: about 190 s in the worst case, so five minutes. This is not the session's
 *  20 s rollup fallback, which stays as it is. */
export const NO_END_MS = 300_000;

export function useAccountFolder(args: AccountFolderArgs, deps: AccountFolderDeps = DEFAULT_DEPS): void {
  const { folderName, eventId, rootDir, ended, over } = args;
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const argsRef = useRef(args);
  argsRef.current = args;
  const markedRef = useRef<string | null>(null);
  const savingRef = useRef<string | null>(null);

  // The mark.
  useEffect(() => {
    const m = getSnapshot();
    if (!folderName || !eventId || m.eventId !== eventId) return;   // only an account meeting has a holder event
    // The event alone: a second Start without Clear has a new folder while the old event id is still
    // latched, and the old id must not be written into the new folder.
    if (markedRef.current === eventId) return;
    markedRef.current = eventId;
    const dir = `${rootDir}/${folderName}`;
    void (async () => {
      try {
        await depsRef.current.mkdir(dir);
        await depsRef.current.writeText(`${dir}/${ACCOUNT_MARK}`, JSON.stringify({ arvidAccount: true, eventId }));
      } catch {
        markedRef.current = null;
      }
    })();
  }, [folderName, eventId, rootDir]);

  // "Saved".
  useEffect(() => {
    const m = getSnapshot();
    if (!ended || !folderName || !eventId || m.eventId !== eventId) return;   // only an account meeting has a holder event
    if (savingRef.current === eventId) return;
    savingRef.current = eventId;
    void saveStep(argsRef, depsRef, folderName, eventId).finally(() => {
      // Not a later meeting's key: a new Start has moved the holder on.
      if (getSnapshot().eventId === eventId) dropAccountKey();
    });
  }, [ended, folderName, eventId]);

  // The key, when no end comes.
  useEffect(() => {
    if (!over || ended || getSnapshot().key === null) return;
    const t = setTimeout(() => dropAccountKey(), NO_END_MS);
    return () => clearTimeout(t);
  }, [over, ended]);
}

type Ref<T> = { current: T };

function retryAfterMs(res: Response | null, fallbackS: number): number {
  const raw = res?.headers.get("Retry-After");
  const n = raw === null || raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  const s = Number.isFinite(n) && n >= 0 ? n : fallbackS;
  return Math.min(s, RETRY_AFTER_CAP_S) * 1000;
}

async function saveStep(
  argsRef: Ref<AccountFolderArgs>, depsRef: Ref<AccountFolderDeps>, folderName: string, eventId: string,
): Promise<void> {
  const d = depsRef.current;
  const trace = (data: Record<string, unknown>): void => {
    try { argsRef.current.onTrace?.("saved", data); } catch { /* never break the meeting */ }
  };
  const dir = `${argsRef.current.rootDir}/${folderName}`;
  const markPath = `${dir}/${ACCOUNT_MARK}`;

  // Sent once: a mark with `savedAt` is a meeting already saved (a remount, a second end).
  try {
    const mark = JSON.parse(await d.readText(markPath)) as { savedAt?: unknown } | null;
    if (typeof mark?.savedAt === "string") return;
  } catch { /* no mark yet, or an unreadable one */ }

  const m = getSnapshot();
  if (m.incomplete || !m.cleanEnd) { trace({ at: "incomplete" }); return; }
  if (!m.server || !m.key) { trace({ at: "no_key" }); return; }

  // Every committed line is in transcript.txt (the writer appends on a chain and exposes no promise).
  let onDisk = false;
  for (let i = 0; i < READ_BACK_TRIES && !onDisk; i += 1) {
    if (i > 0) await d.sleep(READ_BACK_GAP_MS);
    let text = "";
    try { text = await d.readText(`${dir}/transcript.txt`); } catch { /* not written yet */ }
    const lines = argsRef.current.history.filter((h) => h.kind === "source").map((h) => h.text.trim()).filter((t) => t !== "");
    onDisk = lines.every((l) => text.includes(l));
  }
  if (!onDisk) { trace({ at: "not_on_disk" }); return; }

  const url = `${m.server.replace(/\/+$/, "")}/api/events/${encodeURIComponent(eventId)}/saved`;
  let notEnded = 0;
  let unavailable = 0;
  for (;;) {
    let res: Response | null = null;
    try {
      res = await d.fetchImpl(url, { method: "POST", headers: { Authorization: `Bearer ${m.key}` } });
    } catch { /* a network failure is retried like a 503 */ }
    if (res !== null && res.status === 200) {
      const body = (await res.json().catch(() => null)) as { deleted?: unknown } | null;
      trace({ at: "ok", ...(typeof body?.deleted === "number" ? { deleted: body.deleted } : {}) });
      try { await d.writeText(markPath, JSON.stringify({ arvidAccount: true, eventId, savedAt: d.now().toISOString() })); } catch { /* the platform has emptied its copy; the mark is a convenience */ }
      return;
    }
    if (res !== null && res.status === 409) {
      notEnded += 1;
      if (notEnded >= NOT_ENDED_CALLS) { trace({ at: "gave_up", status: 409 }); return; }
      await d.sleep(retryAfterMs(res, 2));
      continue;
    }
    if (res === null || res.status === 503) {
      unavailable += 1;
      if (unavailable >= UNAVAILABLE_CALLS) { trace({ at: "gave_up", status: res === null ? 0 : 503 }); return; }
      await d.sleep(retryAfterMs(res, 1));
      continue;
    }
    trace({ at: "refused", status: res.status });
    return;
  }
}
