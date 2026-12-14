// Isolated, best-effort relay transport for the "them" (system-audio) side of a
// dual-capture meeting. Owns one relay worker for a given pcm-processor node
// and reconnects on ANY close except a 1008 policy rejection (them-degraded
// policy: the event stays alive server-side and the "them" slot is replaced on
// reconnect). The server never initiates a clean close of this socket in
// normal operation — a deliberate local stop goes through dispose(), which
// suppresses respawn — so an unrequested 1000 mid-meeting is infrastructure,
// not the end of the slot, and is retried like a network blip. A 1008 policy
// close IS final: the server said no (MEE-159; the pre-fix logic keyed on
// wasClean and had the policy/clean cases inverted). In practice the
// realistic permanent failures never take that branch, though: a pre-accept
// rejection (HTTP 403) reaches the browser as a handshake failure — 1006,
// never opened — and the server's only post-accept deliberate close is 1011
// (pipe-start failure), which opens and then dies on every attempt. So EVERY
// respawned close escalates the retry delay — base 1.5s, doubling, capped at
// a 30s DELAY ceiling, no attempt ceiling — and the streak resets only on
// first-audio, the one signal that the leg actually worked; see the close
// branch. The primary "you" stream is the reconnect machine in
// useRelayConnection; this controller is deliberately separate so the
// broadcaster/primary path is untouched.

export interface RelayWorkerLike {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
}

export interface SecondaryRelayStreamOpts {
  node: AudioWorkletNode;
  /** Full audio-in WS URL, already including `?speaker=them`. */
  wsUrl: string;
  customerToken: string;
  /** Injectable so tests can supply a fake worker. */
  workerFactory: () => RelayWorkerLike;
  reconnectDelayMs?: number;
  /** Optional diagnostic sink. Best-effort: exceptions are swallowed, because
   *  diagnostics must never break a live capture. */
  onTrace?: (type: string, data?: unknown) => void;
  /** Per-leg liveness for the status dot (MEE-162): `false` on every close
   *  (respawned or terminal), `true` on FIRST-AUDIO — deliberately not on
   *  `open`, for the same reason the backoff streak resets on first-audio:
   *  the realistic server-side failure (1011 pipe-start death) opens and then
   *  dies on every attempt, so `open` would assert "up" for a leg that is
   *  about to fail, while first-audio is the first moment the leg
   *  demonstrably works (socket open + server session ready + PCM flowing —
   *  PCM is continuous regardless of speech, so this fires within ~a frame of
   *  ready). Best-effort like onTrace: exceptions are swallowed. */
  onStatus?: (up: boolean) => void;
  /** Session-scoped respawn total, owned by the caller so the flood gate
   *  survives reconstruction — `connectTransport` builds a new stream on every
   *  primary reconnect, and a per-instance counter would re-arm each time
   *  (MEE-124 final review). Defaults to a private box when omitted. */
  respawnCounter?: { total: number };
}

/** Delay ceiling for the close-respawn backoff (MEE-159). A DELAY ceiling,
 *  not an attempt ceiling: a permanent failure settles at one attempt per
 *  30s instead of hammering at 1.5s, while a genuine outage still recovers by
 *  itself — the leg never latches dead, which is the exact failure class this
 *  issue is about. */
const MAX_RECONNECT_DELAY_MS = 30_000;

export class SecondaryRelayStream {
  private readonly node: AudioWorkletNode;
  private readonly wsUrl: string;
  private readonly customerToken: string;
  private readonly workerFactory: () => RelayWorkerLike;
  private readonly reconnectDelayMs: number;

  private worker: RelayWorkerLike | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly onTrace?: (type: string, data?: unknown) => void;
  private readonly onStatus?: (up: boolean) => void;
  /** Consecutive respawn count, reported in the trace. Reset by a good open. */
  private attempt = 0;
  /** Consecutive closes since the leg last PROVED it works (first-audio).
   *  Drives the backoff in the close branch. Deliberately NOT reset by
   *  `open`: the 1011 case opens and then dies on every attempt, so "the
   *  socket opened" is no evidence of health, and a streak reset by it never
   *  escalates for exactly the failure the backoff exists for (MEE-159
   *  review). */
  private closesSinceAudio = 0;
  /** Session-total respawns. NEVER reset — this is what the flood gate uses.
   *  Gating on `attempt` alone bounds only consecutive failures, so a socket
   *  that opens and dies in a loop resets the gate every cycle and the cap
   *  never engages: 60 flap cycles measured at 180 lines (MEE-124 review).
   *
   *  Owned by `this.respawns`, NOT a private field: `connectTransport` builds
   *  a brand-new SecondaryRelayStream on every primary reconnect, and a
   *  counter that lived only on `this` would restart at 0 with each new
   *  instance — re-arming the gate every time the PRIMARY flaps, defeating it
   *  in exactly the compound case (primary + them both unstable) that matters
   *  most (MEE-124 final review, finding 3). The caller passes a shared box
   *  that outlives any one instance; a private box is the default so every
   *  other caller (and every existing test) is unaffected. */
  private readonly respawns: { total: number };

  constructor(opts: SecondaryRelayStreamOpts) {
    this.node = opts.node;
    this.wsUrl = opts.wsUrl;
    this.customerToken = opts.customerToken;
    this.workerFactory = opts.workerFactory;
    this.reconnectDelayMs = opts.reconnectDelayMs ?? 1500;
    this.onTrace = opts.onTrace;
    this.onStatus = opts.onStatus;
    this.respawns = opts.respawnCounter ?? { total: 0 };
  }

  private status(up: boolean): void {
    try {
      this.onStatus?.(up);
    } catch {
      /* never break the them stream for an indicator */
    }
  }

  private trace(type: string, data?: unknown): void {
    try {
      this.onTrace?.(type, data);
    } catch {
      /* never break the them stream for a diagnostic */
    }
  }

  /** True while the trace should still record this stream's lifecycle. Gated
   *  on `this.respawns.total` (session-total, never reset) rather than
   *  `attempt` (consecutive, reset by every good open) so a flapping socket —
   *  opens, then dies, over and over — cannot re-earn an ungated window every
   *  cycle. */
  private shouldTrace(): boolean {
    return this.respawns.total <= 5 || this.respawns.total % 50 === 0;
  }

  connect(): void {
    if (this.disposed) return;
    const channel = new MessageChannel();
    const worker = this.workerFactory();
    this.worker = worker;
    worker.onmessage = (e: MessageEvent) => this.onWorkerMessage(e);
    worker.postMessage(
      {
        type: "init",
        wsUrl: this.wsUrl,
        customerToken: this.customerToken,
        pcmPort: channel.port2,
      },
      [channel.port2],
    );
    this.node.port.postMessage(
      { type: "attach-pcm-port", pcmPort: channel.port1 },
      [channel.port1],
    );
  }

  private onWorkerMessage(e: MessageEvent): void {
    const msg = e.data as {
      type?: string;
      code?: number;
      wasClean?: boolean;
      wasOpened?: boolean;
    };
    if (this.disposed) return;

    if (msg?.type === "open") {
      this.attempt = 0;                    // a good connection clears the count
      // Gated too: a socket that opens and dies in a loop must not get an
      // ungated open/first_audio pair every cycle just because `attempt`
      // itself resets on open (MEE-124 review, finding 1).
      if (this.shouldTrace()) this.trace("ws", { side: "them", at: "open" });
      return;
    }
    if (msg?.type === "first-audio") {
      // Audio reached the server: the leg WORKS. This — not `open` — resets
      // the backoff streak; see the close branch (MEE-159 review).
      this.closesSinceAudio = 0;
      this.status(true); // same signal, same reasoning (MEE-162)
      // Once per connection. This is what separates "the them socket opened"
      // from "the counterparty's audio actually flowed" (MEE-124).
      if (this.shouldTrace()) this.trace("ws", { side: "them", at: "first_audio" });
      return;
    }
    if (msg?.type === "close") {
      this.worker = null;
      // Down, whatever the close means — the terminal 1008 below stays down
      // for the rest of the meeting; a respawned close flips back on the
      // next first-audio. The DOT debounces display; this reports the truth.
      this.status(false);
      // Decide on the CLOSE CODE, not `wasClean` (MEE-159 — keying on
      // wasClean had this inverted: a policy rejection respawned forever
      // while an unrequested clean close silently killed the leg for the
      // rest of the meeting).
      //
      // 1008 is the server's policy rejection (bad token / not your event /
      // bad speaker) — permanent, so retrying hammers a server that already
      // said no. Everything else is recoverable and respawns: 1006 network
      // death, 1011 server-side pipe failure, an unrequested 1000/1001 from
      // infrastructure — the server keeps the event alive and replaces the
      // "them" slot on reconnect, and it never closes this socket itself in
      // normal operation. A deliberate local stop cannot reach this branch:
      // dispose() flips `disposed` before posting the worker close.
      if (msg.code === 1008) {
        // Terminal, happens once — always worth a line. Never gated: this is
        // not part of the respawn loop.
        this.trace("ws", {
          side: "them",
          at: "close",
          code: msg.code,
          policy: true,
          wasClean: msg.wasClean,
          wasOpened: msg.wasOpened,
        });
        return;
      }
      this.attempt += 1;
      this.respawns.total += 1;
      // EVERY close escalates (MEE-159 review). The realistic permanent
      // failures are invisible to the 1008 branch above: a pre-accept
      // rejection (HTTP 403) arrives as a handshake failure — 1006, never
      // opened — and the server's only post-accept deliberate close, 1011
      // (pipe-start failure, e.g. dead STT credentials), OPENS and then dies
      // on every attempt. "The socket opened" is therefore not evidence of
      // health: a streak gated on wasOpened, or reset by `open`, never
      // escalates for the 1011 case and retries a dead-credential leg at a
      // flat 1.5s forever — ~2,400 worker + WebSocket + MessageChannel
      // constructions an hour on a live capture's main thread. The streak
      // resets only on `first-audio` (audio actually reached the server),
      // which trades deliberately: consecutive genuine blips on a working
      // leg back off too, and drop back to the fast base as soon as any
      // attempt carries audio. The first retry of a streak is always the
      // base 1.5s, the DELAY is capped (MAX_RECONNECT_DELAY_MS) and attempts
      // are not — a long outage still heals on its own instead of latching
      // the leg dead, the exact failure class this issue exists to kill.
      this.closesSinceAudio += 1;
      const delayMs = Math.min(
        this.reconnectDelayMs * 2 ** (this.closesSinceAudio - 1),
        MAX_RECONNECT_DELAY_MS,
      );
      // THIS LOOP HAS NO ATTEMPT CEILING — unlike the primary machine
      // (MAX_ATTEMPTS) and the SSE retry budget; only the delay escalates.
      // Tracing every iteration would write thousands of lines during a
      // persistent them-outage and drown the sparse trace this
      // instrumentation exists to make readable. Log the first few and then
      // every 50th: enough to show it started, and that it never stopped.
      // Gated on `this.respawns.total`, NOT `attempt` — `attempt` resets on
      // every good open, so a flapping socket (opens, then dies, every
      // cycle) would otherwise reset the gate and never engage it: 60 flap
      // cycles measured at 180 lines against a healthy-session budget of
      // ~10-12 (MEE-124 review, finding 1).
      if (this.shouldTrace()) {
        this.trace("ws", {
          side: "them",
          at: "close",
          code: msg.code,
          wasClean: msg.wasClean,
          wasOpened: msg.wasOpened,
        });
        this.trace("reconnect", {
          side: "them",
          attempt: this.attempt,
          // The ACTUAL delay, not the base — a log where retries slow down
          // must read as backoff, not as the loop stalling (MEE-159).
          delayMs,
        });
      }
      this.timer = setTimeout(() => {
        this.timer = null;
        this.connect();
      }, delayMs);
    }
    // session/server-error/warning stay informational for the secondary side;
    // the server emits stt_degraded over SSE, which the UI already surfaces.
  }

  dispose(): void {
    this.disposed = true;
    // Final word: the leg is down (MEE-162 review). dispose() nulls the
    // worker's onmessage below, so an in-flight close would be swallowed and
    // the status dot would keep its last value — green through a whole
    // primary-reconnect rebuild, or forever on a total network loss where
    // the them close never gets processed. Fires even if the leg never
    // carried audio: "down" is true either way, and the consumer resets its
    // state on a new session.
    this.status(false);
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const w = this.worker;
    if (w) {
      w.onmessage = null;
      try {
        w.postMessage({ type: "close" });
      } catch {
        /* already gone */
      }
      this.worker = null;
    }
  }
}
