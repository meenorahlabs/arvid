// src/audio/recorder-worker.ts
// Web Worker owning the MP3 encoder for ONE AudioWorkletNode session. Receives
// PCM16 frames over a transferred MessagePort (fanned out from the worklet),
// buffers encoded MP3 via Mp3Recorder, and posts an accumulated chunk to the
// hook every FLUSH_MS and once on stop. The hook keys one worker per node, so
// this worker's lifetime equals one capture segment.
//
// Protocol (main -> worker): {type:"init", pcmPort} | {type:"stop"}
// Protocol (worker -> main): {type:"chunk", bytes:Uint8Array} | {type:"stopped"}

import { Mp3Recorder } from "./mp3-recorder";
import { createLameEncoder } from "./lame-encoder";

// The project tsconfig uses lib:["DOM"] so bare `self` resolves to
// Window & typeof globalThis, whose postMessage overloads don't accept a
// transfer array. Cast to the minimal worker-scope shape we actually use.
interface WorkerCtx {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage(msg: unknown, transfer: Transferable[]): void;
  postMessage(msg: unknown): void;
  close(): void;
}
const ctx = self as unknown as WorkerCtx;

const FLUSH_MS = 5000;

let recorder: Mp3Recorder | null = null;
let pcmPort: MessagePort | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

ctx.onmessage = (e: MessageEvent) => {
  const msg = e.data;
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "init") {
    recorder = new Mp3Recorder(createLameEncoder());
    pcmPort = msg.pcmPort as MessagePort;
    pcmPort.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
      if (recorder) recorder.encode(new Int16Array(ev.data));
    };
    timer = setInterval(emitChunk, FLUSH_MS);
  } else if (msg.type === "stop") {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    try {
      if (recorder) {
        const bytes = recorder.flush();
        if (bytes.length > 0) ctx.postMessage({ type: "chunk", bytes }, [bytes.buffer]);
        recorder = null;
      }
    } finally {
      ctx.postMessage({ type: "stopped" });
      ctx.close();
    }
  }
};

function emitChunk(): void {
  if (!recorder) return;
  const bytes = recorder.drain();
  if (bytes.length > 0) ctx.postMessage({ type: "chunk", bytes }, [bytes.buffer]);
}
