// src/hooks/useTranslationSave.ts
// Watches the committed caption history and appends each new TRANSLATION chunk
// to a per-language file in the event folder:
// ~/Documents/<root>/<event>/translated_<lang>.txt. Files are created lazily by
// the first chunk — a session with no translations writes nothing, and a
// mono-language meeting produces no translation file at all. No header.
//
// 🔴 transcript.txt stays STRICTLY as-spoken. Translations are a SEPARATE file
// per language and are never interleaved into it. That separation is the whole
// point of this hook: the two savers read the same `captions.history` and each
// takes only its own `kind`.
//
// The mechanics are useTranscriptSave's, for the same reasons — see the header
// comment there for the full rationale:
//  - Scans `captions.history` (append-only), NOT `captions.translations` (a
//    per-lang slot overwritten every frame, so two chunks in one React commit
//    would lose the first — MEE-135).
//  - Marks persisted entries by ENTRY OBJECT IDENTITY in a per-instance WeakSet
//    that is never reset, synchronously before the write is enqueued, rolled
//    back in the catch so a failed chunk stays retryable.
//  - Serializes every append through one writeChainRef: concurrent
//    writeTextFile(append) calls are not ordered. ONE chain covers ALL
//    languages — translation volume is a fraction of the transcript's and a
//    per-language chain would only buy overlap we don't need.
//
// Returns void: nothing in the UI shows a translation path (same as
// useSummarySave).

import { useEffect, useRef } from "react";
import { BaseDirectory, mkdir, writeTextFile } from "@tauri-apps/plugin-fs";
import type { Captions, CaptionEntry } from "@arvid/core/hooks/useCaptions";
import {
  eventFolderName,
  formatTranslationLine,
  translationFileName,
} from "@arvid/core/lib/transcript";

export function useTranslationSave(
  captions: Captions,
  sessionName: string,
  startedAt: Date | null,
  enabled: boolean,
  rootDir: string = "arvid-broadcaster/events",
  onTrace?: (type: string, data?: unknown) => void,
): void {
  // Per-session mutable state — refs so updating them never re-renders.
  const folderRef = useRef<string | null>(null);
  // Per-hook-instance, never reset — see useTranscriptSave's header.
  const persistedRef = useRef<WeakSet<CaptionEntry>>(new WeakSet());
  const dirReadyRef = useRef(false);
  // Serializes all disk writes for the session, across every language.
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());

  const onTraceRef = useRef(onTrace);
  onTraceRef.current = onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break the save path */ }
  };
  // Per-item path: a persistent failure would otherwise trace once per chunk
  // for the rest of the meeting. Latch: trace the first, count the rest.
  const writeErrorsRef = useRef(0);

  // Start of a session: pin the folder and reset session state.
  useEffect(() => {
    if (!enabled || !startedAt) return;
    folderRef.current = `${rootDir}/${eventFolderName(sessionName, startedAt)}`;
    dirReadyRef.current = false;
    writeChainRef.current = Promise.resolve();
    writeErrorsRef.current = 0;
  }, [enabled, sessionName, startedAt]);

  // Append every committed translation chunk not yet persisted, in history order.
  useEffect(() => {
    if (!enabled) return;
    const folder = folderRef.current;
    if (!folder) return;

    for (const entry of captions.history) {
      if (entry.kind !== "translation") continue;
      if (typeof entry.lang !== "string" || !entry.lang) continue;
      if (persistedRef.current.has(entry)) continue;
      if (!entry.text.trim()) continue;   // belt-and-braces; useCaptions filters these

      // Write-time timestamp, matching the transcript saver's line format.
      const path = `${folder}/${translationFileName(entry.lang)}`;
      const line = formatTranslationLine(entry.text, new Date(), entry.sourceIds);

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
          await writeTextFile(path, line, {
            baseDir: BaseDirectory.Document,
            append: true,
          });
        } catch (e) {
          // Roll back the mark so a later effect run can retry this entry.
          persistedRef.current.delete(entry);
          console.warn("[useTranslationSave] write failed:", e);
          writeErrorsRef.current += 1;
          if (writeErrorsRef.current === 1) {
            // Classification only — the exception text can carry a filesystem path.
            trace("save", { what: "translation", at: "error", stage: "write" });
          }
        }
      });
    }
  }, [captions.history, enabled]);
}
