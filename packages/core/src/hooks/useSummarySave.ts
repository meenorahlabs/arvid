// src/hooks/useSummarySave.ts
// Writes each new summary frame to disk at
// ~/Documents/arvid-broadcaster/events/<folder>/summary_<lang>.txt.
// Single-shot write per language (the server emits each summary exactly once
// per event). Best-effort: a write failure is logged and dropped. Tracks
// already-written languages locally so React re-renders don't re-write.

import { useEffect, useRef } from "react";
import { BaseDirectory, mkdir, writeTextFile } from "@tauri-apps/plugin-fs";
import type { Summary } from "@arvid/core/hooks/useCaptions";
import { eventFolderName, summaryFileName } from "@arvid/core/lib/transcript";

export function useSummarySave(
  summaries: Summary[],
  sessionName: string,
  startedAt: Date | null,
  enabled: boolean,
  rootDir: string = "arvid-broadcaster/events",
  onTrace?: (type: string, data?: unknown) => void,
): void {
  // Per-broadcast: which langs we've already written to disk.
  const writtenRef = useRef<Set<string>>(new Set());
  const folderRef = useRef<string | null>(null);
  const dirReadyRef = useRef(false);

  const onTraceRef = useRef(onTrace);
  onTraceRef.current = onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break the save path */ }
  };

  // New broadcast: reset.
  useEffect(() => {
    if (!enabled || !startedAt) return;
    folderRef.current = `${rootDir}/${eventFolderName(sessionName, startedAt)}`;
    writtenRef.current = new Set();
    dirReadyRef.current = false;
  }, [enabled, sessionName, startedAt]);

  // Write any new summaries.
  useEffect(() => {
    if (!enabled) return;
    const folder = folderRef.current;
    if (!folder) return;

    for (const s of summaries) {
      if (writtenRef.current.has(s.lang)) continue;
      // Mark synchronously so re-renders don't double-enqueue. On failure
      // we leave the mark in place — server emits each summary once, retrying
      // would clobber a half-written successful file in a later session and
      // the value lost is recoverable by manually copying from the Recap UI.
      writtenRef.current.add(s.lang);

      const path = `${folder}/${summaryFileName(s.lang)}`;
      const text = s.text;
      void (async () => {
        try {
          if (!dirReadyRef.current) {
            await mkdir(folder, {
              baseDir: BaseDirectory.Document,
              recursive: true,
            });
            dirReadyRef.current = true;
          }
          await writeTextFile(path, text, {
            baseDir: BaseDirectory.Document,
          });
        } catch (e) {
          console.warn("[useSummarySave] write failed:", s.lang, e);
          // No latch needed: writtenRef.current already marks this lang before
          // the write is attempted (see above), regardless of outcome, so this
          // catch can fire at most once per language — bounded by the target
          // language count, not by event volume. Classification only — the
          // exception can carry a filesystem path.
          trace("save", { what: "summary", at: "error", stage: "write" });
        }
      })();
    }
  }, [summaries, enabled]);
}
