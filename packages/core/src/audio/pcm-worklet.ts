// AudioWorkletProcessor for the relay-mode broadcaster.
//
// Captures Float32 input at the AudioContext's native rate (typically 48 kHz
// on macOS), resamples to 24 kHz, converts to 16-bit little-endian PCM, and
// batches into 20 ms frames (480 samples = 960 bytes) before posting to a
// MessagePort that the relay Web Worker holds.
//
// Pattern mirrors the meeting server's app/pcm-worklet.js — same linear
// interpolation, same direct-to-Worker pcmPort transfer, same carry-over
// fractional position between process() calls.

import { dispatchFrame } from "./pcm-frame-dispatch";

// AudioWorklet globals aren't in lib.dom.d.ts; declare what we use here.
// IMPORTANT: the name must match the actual runtime global ("AudioWorkletProcessor").
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  processor: typeof AudioWorkletProcessor,
): void;

interface PCMProcessorOptions {
  targetRate?: number;
}

interface AttachPortMessage {
  type: "attach-pcm-port";
  pcmPort: MessagePort;
}

interface AttachRecorderPortMessage {
  type: "attach-recorder-port";
  recorderPort: MessagePort;
}

// Frame size derived from target rate × frame duration — change either knob
// and the math stays right (20 ms @ 24 kHz = 480 samples = 960 bytes).
const FRAME_MS = 20;

// Meter posting rate ≈ 30 Hz. AudioWorklet `process()` is called every render
// quantum (128 samples). At 48 kHz that's ~375 Hz; posting every 12-13 calls
// keeps main-thread message load low while staying smooth visually.
const METER_TARGET_HZ = 30;
const RENDER_QUANTUM = 128;
// Smoothing factor for the meter release curve (closer to 1 = slower release).
const METER_RELEASE = 0.85;

class PCMProcessor extends AudioWorkletProcessor {
  private targetRate: number;
  private ratio: number; // input samples per output sample
  private carry = 0; // fractional position carried between process() calls
  private readonly FRAME_SAMPLES: number;
  private outputFrame: Int16Array | null = null;
  private outputIdx = 0;
  private pcmPort: MessagePort | null = null;
  private recorderPort: MessagePort | null = null;

  // Meter state — peak amplitude of the *input* signal, post-smoothed.
  private peak = 0;
  private chunksSincePost = 0;
  private readonly POST_EVERY: number;

  constructor(options: AudioWorkletNodeOptions & { processorOptions?: PCMProcessorOptions }) {
    super();
    this.targetRate = options?.processorOptions?.targetRate ?? 24000;
    this.ratio = sampleRate / this.targetRate;
    this.FRAME_SAMPLES = (FRAME_MS * this.targetRate) / 1000;
    this.POST_EVERY = Math.max(
      1,
      Math.round(sampleRate / RENDER_QUANTUM / METER_TARGET_HZ),
    );

    this.port.onmessage = (
      e: MessageEvent<AttachPortMessage | AttachRecorderPortMessage>,
    ) => {
      const msg = e.data;
      if (msg?.type === "attach-pcm-port" && msg.pcmPort) {
        this.pcmPort = msg.pcmPort;
      } else if (msg?.type === "attach-recorder-port" && msg.recorderPort) {
        this.recorderPort = msg.recorderPort;
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];

    // ── Meter: compute peak across this input chunk, smoothed toward zero. ──
    let chunkPeak = 0;
    for (let i = 0; i < ch.length; i++) {
      const a = ch[i] < 0 ? -ch[i] : ch[i];
      if (a > chunkPeak) chunkPeak = a;
    }
    this.peak =
      chunkPeak > this.peak ? chunkPeak : this.peak * METER_RELEASE;
    this.chunksSincePost++;
    if (this.chunksSincePost >= this.POST_EVERY) {
      this.chunksSincePost = 0;
      // The meter event goes via the default port (to the AudioWorkletNode
      // on main), NOT the pcmPort (which is for the Worker).
      this.port.postMessage({ type: "meter", peak: this.peak });
    }

    // Resampling loop. Step through input by `ratio`, linear-interpolate.
    let inputIdx = this.carry;
    while (inputIdx < ch.length) {
      const lo = Math.floor(inputIdx);
      const hi = Math.min(lo + 1, ch.length - 1);
      const frac = inputIdx - lo;
      const sample = ch[lo] * (1 - frac) + ch[hi] * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      const s16 = Math.round(clamped * 32767);

      if (!this.outputFrame) {
        this.outputFrame = new Int16Array(this.FRAME_SAMPLES);
        this.outputIdx = 0;
      }
      this.outputFrame[this.outputIdx++] = s16;

      if (this.outputIdx >= this.FRAME_SAMPLES) {
        const buf = this.outputFrame.buffer;
        this.outputFrame = null;
        this.outputIdx = 0;
        // Recorder (if attached) gets a copy; relay gets the original by
        // transfer; the default port is the pre-attach relay fallback.
        dispatchFrame(buf, {
          relay: this.pcmPort,
          recorder: this.recorderPort,
          fallback: this.port,
        });
      }

      inputIdx += this.ratio;
    }
    // Carry the fractional remainder into the next process() call.
    this.carry = inputIdx - ch.length;
    if (this.carry < 0) this.carry = 0;

    return true;
  }
}

registerProcessor("pcm-processor", PCMProcessor);
