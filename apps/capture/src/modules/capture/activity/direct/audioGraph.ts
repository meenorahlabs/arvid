// The open build's audio wiring: the relay hook's mic and meeting-sound graph,
// copied, so the relay hook stays untouched. Per side there are two worklet
// nodes on the same sources:
//
//   - a 24 kHz node, the one the session already knows (`audioNode` /
//     `themNode`): the meter and the MP3 recorder attach to it;
//   - a 16 kHz node for the wire. It is the same `pcm-processor` as the 24 kHz
//     one, started with `targetRate: 16000`, so its linear resampler produces
//     20 ms frames of 320 samples (640 bytes). The parcel batcher joins five of
//     them into one 100 ms parcel of 3200 bytes, and the sender hands each
//     parcel to `ai_live_audio`, one awaited call at a time.
//
// No new worklet file: the 16 kHz feed is the existing processor with another
// target rate.
import { invoke, Channel } from "@tauri-apps/api/core";
import systemPlayerUrl from "@arvid/core/audio/system-player-worklet.ts?worker&url";
import pcmWorkletUrl from "@arvid/core/audio/pcm-worklet.ts?worker&url";
import { micMuteClose, micMuteOpen, type MicMuteState } from "@arvid/core/lib/mic-mute";
import type { Leg } from "./localBus";

/** 100 ms of 16 kHz 16-bit mono sound. */
export const PARCEL_BYTES = 3200;
/** Parcels held per side while a call is in flight: ten seconds, as the Rust side holds. */
const SEND_QUEUE_CAP = 100;
/** The relay hook's value: tapped meeting sound is far quieter than the microphone, so it is boosted, then limited. */
const SYSTEM_AUDIO_GAIN = 24;

/** Joins frames of any size into exact parcels. Each parcel is a copy. */
export function createParcelBatcher(emit: (parcel: Uint8Array) => void) {
  const buf = new Uint8Array(PARCEL_BYTES);
  let filled = 0;
  return {
    push(chunk: ArrayBuffer): void {
      const src = new Uint8Array(chunk);
      let at = 0;
      while (at < src.length) {
        const n = Math.min(PARCEL_BYTES - filled, src.length - at);
        buf.set(src.subarray(at, at + n), filled);
        filled += n;
        at += n;
        if (filled === PARCEL_BYTES) {
          emit(buf.slice());
          filled = 0;
        }
      }
    },
  };
}

/** Sends parcels one at a time: the next call starts only after the last one
 *  answered, because two calls in flight can overtake each other. Holds ten
 *  seconds at most and drops the oldest. A failed call is counted and the
 *  sender goes on. */
export function createParcelSender(
  send: (leg: Leg, parcel: Uint8Array) => Promise<void>,
  onFailure?: (e: unknown) => void,
) {
  const queue: Array<{ leg: Leg; parcel: Uint8Array }> = [];
  let inFlight: Promise<void> | null = null;
  let closed = false;
  let failed = 0;

  const pump = () => {
    if (inFlight || closed) return;
    const next = queue.shift();
    if (!next) return;
    inFlight = (async () => {
      try { await send(next.leg, next.parcel); } catch (e) { failed += 1; try { onFailure?.(e); } catch { /* the caller's trace */ } }
    })().then(() => { inFlight = null; pump(); });
  };

  return {
    push(leg: Leg, parcel: Uint8Array): void {
      if (closed) return;
      queue.push({ leg, parcel });
      while (queue.length > SEND_QUEUE_CAP) queue.shift();
      pump();
    },
    /** Stops sending: what is queued is dropped, the call in flight finishes. */
    close(): void {
      closed = true;
      queue.length = 0;
    },
    /** Resolves when no call is in flight and nothing more will start. */
    async idle(): Promise<void> {
      while (inFlight) await inFlight;
    },
    failures: () => failed,
  };
}

export interface AudioGraph {
  /** The 24 kHz node for the "you" side (or the mix): meter and MP3. */
  node: AudioWorkletNode;
  /** The 24 kHz node for the "them" side, in a two-party meeting. */
  themNode: AudioWorkletNode | null;
  /** Releases the microphone and the meeting sound and closes the context. */
  stop(): void;
}

export interface AudioGraphOptions {
  deviceId: string;
  includeMic: boolean;
  dual: boolean;
  /** One 100 ms parcel of 16 kHz sound for a side. */
  onParcel: (leg: Leg, parcel: Uint8Array) => void;
  /** Classification only: never a name, a path or a text. */
  trace?: (type: string, data?: unknown) => void;
  /** The microphone source stopped (or resumed) supplying sound. */
  onMicMute?: (update: (s: MicMuteState) => MicMuteState) => void;
}

// A hidden or minimized window can have its AudioContext suspended by the OS;
// ask a stalled context to come back, and trace the change.
function watchContextState(ctx: AudioContext, trace: (t: string, d?: unknown) => void) {
  ctx.onstatechange = () => {
    const state = ctx.state as string;               // WebKit also reports "interrupted"
    trace("audio_ctx", { state });
    if (state === "suspended" || state === "interrupted") void ctx.resume().catch(() => {});
  };
}

// `muted` on a track means the SOURCE stopped supplying data (another app took
// the microphone, an input switched): the track keeps feeding the graph zeros.
function watchMicTracks(
  stream: MediaStream,
  trace: (t: string, d?: unknown) => void,
  update: (f: (s: MicMuteState) => MicMuteState) => void,
): () => void {
  const tracks = stream.getAudioTracks();
  for (const t of tracks) {
    t.onmute = () => { trace("mic_track", { at: "mute", readyState: t.readyState }); update((s) => micMuteOpen(s, Date.now())); };
    t.onunmute = () => { trace("mic_track", { at: "unmute", readyState: t.readyState }); update((s) => micMuteClose(s, Date.now())); };
    if (t.muted) {
      trace("mic_track", { at: "mute", readyState: t.readyState, initial: true });
      update((s) => micMuteOpen(s, Date.now()));
    }
  }
  return () => {
    for (const t of tracks) { t.onmute = null; t.onunmute = null; }
    update((s) => micMuteClose(s, Date.now()));
  };
}

/** Builds the graph for a meeting: the microphone, and the meeting's sound from
 *  the system tap. Two-party: the tap goes to the "them" nodes; otherwise it is
 *  summed with the microphone into the one mix (Web Audio sums fan-in). */
export async function buildAudioGraph(o: AudioGraphOptions): Promise<AudioGraph> {
  const trace = o.trace ?? (() => {});
  const ctx = new AudioContext();
  const released: Array<() => void> = [];
  let done = false;
  const release = () => {
    if (done) return;
    done = true;
    for (const fn of released.splice(0).reverse()) { try { fn(); } catch { /* already released */ } }
    void ctx.close().catch(() => {});
  };
  try {
    watchContextState(ctx, trace);
    await ctx.audioWorklet.addModule(pcmWorkletUrl);

    // The node pair of one side. Frames of the 24 kHz node go to the recorder
    // (attached later by the session) and to a sink here, so none pile up on
    // the node's own port; the meter message stream is drained the same way.
    const pair = (leg: Leg) => {
      const n24 = new AudioWorkletNode(ctx, "pcm-processor", { processorOptions: { targetRate: 24000 } });
      const n16 = new AudioWorkletNode(ctx, "pcm-processor", { processorOptions: { targetRate: 16000 } });
      const sink = new MessageChannel();
      sink.port1.onmessage = () => {};
      n24.port.postMessage({ type: "attach-pcm-port", pcmPort: sink.port2 }, [sink.port2]);
      const wire = new MessageChannel();
      const batcher = createParcelBatcher((p) => o.onParcel(leg, p));
      wire.port1.onmessage = (e: MessageEvent<ArrayBuffer>) => batcher.push(e.data);
      n16.port.postMessage({ type: "attach-pcm-port", pcmPort: wire.port2 }, [wire.port2]);
      n16.port.onmessage = () => {};
      released.push(() => { n24.disconnect(); n16.disconnect(); sink.port1.close(); wire.port1.close(); });
      /** Feeds a source into both nodes of the side. */
      const feed = (from: AudioNode) => { from.connect(n24); from.connect(n16); };
      return { n24, feed };
    };

    const you = pair("you");
    const them = o.dual ? pair("them") : null;

    let micStream: MediaStream | null = null;
    if (o.includeMic) {
      trace("startup_step", { step: "getusermedia", at: "enter" });
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: o.deviceId } } });
      trace("startup_step", { step: "getusermedia", at: "ok" });
      you.feed(ctx.createMediaStreamSource(micStream));
      const unwatch = watchMicTracks(micStream, trace, (f) => o.onMicMute?.(f));
      const stream = micStream;
      released.push(() => { unwatch(); stream.getTracks().forEach((t) => t.stop()); });
    }

    // The meeting's sound: sidecar tap -> Rust -> Channel -> system-player node.
    trace("startup_step", { step: "system_worklet", at: "enter" });
    await ctx.audioWorklet.addModule(systemPlayerUrl);
    trace("startup_step", { step: "system_worklet", at: "ok" });
    const sysNode = new AudioWorkletNode(ctx, "system-player");
    const sysGain = ctx.createGain();
    sysGain.gain.value = SYSTEM_AUDIO_GAIN;
    const sysLimiter = ctx.createDynamicsCompressor();
    sysLimiter.threshold.value = -6;
    sysLimiter.knee.value = 0;
    sysLimiter.ratio.value = 20;
    sysLimiter.attack.value = 0.003;
    sysLimiter.release.value = 0.1;
    sysNode.connect(sysGain).connect(sysLimiter);
    (them ?? you).feed(sysLimiter);

    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (bytes) => {
      const ab = bytes instanceof ArrayBuffer ? bytes : (bytes as unknown as Uint8Array).buffer;
      sysNode.port.postMessage(ab, [ab as ArrayBuffer]);
    };
    trace("startup_step", { step: "tap_invoke", at: "enter" });
    await invoke("meeting_system_connect", { channel });
    trace("startup_step", { step: "tap_invoke", at: "ok" });
    released.push(() => {
      void invoke("meeting_system_disconnect").catch(() => {});
      sysNode.disconnect();
      sysGain.disconnect();
      sysLimiter.disconnect();
    });

    return { node: you.n24, themNode: them?.n24 ?? null, stop: release };
  } catch (e) {
    release();
    throw e;
  }
}
