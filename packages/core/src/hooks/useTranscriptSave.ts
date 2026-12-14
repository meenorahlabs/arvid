// src/hooks/useTranscriptSave.ts
// Watches the committed caption history and appends each new FINAL source line
// to a per-event folder under ~/Documents/arvid-broadcaster/events/.
// The file is created lazily on the first line — a silent session writes
// nothing. Returns the relative path once the file exists, else null.
//
// Three correctness requirements shape this hook:
//  - It scans `captions.history`, NOT `captions.source` (MEE-135). `source` is
//    a single slot overwritten every frame: when the SSE handler processes two
//    frames in one flush, React batches both setCaptions calls into ONE commit,
//    the effect only ever sees the last value, and the earlier final is never
//    written — silent, permanent loss from a file that syncs to the bucket and
//    feeds extraction. `history` is append-only, so nothing can be skipped.
//    Only `kind: "source"` entries are transcript lines; translation entries
//    live in the same history and are skipped here.
//  - Appends MUST be serialized. The captions EventSource can deliver final
//    transcripts faster than a writeTextFile(append) round-trip; two
//    concurrent append writes are not ordered. All writes are chained
//    through writeChainRef so they run strictly one after another.
//  - A failed write MUST stay retryable. Each entry is marked persisted
//    synchronously (so a re-run of the effect can't double-enqueue it) but the
//    mark is rolled back if the write fails, so the next history change retries
//    it. A retried line therefore lands late and can sit out of chronological
//    order in the file — present-beats-absent.
//
// "Already persisted" is tracked by ENTRY OBJECT IDENTITY in a WeakSet, not by
// id or text. useCaptions builds a fresh entry object for every committed line
// and those objects are stable across renders, so identity is exactly "this
// committed line". The set is created once per hook instance and never reset:
// a new event/clear produces new objects anyway, and not resetting also removes
// the old quirk where re-enabling a session could re-append a stale final into
// the new folder.
//
// Entries that fall off useCaptions' MAX_HISTORY cap before being persisted
// cannot happen in practice — the saver marks entries in the same commit's
// effect pass — so there is no code for that case.

import { useEffect, useRef, useState } from "react";
import { BaseDirectory, mkdir, writeTextFile } from "@tauri-apps/plugin-fs";
import type { Captions, CaptionEntry } from "@arvid/core/hooks/useCaptions";
import {
  eventFolderName,
  formatTranscriptLine,
} from "@arvid/core/lib/transcript";

export function useTranscriptSave(
  captions: Captions,
  sessionName: string,
  startedAt: Date | null,
  enabled: boolean,
  rootDir: string = "arvid-broadcaster/events",
  header?: string,
  onTrace?: (type: string, data?: unknown) => void,
): string | null {
  const [savedPath, setSavedPath] = useState<string | null>(null);

  // Per-session mutable state — refs so updating them never re-renders.
  const folderRef = useRef<string | null>(null);
  // Per-hook-instance, never reset — see the header comment.
  const persistedRef = useRef<WeakSet<CaptionEntry>>(new WeakSet());
  const dirReadyRef = useRef(false);
  // Serializes all disk writes for the session — each append .then()s the last.
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());
  // Header snapshot: the latest header value, written once at first-line time.
  const headerRef = useRef<string | undefined>(header);
  headerRef.current = header;
  const headerWrittenRef = useRef(false);

  const onTraceRef = useRef(onTrace);
  onTraceRef.current = onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break the save path */ }
  };
  // This effect appends once per STT final — a genuinely per-item path. A
  // persistent failure (mis-scoped capability, full disk) would otherwise fail
  // EVERY final for the rest of the meeting, one trace line each. Latch: trace
  // the first, count the rest, stay silent after.
  const writeErrorsRef = useRef(0);

  // Start of a broadcast: pin the folder and reset session state.
  useEffect(() => {
    if (!enabled || !startedAt) return;
    folderRef.current = `${rootDir}/${eventFolderName(sessionName, startedAt)}`;
    dirReadyRef.current = false;
    writeChainRef.current = Promise.resolve();
    headerWrittenRef.current = false;   // <-- reset so next session re-writes its header
    writeErrorsRef.current = 0;
    setSavedPath(null);
  }, [enabled, sessionName, startedAt]);

  // Append every committed source line not yet persisted, in history order.
  useEffect(() => {
    if (!enabled) return;
    const folder = folderRef.current;
    if (!folder) return;
    const path = `${folder}/transcript.txt`;

    for (const entry of captions.history) {
      if (entry.kind !== "source") continue;
      if (persistedRef.current.has(entry)) continue;
      if (!entry.text.trim()) continue;   // belt-and-braces; useCaptions filters these

      // Write-time timestamp, not entry.ts — unchanged from the single-slot
      // version, so output stays byte-identical for sessions that never hit
      // the batching bug.
      const line = formatTranscriptLine(entry.text, new Date(), entry.speaker);

      // Mark synchronously so a re-run of this effect can't double-enqueue it.
      persistedRef.current.add(entry);

      // Chain this write after any in-flight write so lines land in order.
      writeChainRef.current = writeChainRef.current.then(async () => {
        try {
          if (!dirReadyRef.current) {
            await mkdir(folder, {
              baseDir: BaseDirectory.Document,
              recursive: true,
            });
            dirReadyRef.current = true;
          }
          if (!headerWrittenRef.current) {
            const h = headerRef.current;
            if (h && h.length > 0) {
              await writeTextFile(path, h, { baseDir: BaseDirectory.Document, append: true });
            }
            headerWrittenRef.current = true;   // mark after a successful write (or empty)
          }
          await writeTextFile(path, line, {
            baseDir: BaseDirectory.Document,
            append: true,
          });
          setSavedPath(path);
        } catch (e) {
          // Roll back the mark so a later effect run can retry this entry.
          persistedRef.current.delete(entry);
          console.warn("[useTranscriptSave] write failed:", e);
          writeErrorsRef.current += 1;
          if (writeErrorsRef.current === 1) {
            // Classification only — the exception text can carry a filesystem path.
            trace("save", { what: "transcript", at: "error", stage: "write" });
          }
        }
      });
    }
  }, [captions.history, enabled]);

  return savedPath;
}
