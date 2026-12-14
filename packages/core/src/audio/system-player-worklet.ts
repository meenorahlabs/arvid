// AudioWorklet that PLAYS streamed system audio into the graph so it can be summed
// with the live mic. Receives 24 kHz mono Int16 PCM (from the sidecar via Rust)
// on its port, resamples to the context rate (linear interpolation), and outputs
// mono. Underrun → silence. Mirrors pcm-worklet.ts's resampling style.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  p: typeof AudioWorkletProcessor,
): void;

const SRC_RATE = 24000;
const CAP = 48000; // ~2s @ source rate; bounds latency

class SystemPlayer extends AudioWorkletProcessor {
  private ring = new Float32Array(CAP);
  private readIdx = 0;
  private writeIdx = 0;
  private available = 0;
  private frac = 0; // fractional position between readIdx and readIdx+1
  private readonly step = SRC_RATE / sampleRate; // source samples per output sample

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      const i16 = new Int16Array(e.data);
      for (let i = 0; i < i16.length; i++) {
        this.ring[this.writeIdx] = i16[i] / 32768;
        this.writeIdx = (this.writeIdx + 1) % CAP;
        if (this.available < CAP) {
          this.available++;
        } else {
          // overflow: drop oldest
          this.readIdx = (this.readIdx + 1) % CAP;
        }
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]?.[0];
    if (!out) return true;
    for (let i = 0; i < out.length; i++) {
      if (this.available < 2) {
        out[i] = 0;
        continue;
      }
      const a = this.ring[this.readIdx];
      const b = this.ring[(this.readIdx + 1) % CAP];
      out[i] = a * (1 - this.frac) + b * this.frac;
      this.frac += this.step;
      while (this.frac >= 1 && this.available > 1) {
        this.frac -= 1;
        this.readIdx = (this.readIdx + 1) % CAP;
        this.available--;
      }
    }
    return true;
  }
}

registerProcessor("system-player", SystemPlayer);
