// Orchestrates the relay-mode broadcast pipeline:
//   mic or audio file → AudioContext → AudioWorklet (resample) → MessageChannel
//                                                              ▼
//                                              Web Worker (WebSocket → server)
//
// Surfaces connection state, errors, and warnings via React state.

import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import systemPlayerUrl from "@arvid/core/audio/system-player-worklet.ts?worker&url";
import {
  classifyStartError,
  createRelayEvent,
  deleteRelayEvent,
  extendRelayEvent,
  startErrorMessage,
  type ConnectionState,
  type EventConfig,
  type PendingConn,
} from "@arvid/core/lib/relay-events";
import { wsUrlFromBase } from "@arvid/core/lib/url";
import {
  MIC_MUTE_IDLE,
  micMuteClose,
  micMuteOpen,
  type MicMuteState,
} from "@arvid/core/lib/mic-mute";
import { SecondaryRelayStream } from "@arvid/core/audio/secondary-relay-stream";
// Re-export the connection-state type (the hook's return type) for consumers
// that import it from here; its canonical home is @arvid/core/lib/relay-events.
export type { ConnectionState } from "@arvid/core/lib/relay-events";
import type { FromWorker } from "@arvid/core/audio/relay-protocol";
import {
  INITIAL_STATE,
  START_TIMEOUT_MS,
  reduce,
  type Effect,
  type MachineEvent,
  type MachineState,
} from "@arvid/core/lib/reconnect-machine";
// AudioWorklet processor URL, imported via Vite's `?worker&url` so Vite
// transpiles + bundles the .ts to a real .js and hands back its URL. A bare
// `new URL("../audio/pcm-worklet.ts", import.meta.url)` instead emits the file
// verbatim as an untranspiled .ts asset — which the production (Tauri) build
// cannot load: addModule rejects the non-JavaScript MIME type.
import pcmWorkletUrl from "@arvid/core/audio/pcm-worklet.ts?worker&url";

/** Linear gain applied to tapped system/remote audio before it's summed with the
 *  mic. The tap captures post-volume output (~0.01 peak) with no auto-gain, far
 *  below the mic, so Chirp's VAD drops it. ~8× lifts typical content to a
 *  transcribable level; a limiter after it prevents clipping. Tune if needed. */
const SYSTEM_AUDIO_GAIN = 24;

/** Where the broadcast audio is sourced from. */
export type AudioSource =
  | { kind: "mic"; deviceId: string }
  | { kind: "file"; file: File }
  | { kind: "meeting"; deviceId: string; includeMic: boolean };

export interface StartOptions extends EventConfig {
  /** The broadcast audio source — live mic, or a decoded audio file. */
  audioSource: AudioSource;
  /** Opt in to dual-capture (per-speaker you/them split) when the server's
   *  meeting config has dual_capture on. ONLY the Capture app passes this — the
   *  broadcaster omits it, so flipping the global dual_capture flag never
   *  changes the broadcaster's meeting capture (it would otherwise build a
   *  second node it never consumes and drop system audio from its archive). */
  allowDual?: boolean;
}

/** Playback / cleanup handles for an acquired audio source. */
interface AcquiredSource {
  /** Begin playback. Idempotent. A no-op for the live mic; for a file it
   *  calls bufferSource.start(). Invoked once the session is ready. */
  play: () => void;
  /** Release the source — stop the mic's tracks, or the file's buffer
   *  source. Safe to call whether or not play() ran. */
  cleanup: () => void;
}

/** Build the broadcast audio source described by `audioSource`, connect it
 *  to the worklet `node`, and return play/cleanup handles. The mic streams
 *  immediately; a file is decoded and wired but only plays on play() — so a
 *  recording's opening is not dropped during the pre-`ready` window.
 *  `onFileEnded` is wired to a file's `onended`; it fires on a natural end
 *  AND on the cleanup-initiated stop, so the caller's handler must guard the
 *  latter. */
async function acquireSource(
  ctx: AudioContext,
  node: AudioWorkletNode,
  audioSource: AudioSource,
  onFileEnded: () => void,
  themNode: AudioWorkletNode | null = null,
  trace: (type: string, data?: unknown) => void = () => {},
  watchMic: (stream: MediaStream) => () => void = () => () => {},
): Promise<AcquiredSource> {
  if (audioSource.kind === "mic") {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: audioSource.deviceId } },
    });
    ctx.createMediaStreamSource(stream).connect(node);
    const unwatch = watchMic(stream);
    return {
      play: () => {},
      cleanup: () => {
        unwatch();
        stream.getTracks().forEach((t) => t.stop());
      },
    };
  }

  if (audioSource.kind === "meeting") {
    // Mic — the proven webview path (active from the first second, no audio tap).
    // Skipped when the user turns off "include my voice" (remote-only).
    let micStream: MediaStream | null = null;
    let unwatchMic: () => void = () => {};
    if (audioSource.includeMic) {
      trace("startup_step", { step: "getusermedia", at: "enter" });
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: audioSource.deviceId } },
      });
      trace("startup_step", { step: "getusermedia", at: "ok" });
      ctx.createMediaStreamSource(micStream).connect(node);
      unwatchMic = watchMic(micStream);
    }

    // System/remote audio — sidecar tap → Rust → Channel → system-player node.
    // In dual-capture mode it goes to its OWN node (themNode, transcribed as
    // "them"); otherwise it sums into `node` exactly as before (mono meeting /
    // today's behavior — Web Audio sums fan-in connections).
    //
    // The tap captures post-volume system output, which is much quieter than the
    // mic (getUserMedia applies auto-gain; the tap does not) — typically ~0.01
    // peak, low enough that Chirp's VAD drops it as silence. Boost the system
    // path, then run it through a limiter so loud crowd/peaks don't clip into
    // distortion (distortion also hurts STT). sysNode → gain → limiter → node.
    trace("startup_step", { step: "system_worklet", at: "enter" });
    await ctx.audioWorklet.addModule(systemPlayerUrl);
    trace("startup_step", { step: "system_worklet", at: "ok" });
    const sysNode = new AudioWorkletNode(ctx, "system-player");
    const sysGain = ctx.createGain();
    sysGain.gain.value = SYSTEM_AUDIO_GAIN;
    const sysLimiter = ctx.createDynamicsCompressor();
    sysLimiter.threshold.value = -6;   // dB — engage near full scale
    sysLimiter.knee.value = 0;
    sysLimiter.ratio.value = 20;       // hard limit, not gentle compression
    sysLimiter.attack.value = 0.003;
    sysLimiter.release.value = 0.1;
    const sysTarget = themNode ?? node;
    sysNode.connect(sysGain).connect(sysLimiter).connect(sysTarget);

    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (bytes) => {
      const ab =
        bytes instanceof ArrayBuffer
          ? bytes
          : (bytes as unknown as Uint8Array).buffer;
      sysNode.port.postMessage(ab, [ab as ArrayBuffer]);
    };
    // Fire-and-forget on the Rust side: this resolves at once and the Swift
    // helper reports `started` separately, so an "ok" here means the invoke
    // returned, NOT that the tap is running.
    trace("startup_step", { step: "tap_invoke", at: "enter" });
    await invoke("meeting_system_connect", { channel });
    trace("startup_step", { step: "tap_invoke", at: "ok" });

    return {
      play: () => {},
      cleanup: () => {
        void invoke("meeting_system_disconnect").catch(() => {});
        try {
          sysNode.disconnect();
          sysGain.disconnect();
          sysLimiter.disconnect();
        } catch {
          /* already disconnected */
        }
        unwatchMic();
        micStream?.getTracks().forEach((t) => t.stop());
      },
    };
  }

  // File source: decode the whole file to an AudioBuffer and wire a one-shot
  // buffer source into the worklet. decodeAudioData rejects on a corrupt or
  // unsupported file — the rejection propagates to start()'s catch.
  const bytes = await audioSource.file.arrayBuffer();
  const buffer = await ctx.decodeAudioData(bytes);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(node);
  src.onended = onFileEnded;
  let started = false;
  return {
    play: () => {
      if (started) return;
      started = true;
      src.start();
    },
    // .stop() throws if the source was never started or already stopped —
    // both are expected here, so swallow it.
    cleanup: () => {
      try {
        src.stop();
      } catch {}
    },
  };
}

/** Wrap a trace sink so it also reports the step of every `at: "enter"` line to
 *  `onStep`. The start path is a chain of awaits and its catch sees only the
 *  exception — which await died is knowable ONLY from the last `enter` line, so
 *  the failure trace has to be told. Pass this (not the raw trace) to
 *  acquireSource so its internal steps are tracked too. */
function stepTracker(
  trace: (type: string, data?: unknown) => void,
  onStep: (step: string) => void,
): (type: string, data?: unknown) => void {
  return (type, data) => {
    if (type === "startup_step") {
      const d = data as { at?: unknown; step?: unknown } | undefined;
      if (d?.at === "enter" && typeof d.step === "string") onStep(d.step);
    }
    trace(type, data);
  };
}

/** Everything needed to (re)build a transport or re-acquire audio. */
interface ConnParams {
  baseUrl: string;
  customerToken: string;
  eventId: string;
  wsUrl: string;
  audioSource: AudioSource;
  /** Dual-capture decision, persisted so a userRetry (which clears dualRef in
   *  disposeAudio) rebuilds the "them" stream instead of downgrading to mono. */
  dual: boolean;
}


export interface RelayConnectionOptions {
  /** Optional diagnostic sink, called at each step of the start sequence.
   *  Best-effort: exceptions are swallowed, because diagnostics must never
   *  break a live capture. Absent by default — the broadcaster passes nothing
   *  and is entirely unaffected. */
  onTrace?: (type: string, data?: unknown) => void;
}

// A hidden or minimized window can have its AudioContext suspended by the OS
// (WebKit also reports the non-standard "interrupted"), and today nothing
// notices: the mic just stops feeding the relay. Trace every transition so the
// session log can say it happened, and ask a stalled context to come back.
function watchContextState(ctx: AudioContext, trace: (t: string, d?: unknown) => void) {
  ctx.onstatechange = () => {
    const state = ctx.state as string;               // WebKit also reports "interrupted"
    trace("audio_ctx", { state });
    if (state === "suspended" || state === "interrupted") void ctx.resume().catch(() => {});
  };
}

// A muted mic track is the one audio failure nothing downstream can see.
// `MediaStreamTrack.muted` does NOT mean the user pressed mute — it means the
// SOURCE stopped supplying data, and the user agent sets it: another
// application seizing the microphone, a Bluetooth profile switch, an input
// unplugged or switched, a sleep/wake. `readyState` stays "live" throughout,
// so the track keeps feeding the audio graph — with zeros. The byte rate
// cannot see it either: CBR MP3 encodes silence at exactly the rate it encodes
// speech. In the observed case `unmute` never arrived and the silence lasted
// the whole session.
//
// Property handlers, not addEventListener: assignment is inherently idempotent
// (a re-run overwrites rather than stacking) and there is nothing to remove.
// All of a stream's audio tracks share ONE episode: a getUserMedia audio
// stream has exactly one track, so this is documented, not handled — with two,
// the first unmute would close the episode while the other was still muted.
/** Watch the mic's audio tracks for the UA's mute/unmute (MEE-227). Returns a
 *  release that detaches the handlers and closes any open episode — call it
 *  BEFORE stopping the tracks. */
function watchMicTracks(
  stream: MediaStream,
  trace: (t: string, d?: unknown) => void,
  update: (f: (s: MicMuteState) => MicMuteState) => void,
): () => void {
  const tracks = stream.getAudioTracks();
  for (const t of tracks) {
    t.onmute = () => {
      trace("mic_track", { at: "mute", readyState: t.readyState });
      update((s) => micMuteOpen(s, Date.now()));
    };
    t.onunmute = () => {
      trace("mic_track", { at: "unmute", readyState: t.readyState });
      update((s) => micMuteClose(s, Date.now()));
    };
    // A track can be handed over already muted (another app holds the device) —
    // no `mute` event will ever fire for it.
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

export function useRelayConnection(opts: RelayConnectionOptions = {}) {
  // Held in a ref so `trace` is stable across renders and always calls the
  // latest sink. The start sequence is a chain of unbounded awaits and the
  // trace records only its outcome, which is why the 2026-08-12 incident
  // cannot say which of them hung (MEE-120 / MEE-122 finding 6).
  const onTraceRef = useRef(opts.onTrace);
  onTraceRef.current = opts.onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break capture */ }
  };

  const [state, setState] = useState<ConnectionState>("disconnected");
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [autoEndWarning, setAutoEndWarning] = useState<{
    reason: "idle" | "max_duration";
    secondsRemaining: number;
  } | null>(null);
  const [audioNode, setAudioNode] = useState<AudioWorkletNode | null>(null);
  // Dual-capture meetings: the "them" (system-audio) node, non-null only while a
  // dual meeting is live. Additive — single-stream / broadcaster never set it.
  const [themNode, setThemNode] = useState<AudioWorkletNode | null>(null);
  const [eventId, setEventId] = useState<string | null>(null);
  const [hinterpreterKey, setHinterpreterKey] = useState<string | null>(null);
  // The event's access token for its live text (a meeting's, or a PIN room's);
  // lives and dies with the event.
  const [access, setAccess] = useState<string | null>(null);
  // MEE-236: the assist feature is on for this event, per the create response.
  // Lives and dies with the event, exactly as hinterpreterKey does.
  const [assistEnabled, setAssistEnabled] = useState(false);
  // Per-leg socket liveness for the status dot (MEE-162). Raw truth, not
  // display state: null = this leg has not carried audio yet this session,
  // true = first-audio seen on the current socket, false = the leg stopped
  // (its socket closed, or its stream was disposed).
  // `open` is deliberately not an up-signal (the 1011 pipe-start failure
  // opens and then dies on every attempt — same reasoning as the MEE-159
  // backoff streak, which also resets only on first-audio). Debouncing the
  // display so reconnect blips don't strobe is the consumer's job.
  const [legStatus, setLegStatus] = useState<{
    you: boolean | null;
    them: boolean | null;
  }>({ you: null, them: null });
  const setLegUp = (leg: "you" | "them", up: boolean) =>
    setLegStatus((prev) => (prev[leg] === up ? prev : { ...prev, [leg]: up }));
  // Mic-source health for this session (MEE-227). Raw truth, not display
  // state: the UA reported the microphone source as not supplying audio for
  // `closedMs` so far, and `since` is non-null while an episode is still open.
  // What a consumer does with it — a badge, a line in the meeting record — is
  // the consumer's decision.
  const [micMute, setMicMute] = useState<MicMuteState>(MIC_MUTE_IDLE);

  // ── Machine + side-effect resources ───────────────────────────────────────
  const machineRef = useRef<MachineState>(INITIAL_STATE);
  const workerRef = useRef<Worker | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const nodeRef = useRef<AudioWorkletNode | null>(null);
  const acquiredRef = useRef<AcquiredSource | null>(null);
  // Dual-capture "them" stream: a second pcm-processor node + an isolated,
  // best-effort SecondaryRelayStream transport. dualRef gates all of it.
  const themNodeRef = useRef<AudioWorkletNode | null>(null);
  const secondaryRef = useRef<SecondaryRelayStream | null>(null);
  // Session-scoped box handed to every SecondaryRelayStream this session
  // builds — `connectTransport` constructs a NEW instance on every primary
  // reconnect (userRetry, retryTimer), and a counter that lived only on the
  // instance would restart at 0 each time, re-arming the them-side flood gate
  // every time the PRIMARY flaps (MEE-124 final review, finding 3). Reset only
  // in start() — the one call that means a genuinely NEW session, as opposed
  // to a reconnect within the current one.
  const themRespawnCounterRef = useRef<{ total: number }>({ total: 0 });
  const dualRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  // Session-total "you" WS trace count (MEE-124 final review, finding 2b) —
  // the mirror of the them-side flood gate, for the primary socket. There is
  // no pre-existing consecutive counter to reuse here (the machine's own
  // `attempt` governs backoff timing, not tracing), so this is the only
  // counter gating these lines. NEVER reset by a good open/ready — only by a
  // new session (see start()), same reasoning as the them-side box above.
  const wsRespawnTotalRef = useRef(0);
  /** True while the "you" ws trace lines should still be recorded. Same shape
   *  as SecondaryRelayStream.shouldTrace(): a flapping primary (opens, then
   *  drops, over and over) must not get an ungated open/close/first_audio
   *  triple every cycle — 60 flap cycles measured at 180 unbounded lines
   *  (MEE-124 final review, finding 2b). */
  const shouldTraceWs = () =>
    wsRespawnTotalRef.current <= 5 || wsRespawnTotalRef.current % 50 === 0;
  // Server diagnostic frames (`error` / `warning`). The message itself is
  // server text and must never reach disk, so the trace gets a bare marker —
  // and only ONE per session per kind: a server that re-sends the same error
  // every few seconds would otherwise flood the file, the same failure mode
  // the ws gate above exists for. Reset only in start(), like those counters.
  const serverErrorTracedRef = useRef(false);
  const serverWarningTracedRef = useRef(false);
  // Auto-end countdown frames repeat as the countdown ticks. Latch per clamped
  // reason: the first frame of each distinct reason is traced, the rest are
  // silent — a switch from idle to max_duration is still worth its own line.
  const autoEndTracedRef = useRef<Set<string>>(new Set());
  // Which start-path await acquireAudio was inside when it threw. A ref
  // because the catch that reports it lives in runEffects, not in acquireAudio
  // — the rejection alone cannot name the step.
  const acquireStepRef = useRef("pcm_worklet");
  // Start watchdog (MEE-120). Bounds wall-clock spent in `connecting`.
  //
  // Deliberately NOT cleared by dispatch() the way retryTimerRef is:
  // `transportReady` dispatches while still in `connecting`, so a
  // dispatch-level clear would disarm this exactly as the unbounded
  // WS-connect / session-ready wait begins. Armed and cleared only by the
  // machine's explicit armStartWatchdog / clearStartWatchdog effects.
  const startWatchdogRef = useRef<number | null>(null);
  // Session generation. `start()` is a chain of unbounded awaits, so a start
  // that was abandoned — by the watchdog, by Stop, by a fatal close — can still
  // resolve later and run its continuation. Without an identity check it would
  // find a *replacement* session sitting in `connecting`, pass both phase
  // checkpoints, and overwrite its refs (MEE-120 review finding).
  const startGenRef = useRef(0);
  // True once reportStartTimeout has fired for the CURRENT generation. Guards
  // the catch block below: a same-generation await that rejects AFTER the
  // watchdog already reported a timeout (hang → timeout at 45s → rejects
  // later, no restart) must not overwrite that message with raw exception
  // text — legibility is the whole point of reportStartTimeout.
  const startTimedOutRef = useRef(false);
  // Set by acquireAudio, immediately before it aborts on behalf of a
  // generation a newer start/retry has already superseded — whether that's
  // discovered after acquireSource resolves, or via catching a genuine
  // rejection (e.g. addModule/acquireSource failing) while already stale. A
  // rejection is at least as likely a terminus of the hang as a late
  // resolve, so both must reach this the same way (MEE-120 review finding).
  // runEffects' "acquireAudio" catch reads this to distinguish "abandoned,
  // ignore silently" from a genuine failure that must surface via setError +
  // userStop — a plain rejection can't carry that distinction on its own.
  const acquireAudioStaleRef = useRef(false);
  const eventRef = useRef<PendingConn | null>(null);
  const paramsRef = useRef<ConnParams | null>(null);
  // Latest dispatch, for deferred callers (worker messages, backoff timers).
  const dispatchRef = useRef<(e: MachineEvent) => void>(() => {});

  // ── Effect executors (plain closures; deferred callers go via dispatchRef) ──
  // Build the dual-capture "them" node (a second pcm-processor) when dual mode
  // is active; null otherwise. Used by both start() and acquireAudio (reconnect).
  //
  // Returns without publishing to themNodeRef/setThemNode — the CALLER
  // publishes, once it knows the node belongs to the current generation.
  // Publishing here unconditionally let a ghost continuation (its caller
  // resumed after being abandoned) repoint a live dual meeting's them-node at
  // a node in a since-closed AudioContext (MEE-120 review finding).
  function buildThemNode(ctx: AudioContext): AudioWorkletNode | null {
    if (!dualRef.current) return null;
    return new AudioWorkletNode(ctx, "pcm-processor", {
      processorOptions: { targetRate: 24000 },
    });
  }

  function connectTransport() {
    const params = paramsRef.current;
    const node = nodeRef.current;
    if (!params || !node) return;
    const channel = new MessageChannel();
    const worker = new Worker(
      new URL("../audio/relay-worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const msg = e.data;
      switch (msg.type) {
        case "session":
          if (msg.state === "ready") {
            dispatchRef.current({ type: "ready" });
            acquiredRef.current?.play();
          }
          // "connected" / "ending" are informational — ignored for phase.
          break;
        case "server-error":
          // The UI may show the server's own words; the TRACE may not — it is
          // free server text on the same footing as a response body. A marker
          // records THAT the server rejected us, latched once per session.
          if (!serverErrorTracedRef.current) {
            serverErrorTracedRef.current = true;
            trace("ws", { side: "you", at: "server_error" });
          }
          setError(msg.message);
          break;
        case "server-warning":
          if (!serverWarningTracedRef.current) {
            serverWarningTracedRef.current = true;
            trace("ws", { side: "you", at: "server_warning" });
          }
          setWarning(msg.message);
          break;
        case "auto-end-warning": {
          // `reason` is typed on the wire but unvalidated at runtime — clamp it
          // before it can reach disk, exactly like clampEndReason.
          const reason =
            msg.reason === "idle" || msg.reason === "max_duration"
              ? msg.reason
              : "other";
          if (!autoEndTracedRef.current.has(reason)) {
            autoEndTracedRef.current.add(reason);
            trace("auto_end_warning", {
              reason,
              secondsRemaining: msg.secondsRemaining,
            });
          }
          setAutoEndWarning({
            reason: msg.reason,
            secondsRemaining: msg.secondsRemaining,
          });
          break;
        }
        case "close": {
          // The machine consumes wasClean/wasOpened to decide fatal-vs-reconnect;
          // the trace never recorded them, so "never opened" and "opened then
          // died" were indistinguishable after the fact (MEE-124).
          //
          // `code` rides along as well: the machine never reads it, but 1006
          // (abnormal / network) vs a policy close is the difference between a
          // dropped link and a rejected session (MEE-139). `reason` does NOT —
          // it is free server text.
          //
          // `cleanEnd` — clean AND code 1000 — is the machine's "deliberate
          // end of session". The worker reports the raw CloseEvent flags
          // (MEE-159), so that policy conflation lives here, and BOTH the
          // machine dispatch and the trace gating key on it. A clean non-1000
          // close (the server's 1011 on pipe-start failure is the only
          // post-accept case) drives the reconnect loop exactly like an
          // unclean drop, so it must count toward the session total and gate
          // the same way — branching the gate on raw wasClean leaves the
          // total at 0 for a 1011 flap: every close traces ungated and the
          // MEE-124 gate never engages for open/first_audio either. Only the
          // terminal clean-1000 close — session over, happens once — is
          // always worth a line and never gated.
          const cleanEnd = msg.wasClean && msg.code === 1000;
          if (!cleanEnd) {
            wsRespawnTotalRef.current += 1;
            if (shouldTraceWs()) {
              trace("ws", {
                side: "you",
                at: "close",
                code: msg.code,
                wasClean: msg.wasClean,
                wasOpened: msg.wasOpened,
              });
            }
          } else {
            trace("ws", {
              side: "you",
              at: "close",
              code: msg.code,
              wasClean: msg.wasClean,
              wasOpened: msg.wasOpened,
            });
          }
          dispatchRef.current({
            type: "close",
            wasClean: cleanEnd,
            wasOpened: msg.wasOpened,
          });
          setLegUp("you", false); // MEE-162: any close = leg down until proven
          break;
        }
        case "open":
          if (shouldTraceWs()) trace("ws", { side: "you", at: "open" });
          break;
        case "first-audio":
          // Once per connection, not per frame. This is the line that separates
          // "the socket opened" from "audio actually flowed" — a healthy meeting
          // from a silent one the server will auto-end.
          if (shouldTraceWs()) trace("ws", { side: "you", at: "first_audio" });
          setLegUp("you", true); // MEE-162: the leg demonstrably works
          break;
      }
    };
    workerRef.current = worker;
    worker.postMessage(
      {
        type: "init",
        wsUrl: params.wsUrl,
        customerToken: params.customerToken,
        pcmPort: channel.port2,
      },
      [channel.port2],
    );
    node.port.postMessage(
      { type: "attach-pcm-port", pcmPort: channel.port1 },
      [channel.port1],
    );

    // Dual capture: spawn the isolated "them" stream alongside the primary.
    // connectTransport re-runs on primary reconnect AND on manual retry, so
    // dispose any existing secondary first to avoid a double-spawn / leaked
    // worker. The primary "you" WS carries ?speaker=you; this one ?speaker=them.
    if (dualRef.current && themNodeRef.current) {
      secondaryRef.current?.dispose();
      const themNodeForStream = themNodeRef.current;
      const stream = new SecondaryRelayStream({
        node: themNodeForStream,
        wsUrl: wsUrlFromBase(params.baseUrl, params.eventId, "them"),
        customerToken: params.customerToken,
        workerFactory: () =>
          new Worker(
            new URL("../audio/relay-worker.ts", import.meta.url),
            { type: "module" },
          ),
        onTrace: trace,
        // MEE-162: per-leg liveness into React state. Across the rebuild-on-
        // primary-reconnect, dispose() reports down as its final word and
        // then nulls the old worker's onmessage, so a replaced stream cannot
        // contradict it later; the rebuilt stream's own first-audio reports
        // the next up.
        onStatus: (up) => setLegUp("them", up),
        // Shared for the whole SESSION, not this one instance — see
        // themRespawnCounterRef's own comment (MEE-124 final review, finding 3).
        respawnCounter: themRespawnCounterRef.current,
      });
      secondaryRef.current = stream;
      stream.connect();
    }
  }

  async function acquireAudio() {
    const params = paramsRef.current;
    if (!params) return;
    // Claim a generation the same way start() does — userRetry is itself a
    // fresh claim on the session, so a hung acquireAudio (whether it later
    // resolves or rejects) must not be able to touch a session that
    // replaced it (MEE-120 review finding).
    const gen = ++startGenRef.current;
    // Its own addModule below emits no enter line, so it is the default; the
    // wrapper overwrites this as acquireSource announces its steps.
    acquireStepRef.current = "pcm_worklet";
    const stepTrace = stepTracker(trace, (s) => { acquireStepRef.current = s; });
    let ctx: AudioContext | undefined;
    let acquired: AcquiredSource | undefined;
    try {
      // Restore the dual decision (disposeAudio cleared dualRef on the way
      // into `interrupted`), so a userRetry rebuilds the "them" stream
      // rather than silently downgrading the resumed meeting to mono.
      dualRef.current = params.dual;
      ctx = new AudioContext();
      watchContextState(ctx, trace);
      await ctx.audioWorklet.addModule(pcmWorkletUrl);
      const node = new AudioWorkletNode(ctx, "pcm-processor", {
        processorOptions: { targetRate: 24000 },
      });
      const themNodeLocal = buildThemNode(ctx);
      acquired = await acquireSource(
        ctx, node, params.audioSource, () => {}, themNodeLocal, stepTrace,
        micWatcherFor(gen),
      );
      // A newer start/retry owns the session. Mirrors start()'s checkpoint
      // 3: caught below, which releases only what this continuation
      // created and does not publish.
      if (gen !== startGenRef.current) throw new Error("stale generation");
      ctxRef.current = ctx;
      nodeRef.current = node;
      acquiredRef.current = acquired;
      setAudioNode(node);
      // buildThemNode no longer publishes itself — publish here, alongside
      // the other refs. Omitting this would silently downgrade a resumed
      // dual meeting (userRetry) to mono.
      if (themNodeLocal) {
        themNodeRef.current = themNodeLocal;
        setThemNode(themNodeLocal);
      }
    } catch (e) {
      if (gen !== startGenRef.current) {
        // Stale — whether discovered above (resolve, then found stale) or
        // via a genuine rejection landing while already stale, release only
        // what THIS continuation created and tell runEffects to abort
        // silently rather than report a failure or run connectTransport for
        // a dead session.
        acquireAudioStaleRef.current = true;
        try { acquired?.cleanup(); } catch { /* already released */ }
        void ctx?.close().catch(() => {});
      }
      throw e; // always re-throw — runEffects' catch decides how to react
    }
  }

  /** A mute watcher bound to generation `gen`. A ghost continuation — abandoned
   *  by the watchdog, resolved late — releases only what it created, but
   *  `micMute` is shared SESSION state: without this gate its cleanup closes
   *  the LIVE session's open episode (the mic is still dead, the live track
   *  already fired its one `mute`, and nothing ever re-opens it), and a ghost
   *  track that arrives already muted opens an episode on the live session.
   *  Same class as the MEE-120 eventRef/ctxRef ghost findings; this is the one
   *  piece of session state added since. The gate is read at EVENT time, which
   *  is what we want: the live session's own release runs under its own gen —
   *  no effect list pairs `disposeAudio` with `acquireAudio`, and
   *  `startGenRef` is claimed only by start() and acquireAudio(). */
  function micWatcherFor(gen: number) {
    const live = () => gen === startGenRef.current;
    return (s: MediaStream) => watchMicTracks(
      s,
      (t, d) => { if (live()) trace(t, d); },
      (f) => { if (live()) setMicMute(f); },
    );
  }

  function disposeTransport() {
    // Tear down the dual-capture "them" stream first (idempotent; no-op when
    // single-stream). Mirrors the primary worker teardown below.
    if (secondaryRef.current) {
      secondaryRef.current.dispose();
      secondaryRef.current = null;
    }
    const w = workerRef.current;
    if (w) {
      w.onmessage = null;
      try {
        w.postMessage({ type: "close" });
      } catch {
        // worker already self-terminated (drop case) — fine.
      }
      workerRef.current = null;
    }
  }

  function disposeAudio() {
    const acq = acquiredRef.current;
    if (acq) {
      try {
        acq.cleanup();
      } catch {
        /* mic/file already released */
      }
      acquiredRef.current = null;
    }
    const node = nodeRef.current;
    if (node) {
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
      nodeRef.current = null;
      setAudioNode(null);
    }
    // Dual-capture "them" node (shares the same AudioContext, closed once below).
    const tn = themNodeRef.current;
    if (tn) {
      try {
        tn.disconnect();
      } catch {
        /* already disconnected */
      }
      themNodeRef.current = null;
      setThemNode(null);
    }
    dualRef.current = false;
    const ctx = ctxRef.current;
    if (ctx) {
      void ctx.close().catch(() => {});
      ctxRef.current = null;
    }
  }

  function endEvent() {
    const ev = eventRef.current;
    if (ev) {
      void deleteRelayEvent(ev);
      eventRef.current = null;
    }
    setEventId(null);
    setHinterpreterKey(null);
    setAccess(null);
    setAssistEnabled(false);
    setAutoEndWarning(null);
  }

  // Re-entrancy note: `acquireAudio` is the only awaiting effect, so a second
  // dispatch (e.g. a userStop during the await) can interleave its own
  // runEffects. That is safe: disposeTransport/disposeAudio null the refs, and
  // connectTransport then no-ops on its `!params || !node` guard. The worst case
  // self-heals on the next userStop; no leak or double-spawn results.
  async function runEffects(effects: Effect[]) {
    for (const eff of effects) {
      switch (eff.type) {
        case "acquireAudio":
          try {
            await acquireAudio();
          } catch (e) {
            // acquireAudio sets this immediately before throwing, on behalf
            // of a generation a newer start/retry already superseded — ignore
            // silently rather than reporting a failure, and STILL return
            // (not break) so connectTransport never runs for a dead session
            // (MEE-120 review finding).
            if (acquireAudioStaleRef.current) {
              acquireAudioStaleRef.current = false;
              return;
            }
            // Classify BEFORE the message is softened — the trace must carry
            // the coarse kind, never the exception text (MEE-139).
            const step = acquireStepRef.current;
            trace("startup_step", {
              step,
              at: "error",
              ...classifyStartError(e, step),
            });
            setError(startErrorMessage(e));
            dispatchRef.current({ type: "userStop" });
            return;
          }
          break;
        case "connectTransport":
          connectTransport();
          break;
        case "scheduleRetry":
          retryTimerRef.current = window.setTimeout(
            () => dispatchRef.current({ type: "retryTimer" }),
            eff.delayMs,
          );
          break;
        case "disposeTransport":
          disposeTransport();
          break;
        case "disposeAudio":
          disposeAudio();
          break;
        case "endEvent":
          endEvent();
          break;
        case "armStartWatchdog":
          // Always replace — a second arm must never leave the first running.
          // With the reducer's phase guard on `startTimeout`, this makes a
          // missed clear harmless rather than fatal to a later session.
          if (startWatchdogRef.current !== null) {
            clearTimeout(startWatchdogRef.current);
          }
          startWatchdogRef.current = window.setTimeout(
            () => dispatchRef.current({ type: "startTimeout" }),
            eff.delayMs,
          );
          break;
        case "clearStartWatchdog":
          if (startWatchdogRef.current !== null) {
            clearTimeout(startWatchdogRef.current);
            startWatchdogRef.current = null;
          }
          break;
        case "reportStartTimeout":
          startWatchdogRef.current = null; // the timer just fired; it is spent
          startTimedOutRef.current = true; // sticky: guards start()'s catch below
          trace("startup_step", {
            step: "watchdog",
            at: "fired",
            afterMs: START_TIMEOUT_MS,
          });
          // The trace line above is this failure's ONLY record — setError feeds
          // the UI alone (the setup view the teardown returns to). Capture no
          // longer mirrors `error` into the trace, because that mirror wrote
          // raw server text to disk (MEE-139).
          setError(
            `Could not start within ${Math.round(START_TIMEOUT_MS / 1000)} seconds. ` +
              `The session was abandoned and nothing was recorded — please try again.`,
          );
          break;
        default: {
          // Exhaustiveness guard. Without this, TypeScript does not require
          // every Effect to be handled — runEffects returns Promise<void>, so a
          // missing case is a silent no-op, not a compile error. Task 1's three
          // new effects sat entirely unhandled here with `tsc --noEmit`
          // reporting zero errors. A silently-dropped effect is the same
          // failure class as the incident this watchdog exists to stop.
          const unhandled: never = eff;
          void unhandled;
          break;
        }
      }
    }
  }

  function dispatch(event: MachineEvent) {
    // Any pending backoff timer is superseded by this transition. Re-armed only
    // if the new effects include scheduleRetry — this is the abort guard.
    //
    // startWatchdogRef is deliberately NOT cleared here (MEE-120). Unlike the
    // backoff timer, it must survive transitions that stay within `connecting`
    // — `transportReady` above all. Clearing it here would disarm it precisely
    // when the unbounded WS/ready wait begins.
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    const { state: next, effects } = reduce(machineRef.current, event);
    machineRef.current = next;
    setState(next.phase);
    setReconnectAttempt(next.attempt);
    void runEffects(effects);
  }
  // Keep the deferred-caller ref pointed at the latest dispatch closure.
  dispatchRef.current = dispatch;

  // ── Public API ──────────────────────────────────────────────────────────────

  // Returns machineRef.current.phase without TypeScript narrowing it in the
  // caller. Required because the early-return guards inside start() cause TS
  // to narrow the ref.current.phase literal, making later async-checkpoint
  // comparisons look like unreachable dead code (TS2367). Reading through this
  // indirection defeats that flow-analysis without altering runtime semantics.
  function currentPhase(): MachineState["phase"] {
    return machineRef.current.phase;
  }

  const start = useCallback(async (opts: StartOptions): Promise<void> => {
    if (currentPhase() !== "disconnected") return;
    const gen = ++startGenRef.current;
    startTimedOutRef.current = false;
    setError(null);
    setWarning(null);
    setAutoEndWarning(null);
    // Reset both flood-gate counters HERE, not in connectTransport/acquireAudio:
    // this is the one call that means a genuinely NEW session, as opposed to a
    // reconnect (retryTimer, userRetry) within the current one — those must
    // keep accumulating onto the same session total, or the gate re-arms on
    // every mid-meeting reconnect exactly like the bug it closes (MEE-124
    // final review, findings 2b and 3).
    wsRespawnTotalRef.current = 0;
    themRespawnCounterRef.current = { total: 0 };
    // Per-session, like the counters above: a new meeting starts with no
    // verdict on either leg (MEE-162).
    setLegStatus({ you: null, them: null });
    // Same reasoning for the mic-source verdict (MEE-227): last meeting's muted
    // stretch must not be carried into this one's accounting.
    setMicMute(MIC_MUTE_IDLE);
    // Same reasoning for the server-frame markers and the auto-end countdown:
    // per-session latches, re-armed only by a genuinely new session.
    serverErrorTracedRef.current = false;
    serverWarningTracedRef.current = false;
    autoEndTracedRef.current = new Set();
    dispatchRef.current({ type: "userStart" }); // → connecting

    // Which await is in flight. The catch below sees only the exception, and
    // an exception cannot say which of the chained awaits produced it.
    let failedStep = "create_event";
    const stepTrace = stepTracker(trace, (s) => { failedStep = s; });

    try {
      stepTrace("startup_step", { step: "create_event", at: "enter" });
      const created = await createRelayEvent(opts);
      // The eventId is the join key between this trace, the backend's
      // events/<id>/trace.log and the gateway's audit rows. meeting.json also
      // carries it, but meeting.json does not exist for a failed or hung start
      // — which is exactly when correlation matters (MEE-124).
      trace("startup_step", { step: "create_event", at: "ok", eventId: created.eventId });
      // A newer start owns the session. Check BEFORE publishing anything —
      // eventRef/eventId are refs/state too, and they drive captions/
      // transcript downstream. A ghost that repoints them mid-live-session is
      // the ORIGINAL MEE-120 symptom, reintroduced through this fix's own
      // path (MEE-120 review finding).
      if (gen !== startGenRef.current) return;
      eventRef.current = {
        baseUrl: opts.baseUrl,
        customerToken: opts.customerToken,
        eventId: created.eventId,
      };
      setEventId(created.eventId);
      setHinterpreterKey(created.hinterpreterKey);
      setAccess(created.access);
      setAssistEnabled(created.assistEnabled);
      // Dual capture: the server resolved it, this is a meeting source, AND the
      // caller opted in (Capture only — keeps the broadcaster's meeting path
      // mono even when the global dual_capture flag is on).
      dualRef.current =
        created.dualCapture &&
        opts.audioSource.kind === "meeting" &&
        opts.allowDual === true;
      // Aborted during the POST? endEvent now that we know the id.
      if (currentPhase() !== "connecting") {
        dispatchRef.current({ type: "userStop" });
        return;
      }

      // Primary WS carries ?speaker=you in dual mode; single-stream stays
      // query-less (byte-identical to today).
      const wsUrl = wsUrlFromBase(
        opts.baseUrl, created.eventId,
        dualRef.current ? "you" : undefined,
      );
      const ctx = new AudioContext();
      watchContextState(ctx, trace);
      stepTrace("startup_step", { step: "pcm_worklet", at: "enter" });
      await ctx.audioWorklet.addModule(pcmWorkletUrl);
      trace("startup_step", { step: "pcm_worklet", at: "ok" });
      // A newer start owns the session. Bail BEFORE buildThemNode/acquireSource
      // so a stale continuation does not go on to acquire the microphone (or
      // publish a them-node) for a dead session (MEE-120 review finding).
      if (gen !== startGenRef.current) {
        void ctx.close().catch(() => {});
        return;
      }
      const node = new AudioWorkletNode(ctx, "pcm-processor", {
        processorOptions: { targetRate: 24000 },
      });
      const themNodeLocal = buildThemNode(ctx);
      const acquired = await acquireSource(ctx, node, opts.audioSource, () => {
        // File reached its natural end → stop like a user Stop.
        if (currentPhase() !== "disconnected") {
          dispatchRef.current({ type: "userStop" });
        }
      }, themNodeLocal, stepTrace, micWatcherFor(gen));
      // A newer start owns the session. Check BEFORE publishing anything —
      // ctxRef/nodeRef/acquiredRef/paramsRef/themNodeRef must never be
      // repointed at this continuation's (dead) ctx/node/acquired/event. Do
      // NOT dispatch userStop — that would tear down the live one. Release
      // only what this continuation created; disposeAudio cannot reach
      // these, they were never published to the refs.
      if (gen !== startGenRef.current) {
        try { acquired?.cleanup(); } catch { /* already released */ }
        void ctx?.close().catch(() => {});
        return;
      }
      ctxRef.current = ctx;
      nodeRef.current = node;
      acquiredRef.current = acquired;
      setAudioNode(node);
      if (themNodeLocal) {
        themNodeRef.current = themNodeLocal;
        setThemNode(themNodeLocal);
      }
      paramsRef.current = {
        baseUrl: opts.baseUrl,
        customerToken: opts.customerToken,
        eventId: created.eventId,
        wsUrl,
        audioSource: opts.audioSource,
        dual: dualRef.current,
      };
      // Aborted during audio setup? (this IS the current session — publish
      // the refs above regardless, so disposeAudio via userStop can reach them.)
      if (currentPhase() !== "connecting") {
        dispatchRef.current({ type: "userStop" });
        return;
      }
      dispatchRef.current({ type: "transportReady" }); // → connectTransport
    } catch (e) {
      // A newer start owns the session — a ghost's rejection must not tear
      // down the live one. `reduce` has no phase guard on userStop, so
      // without this a rejected await from an abandoned start fully tears
      // down whatever session replaced it, mid-recording (MEE-120 review
      // finding: a rejection is the MORE likely terminus of a network hang
      // than a late resolve).
      if (gen !== startGenRef.current) return;
      // Same generation, but the watchdog already reported a timeout for it
      // (hang → timeout at 45s → this same await rejects later, no restart).
      // Don't overwrite that legible message with raw exception text.
      if (startTimedOutRef.current) return;
      // ORDER MATTERS: classify first, soften second. A failed start used to
      // end here in setError alone — UI-only — and the message embedded the
      // raw server response body, which Capture then mirrored to disk. The
      // trace now carries the status code and a coarse kind; the user gets
      // advice with no server text in it (MEE-139).
      trace("startup_step", {
        step: failedStep,
        at: "error",
        ...classifyStartError(e, failedStep),
      });
      setError(startErrorMessage(e));
      dispatchRef.current({ type: "userStop" });
    }
  }, []);

  const stop = useCallback(() => {
    if (currentPhase() === "disconnected") return;
    dispatchRef.current({ type: "userStop" });
  }, []);

  const retry = useCallback(() => {
    if (currentPhase() !== "interrupted") return;
    setError(null);
    dispatchRef.current({ type: "userRetry" });
  }, []);

  const continueEvent = useCallback(async () => {
    const p = paramsRef.current;
    if (!p) return;
    const ok = await extendRelayEvent({
      baseUrl: p.baseUrl,
      customerToken: p.customerToken,
      eventId: p.eventId,
    });
    // User-initiated, one per click — no latch needed. A failed extend is why
    // a meeting the operator tried to keep alive ended anyway.
    trace("auto_end_extend", { ok });
    if (ok) setAutoEndWarning(null);
  }, []);

  const dismissAutoEndWarning = useCallback(() => {
    setAutoEndWarning(null);
  }, []);

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      if (startWatchdogRef.current !== null) {
        clearTimeout(startWatchdogRef.current);
        startWatchdogRef.current = null;
      }
      if (currentPhase() !== "disconnected") {
        dispatchRef.current({ type: "userStop" });
      }
    };
  }, []);

  return {
    state,
    reconnectAttempt,
    error,
    warning,
    autoEndWarning,
    start,
    stop,
    retry,
    continueEvent,
    dismissAutoEndWarning,
    audioNode,
    // Dual-capture "them" node — non-null only while a dual meeting is live.
    // Additive: single-stream / broadcaster consumers ignore it.
    themNode,
    // Per-leg socket liveness (MEE-162) — additive; see the state's comment.
    legStatus,
    // Mic-source mute accounting (MEE-227) — additive; the broadcaster ignores it.
    micMute,
    eventId,
    hinterpreterKey,
    // The event's access token (a meeting's, or a PIN room's) — additive; the
    // broadcaster ignores it.
    access,
    // The assist feature is on for this event (MEE-236) — additive; the
    // broadcaster ignores it.
    assistEnabled,
  };
}
