// Web Worker for the relay-mode broadcaster.
//
// Holds the WebSocket to the meeting server's /api/audio-in/<event_id>
// endpoint. Receives binary PCM frames from the AudioWorklet via a
// transferred MessagePort and forwards them as binary WS frames.
//
// Server-to-client direction: parses text JSON diagnostics
// ({type:"session",state:...} / {type:"error"} / {type:"warning"})
// and forwards them as structured messages to the main thread.
//
// Critically: gates PCM send on receipt of {state:"ready"} — frames
// sent before "ready" would be discarded by the server.

import type { ServerDiag, ToWorker } from "./relay-protocol";

let ws: WebSocket | null = null;
let pcmPort: MessagePort | null = null;
let muted = false;
let isReady = false;
let firstAudioSent = false;
let wasOpened = false;

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "init":
      handleInit(msg);
      break;
    case "mute":
      muted = !!msg.muted;
      break;
    case "close":
      handleClose();
      break;
  }
};

function handleInit(msg: Extract<ToWorker, { type: "init" }>) {
  pcmPort = msg.pcmPort;
  pcmPort.onmessage = (e: MessageEvent<ArrayBuffer>) => handleAudio(e.data);

  // Subprotocol auth — same shape as audio-in-worker.js in the meeting server:
  //   ['presenter', 'presenter.<token>']
  // The server echoes 'presenter' as the chosen subprotocol; the
  // 'presenter.<token>' entry carries the credential.
  ws = new WebSocket(msg.wsUrl, ["presenter", `presenter.${msg.customerToken}`]);
  ws.binaryType = "arraybuffer";

  ws.onopen = () => {
    wasOpened = true;
    self.postMessage({ type: "open" });
  };

  ws.onmessage = (ev: MessageEvent) => {
    if (typeof ev.data === "string") {
      try {
        const diag = JSON.parse(ev.data) as ServerDiag;
        if (diag.type === "session") {
          if (diag.state === "ready") isReady = true;
          else if (diag.state === "ending") isReady = false;
          self.postMessage({ type: "session", state: diag.state });
        } else if (diag.type === "error") {
          self.postMessage({ type: "server-error", message: diag.message });
        } else if (diag.type === "warning") {
          self.postMessage({ type: "server-warning", message: diag.message });
        } else if (diag.type === "auto_end_warning") {
          self.postMessage({
            type: "auto-end-warning",
            reason: diag.reason,
            secondsRemaining: diag.seconds_remaining,
          });
        }
      } catch {
        // Unparseable diag — log and ignore. Don't kill the WS for this.
        console.warn("[relay-worker] unparseable diagnostic:", ev.data);
      }
    } else {
      // Server should never send binary on this channel. Log and ignore.
      console.warn("[relay-worker] unexpected binary from server");
    }
  };

  ws.onerror = () => {
    // Advisory only. A socket error is always followed by `onclose`, which is
    // the authoritative lifecycle signal. Do NOT post a teardown-worthy
    // message here — that would race ahead of `close` and tear the event down.
    console.warn("[relay-worker] socket error (awaiting close)");
  };

  ws.onclose = (e: CloseEvent) => {
    self.postMessage({
      type: "close",
      code: e.code,
      reason: e.reason,
      // Wire truth, straight from the CloseEvent. This used to be conflated
      // with `code === 1000`, which collapsed every deliberate non-1000 server
      // close (e.g. a 1008 policy rejection) into "unclean" and inverted the
      // retry decision downstream (MEE-159). Policy belongs to the consumers:
      // useRelayConnection derives the reconnect machine's "deliberate end"
      // flag from wasClean+code; SecondaryRelayStream keys on `code`.
      wasClean: e.wasClean,
      wasOpened,
    });
    cleanup();
    // Self-terminate. The hook spawns a fresh worker on reconnect.
    self.close();
  };
}

function handleAudio(buf: ArrayBuffer) {
  // NOTE for whoever wires a mute control up to this flag (nothing sends one
  // today): this early return sits BEFORE the first-audio post below, and
  // first-audio is the ONLY up-signal for the per-leg status dot (MEE-162)
  // and the MEE-159 backoff-streak reset. A socket that respawns while muted
  // would never emit first-audio — the dot latches red and the backoff
  // escalates on a healthy-but-muted leg. If mute ever becomes real, either
  // move this below the first-audio post or teach the dot about mute.
  if (muted) return;
  if (!isReady) return; // drop frames until server signals ready
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  if (!firstAudioSent) {
    firstAudioSent = true;
    self.postMessage({ type: "first-audio", at: performance.now() });
  }

  ws.send(buf);
}

function handleClose() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.close(1000, "user stop");
    } catch {
      // ignore — onclose will still fire
    }
  }
  // ws.onclose will handle the rest (postMessage close + cleanup).
}

function cleanup() {
  ws = null;
  pcmPort = null;
  isReady = false;
  firstAudioSent = false;
  wasOpened = false;
}
