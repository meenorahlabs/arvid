// src/hooks/useAudioRecord.ts
// Records the live mic source of a broadcast to a per-event MP3 on the
// operator's disk, beside transcript.txt / summary_<lang>.txt. Two lifecycles:
//
//   - Path-scoped (broadcast): pins events/<folder>/audio_source.mp3 when a
//     broadcast starts, mirroring useTranscriptSave's folder pinning.
//   - Capture-scoped (node): spawns a recorder worker per AudioWorkletNode and
//     re-attaches across the userRetry node rebuild, appending each segment to
//     the SAME file (concatenated MP3 segments play correctly). Automatic
//     reconnects keep the node, so recording is gapless through a blip.
//
// All appends are serialized through a write chain (ordering) and best-effort
// (a failed write never disturbs the live pipeline).

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { BaseDirectory, mkdir, writeFile } from "@tauri-apps/plugin-fs";
import { eventFolderName } from "@arvid/core/lib/transcript";

type WorkerMsg = { type: "chunk"; bytes: Uint8Array } | { type: "stopped" };

export function useAudioRecord(
  audioNode: AudioWorkletNode | null,
  sessionName: string,
  startedAt: Date | null,
  enabled: boolean,
  rootDir: string = "arvid-broadcaster/events",
  fileName: string = "audio_source.mp3",
  onTrace?: (type: string, data?: unknown) => void,
  // Set to a function that resolves once the recorder has been stopped and its last bytes are on disk (at once when it
  // never ran). Whoever deletes or reads the file afterwards waits on it.
  closedRef?: MutableRefObject<() => Promise<void>>,
): string | null {
  const [savedPath, setSavedPath] = useState<string | null>(null);

  const folderRef = useRef<string | null>(null);
  const pathRef = useRef<string | null>(null);
  const dirReadyRef = useRef(false);
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());

  const onTraceRef = useRef(onTrace);
  onTraceRef.current = onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break recording */ }
  };
  // Bytes actually written and when capture began, so `stop` can be compared
  // against meeting.json's duration. A folder once held 49 minutes of audio
  // under metadata claiming 8 seconds and nothing in the log showed it (MEE-124).
  const bytesRef = useRef(0);
  const captureStartedAtRef = useRef<number | null>(null);
  // Write failures are latched: a mis-scoped capability or a full disk fails
  // EVERY chunk, and at one flush per 5s that would bury the trace in ~720
  // lines an hour. Trace the first, count the rest, report the total on stop.
  const writeErrorsRef = useRef(0);
  const closedPromiseRef = useRef<Promise<void>>(Promise.resolve());
  if (closedRef) closedRef.current = () => closedPromiseRef.current;

  // ── Path lifecycle: pin folder/path when a broadcast starts. ──
  useEffect(() => {
    if (!enabled || !startedAt) return;
    const folder = `${rootDir}/${eventFolderName(sessionName, startedAt)}`;
    folderRef.current = folder;
    pathRef.current = `${folder}/${fileName}`;
    dirReadyRef.current = false;
    writeChainRef.current = Promise.resolve();
    closedPromiseRef.current = Promise.resolve();   // a worker of an earlier meeting that never said `stopped` is not this one's
    setSavedPath(null);
  }, [enabled, sessionName, startedAt, fileName]);

  // ── Capture lifecycle: one recorder worker per AudioWorkletNode. ──
  useEffect(() => {
    if (!enabled || !audioNode) return;

    bytesRef.current = 0;
    captureStartedAtRef.current = Date.now();
    writeErrorsRef.current = 0;
    trace("recording", { at: "start", target: fileName });

    const appendChunk = (bytes: Uint8Array) => {
      const path = pathRef.current;
      const folder = folderRef.current;
      if (!path || !folder) return;
      writeChainRef.current = writeChainRef.current.then(async () => {
        try {
          if (!dirReadyRef.current) {
            await mkdir(folder, { baseDir: BaseDirectory.Document, recursive: true });
            dirReadyRef.current = true;
          }
          await writeFile(path, bytes, { baseDir: BaseDirectory.Document, append: true });
          bytesRef.current += bytes.byteLength;
          setSavedPath(path);
        } catch (e) {
          console.warn("[useAudioRecord] write failed:", e);
          writeErrorsRef.current += 1;
          // First failure only — see writeErrorsRef's declaration.
          if (writeErrorsRef.current === 1) {
            // Classification only — the exception text can carry a path.
            trace("recording", { at: "error", target: fileName, stage: "write" });
          }
        }
      });
    };

    let closed!: () => void;
    closedPromiseRef.current = new Promise<void>((resolve) => { closed = resolve; });
    const worker = new Worker(
      new URL("../audio/recorder-worker.ts", import.meta.url),
      { type: "module" },
    );
    const channel = new MessageChannel();

    worker.onmessage = (e: MessageEvent<WorkerMsg>) => {
      const msg = e.data;
      if (msg?.type === "chunk") appendChunk(msg.bytes);
      else if (msg?.type === "stopped") {
        worker.terminate();
        void writeChainRef.current.then(closed);
      }
    };

    worker.postMessage({ type: "init", pcmPort: channel.port2 }, [channel.port2]);
    audioNode.port.postMessage(
      { type: "attach-recorder-port", recorderPort: channel.port1 },
      [channel.port1],
    );

    // On node change / disable: tell the worker to flush. It posts a final
    // `chunk` (appended) then `stopped` (which terminates it). We do NOT
    // terminate here — the tail must still arrive.
    return () => {
      const startedMs = captureStartedAtRef.current;
      trace("recording", {
        at: "stop",
        target: fileName,
        bytes: bytesRef.current,
        seconds: startedMs === null ? 0 : Math.round((Date.now() - startedMs) / 1000),
        writeErrors: writeErrorsRef.current,
      });
      captureStartedAtRef.current = null;
      worker.postMessage({ type: "stop" });
    };
  }, [enabled, audioNode]);

  return savedPath;
}
