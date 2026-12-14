// apps/capture/src/modules/capture/hooks/useVisualContext.ts
// The IO owner for visual context (MEE-214 slice 1): a photo added during a
// live meeting lands as `photo_NN.<ext>` in the event folder, is described
// through the INJECTED `describe` seam, and is recorded as one line in
// `visual.txt` — the notes.txt line shape, stamped with the capture moment.
// Every shape decision is in ../lib/visualContext.ts; this file is the state
// and the disk.
//
// The writer is useNotesSave's whole-file shape — tmp + rename, never-empty,
// content-keyed debounce, one serialized write chain — because descriptions
// arrive out of capture order and a pending entry's line changes when its
// text lands, so append-per-line cannot represent the file. Capture-only,
// hence a module hook and not core (ARCHITECTURE.md, the core rule).
//
// Two things here are load-bearing:
//
//  1. The entry list lives in a REF and is mirrored to state. Writes serialize
//     from the ref. `settle()` awaits in-flight describes and then flushes in
//     the same async turn — before React has re-rendered — so a body computed
//     from render state would still say "(description pending)" for a
//     description that has already landed, and that stale line is exactly
//     what a settle-before-sync exists to keep off the bucket.
//  2. `describe` is optional and its absence FAILS CLOSED: the entry is marked
//     `unavailable` at once, nothing is in flight, and the line says so. No
//     configured describer means no description and a visible marker — never
//     a guessed vendor (MEE-214 §0a). The Activity passes one only when a
//     gateway is configured (../lib/visionApi.ts, slice 2); a describer that
//     ran and errored is `failed`, and the two stay distinct in meeting.json.
import { useEffect, useRef, useState } from "react";
import { BaseDirectory, mkdir, readFile, rename, writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { eventFolderName } from "@arvid/core/lib/transcript";
import {
  SETTLE_CAP_MS, collapseDescription, imageExtension, photoFileName, photoLimitOf, readingText, serializeVisuals,
  type DescribeImage, type VisualEntry, type VisualKind, type VisualSource,
} from "@/modules/capture/lib/visualContext";

const DEBOUNCE_MS = 500;
const VISUAL_FILE = "visual.txt";

export interface UseVisualContextOpts {
  sessionName: string;
  startedAt: Date | null;
  /** true while the meeting is running — the notes writer's `live`. addImage
   *  is refused outside it (a photo after the meeting would be a late file
   *  against a presence-keyed sync), and the true->false edge flushes, which
   *  is the only flush when sync is unconfigured and beforeSync never runs. */
  live: boolean;
  rootDir: string;
  /** The vision call. Absent = fail closed (see the header). */
  describe?: DescribeImage;
  onTrace?: (type: string, data?: unknown) => void;
}

export interface VisualContext {
  entries: VisualEntry[];
  /** Take an image into the meeting. Returns false when refused: not live, no
   *  folder pinned, or a mime this slice does not take (no number consumed);
   *  otherwise the new entry's id, so a caller can watch that photo's status.
   *  `kind` is given for a screenshot only. */
  addImage: (bytes: Uint8Array, mime: string, source: VisualSource, kind?: VisualKind) => string | false;
  /** Wait for in-flight descriptions — capped at SETTLE_CAP_MS — then write
   *  the latest body and resolve, when the write chain settles, WITH the
   *  entries as written (the ref's truth: render state may not have caught
   *  up in the same async turn). Never rejects. What the Activity awaits in
   *  useMeetingSync's beforeSync, and what it amends meeting.json from. */
  settle: () => Promise<VisualEntry[]>;
  /** The bytes of one of this meeting's images, read from its folder; null for
   *  any other name, with no folder pinned, or when the read fails. */
  readImage: (file: string) => Promise<Uint8Array | null>;
}

export function useVisualContext(opts: UseVisualContextOpts): VisualContext {
  const { sessionName, startedAt, live, rootDir } = opts;
  const [entries, setEntries] = useState<VisualEntry[]>([]);

  // (1) The ref is the truth for writes; state is the mirror for rendering.
  const entriesRef = useRef<VisualEntry[]>([]);
  const counterRef = useRef(0);
  const folderRef = useRef<string | null>(null);
  const dirReadyRef = useRef(false);
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWrittenRef = useRef<string | null>(null);
  const inFlightRef = useRef<string | null>(null);
  /** Describes still running. Each job swallows its own outcome into the
   *  entry, so awaiting the set can never reject. */
  const jobsRef = useRef(new Set<Promise<void>>());

  const liveRef = useRef(live);
  liveRef.current = live;
  const describeRef = useRef(opts.describe);
  describeRef.current = opts.describe;
  const onTraceRef = useRef(opts.onTrace);
  onTraceRef.current = opts.onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break the save path */ }
  };
  // Latched per meeting: a persistent failure (mis-scoped capability, full
  // disk) would otherwise trace once per photo for the rest of the meeting.
  const photoErrorsRef = useRef(0);
  const writeErrorsRef = useRef(0);

  const commit = (next: VisualEntry[]) => {
    entriesRef.current = next;
    setEntries(next);
  };
  const patch = (id: string, change: Partial<VisualEntry>) =>
    commit(entriesRef.current.map((e) => (e.id === id ? { ...e, ...change } : e)));

  /** Queue a whole-file write of the current body. No-ops with nothing to
   *  write, an already-written or already-queued body, or no folder. */
  const enqueueWrite = (): Promise<void> => {
    const folder = folderRef.current;
    const text = serializeVisuals(entriesRef.current);
    if (!folder || text === "" ||
        text === lastWrittenRef.current || text === inFlightRef.current) {
      return writeChainRef.current;
    }
    inFlightRef.current = text;
    const target = `${folder}/${VISUAL_FILE}`;
    writeChainRef.current = writeChainRef.current.then(async () => {
      try {
        if (!dirReadyRef.current) {
          await mkdir(folder, { baseDir: BaseDirectory.Document, recursive: true });
          dirReadyRef.current = true;
        }
        await writeTextFile(`${target}.tmp`, text, { baseDir: BaseDirectory.Document });
        await rename(`${target}.tmp`, target, {
          oldPathBaseDir: BaseDirectory.Document,
          newPathBaseDir: BaseDirectory.Document,
        });
        lastWrittenRef.current = text;
      } catch (e) {
        inFlightRef.current = null;   // retryable — the next change retries
        console.warn("[useVisualContext] write failed:", e);
        writeErrorsRef.current += 1;
        if (writeErrorsRef.current === 1) {
          // Classification only — the exception text can carry a filesystem path.
          trace("save", { what: "visual", at: "error", stage: "write" });
        }
      }
    });
    return writeChainRef.current;
  };

  /** The photo's bytes, on the same chain as the record so a settled chain
   *  means both are on disk. tmp + rename, like the record: a crash mid-write
   *  leaves photo_NN.<ext>.tmp — a name no sync whitelist admits — never a
   *  truncated photo_NN.<ext> that the next launch's sweep would upload,
   *  create-only, for good. A failed write is traced and the record goes on:
   *  the description runs on the in-memory bytes regardless. */
  const writePhoto = (folder: string, file: string, bytes: Uint8Array): void => {
    writeChainRef.current = writeChainRef.current.then(async () => {
      try {
        if (!dirReadyRef.current) {
          await mkdir(folder, { baseDir: BaseDirectory.Document, recursive: true });
          dirReadyRef.current = true;
        }
        const target = `${folder}/${file}`;
        await writeFile(`${target}.tmp`, bytes, { baseDir: BaseDirectory.Document });
        await rename(`${target}.tmp`, target, {
          oldPathBaseDir: BaseDirectory.Document,
          newPathBaseDir: BaseDirectory.Document,
        });
      } catch (e) {
        console.warn("[useVisualContext] photo write failed:", e);
        photoErrorsRef.current += 1;
        if (photoErrorsRef.current === 1) {
          trace("save", { what: "photo", at: "error", stage: "write" });
        }
      }
    });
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
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const addImage = (bytes: Uint8Array, mime: string, source: VisualSource, kind?: VisualKind): string | false => {
    const folder = folderRef.current;
    if (!liveRef.current || !folder) return false;
    const ext = imageExtension(mime);
    if (!ext) return false;
    const file = photoFileName(++counterRef.current, ext);
    const takenAt = new Date();
    const id = crypto.randomUUID();
    const describe = describeRef.current;
    // (2) No describer: failed/unavailable from the first render, nothing in flight.
    commit([...entriesRef.current, describe
      ? { id, file, takenAt, source, ...(kind ? { kind } : {}), status: "pending" }
      : { id, file, takenAt, source, ...(kind ? { kind } : {}), status: "failed", failure: "unavailable" }]);
    trace("visual", { at: "added", file, source, bytes: bytes.byteLength });
    writePhoto(folder, file, bytes);
    if (!describe) return id;

    const job: Promise<void> = describe({ bytes, mime, takenAt, ...(kind ? { kind } : {}) }).then(
      (r) => {
        const text = kind === "screenshot" ? readingText(r?.text ?? "") : collapseDescription(r?.text ?? "");
        if (!text) {
          patch(id, { status: "failed", failure: "failed" });
          trace("visual", { at: "failed", file, reason: "empty" });
          return;
        }
        patch(id, { status: "described", text, ...(r.model ? { model: r.model } : {}) });
        trace("visual", { at: "described", file });
      },
      (rejection) => {
        // Never the error text — it can carry the gateway's response body.
        // A photo refused at a photo limit keeps the typed limit, read once.
        const photoLimit = photoLimitOf(rejection);
        patch(id, { status: "failed", failure: "failed", ...(photoLimit ? { photoLimit } : {}) });
        trace("visual", { at: "failed", file, reason: "error" });
      },
    ).finally(() => { jobsRef.current.delete(job); });
    jobsRef.current.add(job);
    return id;
  };

  const settle = async (): Promise<VisualEntry[]> => {
    const jobs = [...jobsRef.current];
    if (jobs.length > 0) {
      await new Promise<void>((resolve) => {
        const cap = setTimeout(resolve, SETTLE_CAP_MS);
        void Promise.all(jobs).then(() => { clearTimeout(cap); resolve(); });
      });
    }
    await flush();
    return entriesRef.current;
  };

  // Folder pin (Start): a new meeting gets a clean list, numbering from
  // photo_01, and a fresh write state. Deliberately does NOT reset the write
  // chain — a previous meeting's write may still be in flight and the first
  // write here must queue behind it.
  useEffect(() => {
    if (!startedAt) return;
    folderRef.current = `${rootDir}/${eventFolderName(sessionName, startedAt)}`;
    counterRef.current = 0;
    dirReadyRef.current = false;
    lastWrittenRef.current = null;
    inFlightRef.current = null;
    photoErrorsRef.current = 0;
    writeErrorsRef.current = 0;
    commit([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedAt, sessionName, rootDir]);

  // Debounced write on every content change.
  const body = serializeVisuals(entries);
  useEffect(() => {
    cancelTimer();
    timerRef.current = setTimeout(() => { void enqueueWrite(); }, DEBOUNCE_MS);
    return cancelTimer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body, startedAt]);

  // Unpin on the set->null transition (Clear): drop the pending debounce and
  // the list, and forget the folder so nothing can reach the finished meeting.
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
    commit([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedAt]);

  // Flush on the live true->false edge: a clean Stop and the auto-end paths
  // alike, and the only flush when sync is off (beforeSync never runs then).
  const prevLiveRef = useRef(live);
  useEffect(() => {
    if (prevLiveRef.current && !live) void flushRef.current();
    prevLiveRef.current = live;
  }, [live]);

  // Flush on unmount so a final change is never lost.
  useEffect(() => () => { void flushRef.current(); }, []);

  // Only a file name among this meeting's own entries is read, from the pinned
  // folder; any other name, no folder or a failed read answers null.
  const readImage = async (file: string): Promise<Uint8Array | null> => {
    const folder = folderRef.current;
    if (!folder || !entriesRef.current.some((e) => e.file === file)) return null;
    try {
      return await readFile(`${folder}/${file}`, { baseDir: BaseDirectory.Document });
    } catch {
      return null;
    }
  };

  return { entries, addImage, settle, readImage };
}
