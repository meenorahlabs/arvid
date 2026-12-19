// Overwrites meeting.json in the per-event folder whenever the metadata
// changes — the source of truth for meeting context (see the metadata design
// spec). Mirrors useNotesSave's per-session folder pin + lazy mkdir +
// serialized write chain, but OVERWRITES (not appends): once at once when the
// folder is pinned (the caller pins only when the meeting went live), then
// debounced (~500ms) on every edit, name included, with a flush on
// stop/unmount so the last edit is never lost.

import { useEffect, useRef } from "react";
import { BaseDirectory, mkdir, writeTextFile } from "@tauri-apps/plugin-fs";
import { eventFolderName } from "@arvid/core/lib/transcript";
import { metadataToJson, type MeetingMetadata } from "@/lib/meeting-metadata";
import { hold, inTurn, release, renamedTo, visibilityTo } from "@/lib/meetingFile";

const DEBOUNCE_MS = 500;
const idOfFolder = (folder: string) => folder.slice(folder.lastIndexOf("/") + 1);
/** The meta as the file now has it: a rename made since is the name ("" = none). */
const withRenamed = (id: string, meta: MeetingMetadata): MeetingMetadata => {
  const name = renamedTo(id);
  return name === undefined ? meta : { ...meta, name: name === "" ? undefined : name };
};
/** The meta with a visibility set since applied. */
const withVisibility = (id: string, meta: MeetingMetadata): MeetingMetadata => {
  const visibility = visibilityTo(id);
  return visibility === undefined ? meta : { ...meta, visibility };
};
const asFile = (id: string, meta: MeetingMetadata): MeetingMetadata => withVisibility(id, withRenamed(id, meta));

export interface MeetingMetadataSave {
  /** Rewrite the LAST WRITTEN meeting.json with `patch` merged in. Exists for
   *  the one fact that can only be known after the stop-flush: a photo whose
   *  description was still in flight when the meeting ended (MEE-214). The
   *  stop-flush honestly says `pending` and unpins the folder, so nothing
   *  else can reach the file; the Activity's beforeSync settles the describe
   *  and amends here BEFORE the folder is planned — the sync marker is
   *  presence-keyed and the bucket create-only, so a later write would never
   *  be uploaded. Queued behind that last write on its own chain (a new
   *  meeting's folder pin resets the main chain, not this one); keeps the
   *  finalize fields; a no-op when nothing was written yet or the patch
   *  changes nothing. Never rejects. */
  amend: (patch: Partial<MeetingMetadata>) => Promise<void>;
}

export function useMeetingMetadataSave(
  meta: MeetingMetadata,
  sessionName: string,
  startedAt: Date | null,
  enabled: boolean,
  rootDir: string = "arvid-broadcaster/events",
  finalize?: () => Partial<MeetingMetadata>,
  onTrace?: (type: string, data?: unknown) => void,
): MeetingMetadataSave {
  const folderRef = useRef<string | null>(null);
  const dirReadyRef = useRef(false);
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The last write queued: what `amend` builds on. */
  const lastRef = useRef<{ folder: string; path: string; meta: MeetingMetadata; chain: Promise<void> } | null>(null);
  /** The body most recently queued; the debounce skips a write that would repeat it. */
  const lastQueuedRef = useRef<string | null>(null);
  /** The meeting id this hook holds (lib/meetingFile): from the pin until the last write has settled. */
  const heldRef = useRef<string | null>(null);

  const onTraceRef = useRef(onTrace);
  onTraceRef.current = onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break the save path */ }
  };
  // flush() re-fires on every real metadata edit (debounced), plus the stop-
  // and unmount-flushes — a per-item (per-edit) path, not a one-shot. A
  // persistent failure (mis-scoped capability, full disk) would otherwise
  // trace once per edit for the rest of the meeting. Latch: trace the first,
  // stay silent after.
  const writeErrorsRef = useRef(0);
  // Serialize once per render; the debounce keys on this STRING (content), not
  // the meta object identity. App re-renders on every SSE frame with a fresh
  // `meta` object — identical content yields an identical string, so the
  // debounce timer is NOT reset by render churn (keying on object identity
  // would reset it every frame and it would never fire during active speech).
  const json = metadataToJson(meta);
  const latestJsonRef = useRef(json);
  latestJsonRef.current = json;
  const latestMetaRef = useRef(meta);
  latestMetaRef.current = meta;
  // Ref'd so the stop-flush effect sees the latest closure without re-running.
  const finalizeRef = useRef(finalize);
  finalizeRef.current = finalize;

  // Pin the per-session folder; reset write state.
  useEffect(() => {
    if (!enabled || !startedAt) return;
    folderRef.current = `${rootDir}/${eventFolderName(sessionName, startedAt)}`;
    const id = idOfFolder(folderRef.current);
    if (heldRef.current !== null && heldRef.current !== id) release(heldRef.current);
    hold(id);
    heldRef.current = id;
    dirReadyRef.current = false;
    writeChainRef.current = Promise.resolve();
    writeErrorsRef.current = 0;
    lastQueuedRef.current = null;
    flush();   // the first write does not wait for the debounce
  }, [enabled, sessionName, startedAt, rootDir]);

  // One write (lazy mkdir + overwrite; best-effort), as a chain step.
  const write = (folder: string, path: string, body: string) => async () => {
    try {
      if (!dirReadyRef.current) {
        await mkdir(folder, { baseDir: BaseDirectory.Document, recursive: true });
        dirReadyRef.current = true;
      }
      await writeTextFile(path, body, { baseDir: BaseDirectory.Document }); // overwrite
    } catch (e) {
      console.warn("[useMeetingMetadataSave] write failed:", e);
      writeErrorsRef.current += 1;
      if (writeErrorsRef.current === 1) {
        // Classification only — the exception text can carry a filesystem path.
        trace("save", { what: "meeting_json", at: "error", stage: "write" });
      }
    }
  };

  // Overwrite meeting.json with the latest metadata (serialized; best-effort).
  const flush = (extra?: Partial<MeetingMetadata>) => {
    const folder = folderRef.current;
    if (!folder) return;
    const path = `${folder}/meeting.json`;
    const meta = extra ? { ...latestMetaRef.current, ...extra } : latestMetaRef.current;
    const body = extra ? metadataToJson(meta) : latestJsonRef.current;
    lastQueuedRef.current = body;
    writeChainRef.current = writeChainRef.current.then(write(folder, path, body));
    lastRef.current = { folder, path, meta, chain: writeChainRef.current };
  };

  // Lets go of the folder once the write queued last has settled (it never rejects), unless it was pinned again.
  const releaseAfterWrite = () => {
    const id = heldRef.current;
    heldRef.current = null;
    if (id === null) return;
    void writeChainRef.current.then(() => { if (heldRef.current !== id) release(id); });
  };

  // In the meeting's turn, with a rename made since applied when the body is made.
  const amend = (patch: Partial<MeetingMetadata>): Promise<void> => {
    const last = lastRef.current;
    if (!last) return Promise.resolve();
    const id = idOfFolder(last.folder);
    last.chain = last.chain.then(() => inTurn(id, async () => {
      const meta = { ...last.meta, ...patch };
      const body = metadataToJson(asFile(id, meta));
      if (body === metadataToJson(asFile(id, last.meta))) return;
      trace("save", { what: "meeting_json", at: "amend" });
      last.meta = meta;
      await write(last.folder, last.path, body)();
    }));
    return last.chain;
  };

  // Debounced write on every metadata change.
  useEffect(() => {
    if (!enabled || !startedAt) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (latestJsonRef.current !== lastQueuedRef.current) flush();
    }, DEBOUNCE_MS);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [json, enabled, startedAt]);   // keyed on CONTENT (json), not meta identity

  // Flush the pending write when the session stops (enabled -> false), then
  // UNPIN the folder. After a meeting ends, the App resets the metadata fields
  // to default for the next meeting; nulling folderRef here means that later
  // empty `details` can never reach the just-finished meeting.json — neither a
  // stray debounce write (also blocked by the !enabled guard) nor the unmount
  // flush. flush() captures folderRef.current synchronously before the async
  // write, so nulling right after is safe. The folder re-pins on the next
  // meeting's start (the folder-pin effect re-keys on the new startedAt).
  const prevEnabledRef = useRef(enabled);
  useEffect(() => {
    if (prevEnabledRef.current && !enabled) {
      if (timerRef.current) clearTimeout(timerRef.current);
      // The stop-flush is the ONLY write that can carry end-of-meeting facts
      // (endedAt/duration): the App's endedAt state lands a render AFTER this
      // effect has flushed and unpinned the folder, so it can never reach the
      // file through the normal debounce path.
      flush(finalizeRef.current?.());
      folderRef.current = null;
      releaseAfterWrite();
    }
    prevEnabledRef.current = enabled;
  }, [enabled]);

  // Flush on unmount so a final edit is never lost.
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    flush();
    releaseAfterWrite();
  }, []);

  return { amend };
}
