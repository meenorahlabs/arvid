// src/hooks/useNotesSave.ts
// Whole-file writer for the notes page. The notes body is serialized from the
// block array and written in FULL on a ~500ms debounce, so editing a block the
// user already wrote rewrites the file — the old append-per-line writer could
// only ever add to it.
//
// Three things here are load-bearing and easy to get wrong:
//
//  1. Writes go to `<target>.tmp` and are then renamed onto the target.
//     writeTextFile truncates before writing, so an in-place whole-file write
//     that crashes mid-syscall destroys notes that were already safely on disk.
//     The append-only writer could not do that. (`.tmp` also fails meeting-sync's
//     NAME_RE, so a stranded temp file can never leak into a sync plan.)
//  2. The never-empty guard: an empty body is never written over a file that has
//     content. This is what makes Clear/New meeting (`setNotes([])`) and transient
//     empty states unable to truncate real notes.
//  3. The folder-pin effect enqueues an ADOPTION write. Because the debounce is
//     content-keyed, a body already written to the holding file pre-Start is
//     identical to the body that must land in the event folder at Start — without
//     an explicit write on pin the skip fires and `<event>/notes.txt` is never
//     created at all, so the meeting-over sync uploads nothing.
//
// Mirrors useMeetingMetadataSave's debounce + stop-flush + unmount-flush shape.

import { useEffect, useRef, useState } from "react";
import { BaseDirectory, mkdir, rename, writeTextFile } from "@tauri-apps/plugin-fs";
import { eventFolderName, serializeNotes } from "@arvid/core/lib/transcript";

const DEBOUNCE_MS = 500;

export interface NoteEntry {
  id: string;
  at: Date;
  text: string;
}

export interface NotesSave {
  /** Path of the event-folder notes.txt once a write has landed there. */
  savedPath: string | null;
  /** Cancel the debounce, write the latest body, resolve when the whole write
   *  chain settles. Never rejects — errors are swallowed and logged. */
  flush: () => Promise<void>;
}

export function useNotesSave(
  notes: NoteEntry[],
  sessionName: string,
  startedAt: Date | null,
  /** true while the meeting is running; the true->false edge flushes (covers a
   *  clean Stop AND the auto-end paths, which never blur and never click Stop). */
  live: boolean,
  rootDir: string = "arvid-broadcaster/events",
  /** Where pre-Start notes go, before an event folder exists. null = don't
   *  persist before Start. */
  holdingPath: string | null = null,
  /** Has this meeting genuinely gone LIVE? Gates discarding the holding file.
   *  Pressing Start is NOT enough: a failed connect (a 401 killed one a second
   *  in on 2026-08-06) would otherwise adopt the prep notes into a dead event
   *  folder and empty the draft, losing the agenda from the page. */
  sawLive: boolean = false,
  onTrace?: (type: string, data?: unknown) => void,
): NotesSave {
  const [savedPath, setSavedPath] = useState<string | null>(null);

  const folderRef = useRef<string | null>(null);
  const dirReadyRef = useRef(false);
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWrittenRef = useRef<string | null>(null);

  const onTraceRef = useRef(onTrace);
  onTraceRef.current = onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break the save path */ }
  };
  // enqueueWrite() re-fires on every real content edit (debounced), plus the
  // adoption write, the live-edge flush, and the unmount flush — a per-item
  // (per-edit) path, not a one-shot. A persistent failure (mis-scoped
  // capability, full disk) would otherwise trace once per edit for the rest
  // of the meeting. Latch: trace the first, stay silent after.
  const writeErrorsRef = useRef(0);

  // Serialize once per render. The debounce keys on this STRING (content), not
  // on the array identity — App re-renders on every SSE frame with a fresh
  // array, and keying on identity would reset the timer every frame so it would
  // never fire during active speech. Same rationale as useMeetingMetadataSave.
  const body = serializeNotes(notes);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const holdingRef = useRef(holdingPath);
  holdingRef.current = holdingPath;

  // The body most recently ENQUEUED, outcome not yet known. Deduping on enqueue
  // rather than on completion is deliberate: the adoption write and the debounce
  // can both be triggered for identical content within the same tick, and a
  // guard that only closes once the write RESOLVES would let the second through
  // whenever the first hadn't finished yet — a double write whose likelihood
  // depends on disk speed. Reset to null on failure so a transient error stays
  // retryable, and on target change so adoption is never skipped.
  const inFlightRef = useRef<string | null>(null);

  // Set once the holding file has been cleared for the CURRENT session. Reset
  // only on folder pin (Start), so the clear can fire at most once per
  // meeting even though every later event-folder write (an edit after Start)
  // passes through the same success path below.
  const holdingClearedRef = useRef(false);
  // Whether a write has already landed in the event folder this session. The
  // clear needs BOTH that and `sawLive`, and they can arrive in either order —
  // adoption usually lands first (Start), live a moment later.
  const folderWriteLandedRef = useRef(false);
  const sawLiveRef = useRef(sawLive);
  sawLiveRef.current = sawLive;

  /** Discard the holding copy. Deliberately a plain writeTextFile rather than
   *  enqueueWrite: the never-empty guard exists to stop an empty body reaching
   *  notes.txt, and this IS a deliberate empty write, aimed at a different file.
   *  Truncate in place rather than remove() so no fs:allow-remove is needed.
   *  Idempotent — at most once per session. */
  const clearHolding = async () => {
    if (holdingClearedRef.current || !holdingRef.current) return;
    holdingClearedRef.current = true;
    try {
      await writeTextFile(holdingRef.current, "", { baseDir: BaseDirectory.Document });
    } catch (e) {
      console.warn("[useNotesSave] holding-file clear failed:", e);
    }
  };

  /** Queue a whole-file write of the current body. Returns the chain so callers
   *  can await it. No-ops when there is nothing to write, when the body is
   *  already written or already queued, or when there is no target yet. */
  const enqueueWrite = (): Promise<void> => {
    const text = bodyRef.current;
    const folder = folderRef.current;
    const target = folder ? `${folder}/notes.txt` : holdingRef.current;
    // (2) never-empty guard, plus idempotence against both the last written and
    // the currently queued body.
    if (!target || text === "" ||
        text === lastWrittenRef.current || text === inFlightRef.current) {
      return writeChainRef.current;
    }
    inFlightRef.current = text;
    const dir = target.slice(0, target.lastIndexOf("/"));
    writeChainRef.current = writeChainRef.current.then(async () => {
      try {
        if (!dirReadyRef.current) {
          await mkdir(dir, { baseDir: BaseDirectory.Document, recursive: true });
          dirReadyRef.current = true;
        }
        // (1) temp + rename, never straight onto the target.
        await writeTextFile(`${target}.tmp`, text, { baseDir: BaseDirectory.Document });
        await rename(`${target}.tmp`, target, {
          oldPathBaseDir: BaseDirectory.Document,
          newPathBaseDir: BaseDirectory.Document,
        });
        lastWrittenRef.current = text;
        if (folder) {
          setSavedPath(target);
          folderWriteLandedRef.current = true;
          // The pre-Start body is now durable in the event folder, so the
          // holding copy is a stale duplicate — but only discard it once the
          // meeting has genuinely gone LIVE. A failed connect must leave the
          // draft alone: on 2026-08-06 a 401 killed a meeting one second in and
          // took a prepared agenda with it, because this was gated on Start.
          if (sawLiveRef.current) await clearHolding();
        }
      } catch (e) {
        inFlightRef.current = null;   // retryable — a later edit or flush retries
        console.warn("[useNotesSave] write failed:", e);
        writeErrorsRef.current += 1;
        if (writeErrorsRef.current === 1) {
          // Classification only — the exception text can carry a filesystem path.
          trace("save", { what: "notes", at: "error", stage: "write" });
        }
      }
    });
    return writeChainRef.current;
  };

  const cancelTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const flush = (): Promise<void> => {
    cancelTimer();
    return enqueueWrite();
  };
  // Ref'd so the edge/unmount effects always see the current closure without
  // re-running on every render.
  const flushRef = useRef(flush);
  flushRef.current = flush;

  // (3) Folder pin. startedAt null -> set means the TARGET changed under us,
  // even though the body may be byte-identical to what the holding file already
  // holds. Reset the content marker and the mkdir latch, drop the previous
  // session's savedPath, and adopt: write the current body into the new folder.
  //
  // Deliberately does NOT reset writeChainRef — a holding-file write may still
  // be in flight and the first event-folder write must queue behind it.
  useEffect(() => {
    if (!startedAt) return;
    // Was this body already written (or queued) against the PREVIOUS target?
    // If so the content-keyed skip would suppress the write to the new one, and
    // an explicit adoption write is the only thing that creates it. If not —
    // the ordinary first-mount case — there is nothing to adopt and the debounce
    // below does the first write, so an immediate one here would just duplicate.
    const carried =
      lastWrittenRef.current !== null || inFlightRef.current !== null;
    folderRef.current = `${rootDir}/${eventFolderName(sessionName, startedAt)}`;
    lastWrittenRef.current = null;
    inFlightRef.current = null;
    dirReadyRef.current = false;
    holdingClearedRef.current = false;
    folderWriteLandedRef.current = false;
    writeErrorsRef.current = 0;
    setSavedPath(null);
    if (carried) void enqueueWrite();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedAt, sessionName, rootDir]);

  // Debounced write on every content change.
  useEffect(() => {
    cancelTimer();
    timerRef.current = setTimeout(() => { void enqueueWrite(); }, DEBOUNCE_MS);
    return cancelTimer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body, startedAt]);

  // Unpin when the session is cleared (New meeting): drop any pending debounce
  // so it cannot fire against the holding file after the page was emptied, and
  // forget the folder so a later write can't reach the finished meeting.
  //
  // Fires ONLY on the set->null transition. Guarding on `!startedAt` alone would
  // cancel the debounce on every render of the entire pre-Start period — the
  // timer is set by the effect above and killed by this one on the very same
  // commit — so prep notes would never reach the holding file.
  const prevStartedAtRef = useRef(startedAt);
  useEffect(() => {
    const wasStarted = prevStartedAtRef.current !== null;
    prevStartedAtRef.current = startedAt;
    if (!wasStarted || startedAt) return;
    cancelTimer();
    folderRef.current = null;
    dirReadyRef.current = false;
    lastWrittenRef.current = null;
    inFlightRef.current = null;
    setSavedPath(null);
  }, [startedAt]);

  // The two conditions for discarding the draft — a landed event-folder write
  // and the meeting going live — arrive in either order. The write path handles
  // "live already true"; this handles the usual case, where adoption lands at
  // Start and `live` follows a moment later. Queued on the write chain so it can
  // never overtake an in-flight write.
  useEffect(() => {
    if (!sawLive || !folderWriteLandedRef.current || holdingClearedRef.current) return;
    writeChainRef.current = writeChainRef.current.then(clearHolding);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sawLive]);

  // Flush on the live true->false edge. This is the ONLY path that catches an
  // auto-end (STT death, max duration): those reach neither a Stop click nor a
  // blur, and the page freezes with the last edit still in the debounce window.
  const prevLiveRef = useRef(live);
  useEffect(() => {
    if (prevLiveRef.current && !live) void flushRef.current();
    prevLiveRef.current = live;
  }, [live]);

  // Flush on unmount so a final edit is never lost.
  useEffect(() => () => { void flushRef.current(); }, []);

  return { savedPath, flush };
}
