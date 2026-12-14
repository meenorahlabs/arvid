// Wire types between the relay Web Worker and the main thread.
// Single source of truth — imported by both worker and hook.

/** Diagnostic envelopes the server sends on the audio-in WebSocket (text frames). */
export type ServerDiag =
  | { type: "session"; state: "connected" | "ready" | "ending" }
  | { type: "error"; message: string }
  | { type: "warning"; message: string }
  | {
      type: "auto_end_warning";
      reason: "idle" | "max_duration";
      seconds_remaining: number;
    };

/** Messages main → worker. */
export type ToWorker =
  | {
      type: "init";
      wsUrl: string;
      customerToken: string;
      pcmPort: MessagePort;
    }
  | { type: "mute"; muted: boolean }
  | { type: "close" };

/** Messages worker → main. */
export type FromWorker =
  | { type: "open" }
  | { type: "session"; state: "connected" | "ready" | "ending" }
  | { type: "first-audio"; at: number }
  | { type: "server-error"; message: string }
  | { type: "server-warning"; message: string }
  | {
      type: "auto-end-warning";
      reason: "idle" | "max_duration";
      secondsRemaining: number;
    }
  | {
      type: "close";
      code: number;
      reason: string;
      wasClean: boolean;
      /** False when the socket closed before it ever opened — a fatal
       *  initial-connect failure (bad token / URL / event not in relay mode). */
      wasOpened: boolean;
    };

/** Messages from the AudioWorklet processor to the main-thread AudioWorkletNode. */
export type FromWorklet = { type: "meter"; peak: number };
