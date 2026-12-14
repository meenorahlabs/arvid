// src/audio/pcm-frame-dispatch.ts
// Per-frame port dispatch for the PCM worklet, extracted as a pure function so
// the transfer-vs-copy logic is unit-testable without AudioWorklet globals.
//
// The live relay path must stay zero-copy (it feeds STT under a latency
// budget), so the original frame buffer is *transferred* to the relay port. A
// buffer can only be transferred once, so the recorder — when attached — gets
// an independent *copy*, posted first (before the original is detached).

export interface FramePorts {
  /** Direct port to the relay Web Worker, once attached (else fallback). */
  relay: MessagePort | null;
  /** Port to the recorder worker while recording, else null. */
  recorder: MessagePort | null;
  /** The worklet's own default port — relay fallback before pcmPort attaches. */
  fallback: MessagePort;
}

export function dispatchFrame(frame: ArrayBuffer, ports: FramePorts): void {
  if (ports.recorder) {
    const copy = frame.slice(0); // copy BEFORE the original is transferred
    ports.recorder.postMessage(copy, [copy]);
  }
  const target = ports.relay ?? ports.fallback;
  target.postMessage(frame, [frame]);
}
