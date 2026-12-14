// src/audio/mp3-recorder.ts
// Pure MP3 accumulation over a lamejs-shaped encoder. No worker/DOM globals —
// the recorder worker wraps it with a real encoder; tests drive it with a fake.

export interface PcmEncoder {
  encodeBuffer(left: Int16Array): Uint8Array;
  flush(): Uint8Array;
}

export class Mp3Recorder {
  private readonly encoder: PcmEncoder;
  private pending: Uint8Array[] = [];

  constructor(encoder: PcmEncoder) {
    this.encoder = encoder;
  }

  /** Encode one PCM16 frame; output is buffered until drain()/flush(). */
  encode(samples: Int16Array): void {
    const out = this.encoder.encodeBuffer(samples);
    if (out.length > 0) this.pending.push(out);
  }

  /** Return everything buffered so far and clear the buffer. */
  drain(): Uint8Array {
    return this.take();
  }

  /** Flush the encoder tail and return all remaining bytes (buffered + tail). */
  flush(): Uint8Array {
    const tail = this.encoder.flush();
    if (tail.length > 0) this.pending.push(tail);
    return this.take();
  }

  private take(): Uint8Array {
    const total = this.pending.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const chunk of this.pending) {
      out.set(chunk, off);
      off += chunk.length;
    }
    this.pending = [];
    return out;
  }
}
