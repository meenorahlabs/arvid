// src/audio/lame-encoder.ts
// The ONLY module that touches @breezystack/lamejs directly. It isolates two
// quirks found at integration time:
//   1. The package is ESM-only — a CommonJS require() returns {}.
//   2. encodeBuffer()/flush() return Int8Array at runtime, though the bundled
//      .d.ts declares Uint8Array. Tauri's writeFile needs an actual Uint8Array.
// We reinterpret the encoder's bytes as Uint8Array (zero-copy view over the
// same ArrayBuffer — byte values are preserved; 0xFF stays 0xFF).
//
// The type.d.ts uses named exports, matching the ESM dist's actual export
// shape. `import { Mp3Encoder }` is the clean form — no default-import dance.

import { Mp3Encoder } from "@breezystack/lamejs";
import type { PcmEncoder } from "./mp3-recorder";

const SAMPLE_RATE = 24000;
const CHANNELS = 1;
const KBPS = 48;

function asUint8(a: {
  buffer: ArrayBufferLike;
  byteOffset: number;
  byteLength: number;
}): Uint8Array {
  return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
}

export function createLameEncoder(): PcmEncoder {
  const enc = new Mp3Encoder(CHANNELS, SAMPLE_RATE, KBPS);
  return {
    encodeBuffer: (samples: Int16Array) => asUint8(enc.encodeBuffer(samples)),
    flush: () => asUint8(enc.flush()),
  };
}
