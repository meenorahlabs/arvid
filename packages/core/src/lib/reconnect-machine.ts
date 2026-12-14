// Pure connection state machine for the relay broadcaster. No I/O — it maps
// (state, event) → (nextState, effects). The hook executes the effects against
// the real Worker / AudioContext / timers. See
// docs/superpowers/specs/2026-05-29-broadcast-reconnect-design.md.

export type Phase =
  | "disconnected"
  | "connecting"
  | "live"
  | "reconnecting"
  | "interrupted";

/** Max reconnect attempts per drop before giving up to `interrupted`. */
export const MAX_ATTEMPTS = 5;

/**
 * Wall-clock bound on `connecting`, in ms. A start that has not reached `ready`
 * within this window is abandoned with a visible error.
 *
 * Nothing on the start path is individually bounded — not the create-event
 * fetch, not either `addModule`, not `getUserMedia` — and on 2026-08-12 one of
 * them hung for 14m38s, silently consuming a whole meeting (MEE-120). Bounding
 * the *phase* rather than any one await is deliberate: it is culprit-agnostic.
 *
 * Budget: a healthy start is ~2.8s end to end, but create-event alone took ~10s
 * against a cold backend in that incident, so this must clear a cold wake. It
 * only has to beat fourteen minutes.
 *
 * Caveat: this bound assumes a genuinely hung await. If the start is instead
 * blocked by a stalled webview runtime (occlusion throttling or App Nap),
 * `setTimeout` is stalled with it, so the watchdog fires on resume rather than
 * at 45 seconds — converting the zombie tail into an explicit error without
 * bounding wall-clock during the meeting.
 */
export const START_TIMEOUT_MS = 45_000;

export interface MachineState {
  phase: Phase;
  /** 0-based index of the in-flight / next reconnect attempt. Reset on `ready`. */
  attempt: number;
  /** True once the session has reached `live`. Gates reconnect-on-drop. */
  hasBeenLive: boolean;
}

export const INITIAL_STATE: MachineState = {
  phase: "disconnected",
  attempt: 0,
  hasBeenLive: false,
};

export type MachineEvent =
  | { type: "userStart" } // user clicked Start; async setup begins
  | { type: "transportReady" } // event + audio ready → open the WS
  | { type: "ready" } // server signalled session ready → live
  | { type: "close"; wasClean: boolean; wasOpened: boolean }
  | { type: "retryTimer" } // backoff elapsed → run the next attempt
  | { type: "userStop" } // Stop / End broadcast
  | { type: "userRetry" } // Retry from interrupted
  | { type: "startTimeout" }; // start watchdog elapsed → abandon the start

export type Effect =
  | { type: "connectTransport" } // spawn worker+channel, attach worklet, open WS
  | { type: "acquireAudio" } // re-acquire mic/file + rebuild ctx/node (Retry only)
  | { type: "scheduleRetry"; delayMs: number }
  | { type: "disposeTransport" } // close/null the worker + channel
  | { type: "disposeAudio" } // stop mic/file, disconnect node, close ctx
  | { type: "endEvent" } // DELETE the server event
  | { type: "armStartWatchdog"; delayMs: number } // bound time spent in `connecting`
  | { type: "clearStartWatchdog" } // left `connecting` → disarm
  | { type: "reportStartTimeout" }; // surface the abandoned start to the user

export interface Transition {
  state: MachineState;
  effects: Effect[];
}

/** Backoff delay (ms) before the attempt at `index`. Index 0 is immediate. */
export function backoffMs(index: number): number {
  if (index <= 0) return 0;
  return 500 * 2 ** (index - 1);
}

export function reduce(state: MachineState, event: MachineEvent): Transition {
  switch (event.type) {
    case "userStart":
      return {
        state: { phase: "connecting", attempt: 0, hasBeenLive: false },
        effects: [{ type: "armStartWatchdog", delayMs: START_TIMEOUT_MS }],
      };

    case "transportReady":
      if (state.phase !== "connecting") return { state, effects: [] };
      // Deliberately does NOT clear the watchdog: this stays in `connecting`,
      // and the WS-connect + session-ready handshake that follows is itself
      // unbounded. Disarming here would reopen the hole this machine closes.
      return { state, effects: [{ type: "connectTransport" }] };

    case "ready":
      return {
        state: { phase: "live", attempt: 0, hasBeenLive: true },
        effects: [{ type: "clearStartWatchdog" }],
      };

    case "startTimeout": {
      // Phase guard: a timer that outlived its session must never tear down a
      // later one. Combined with arm-always-replaces in the hook, a missed
      // `clearStartWatchdog` degrades to a harmless no-op rather than a
      // spurious teardown.
      if (state.phase !== "connecting") return { state, effects: [] };
      return {
        state: { ...INITIAL_STATE },
        effects: [
          { type: "reportStartTimeout" },
          { type: "disposeTransport" },
          { type: "disposeAudio" },
          { type: "endEvent" },
        ],
      };
    }

    case "userStop":
      return {
        state: { ...INITIAL_STATE },
        effects: [
          { type: "clearStartWatchdog" },
          { type: "disposeTransport" },
          { type: "disposeAudio" },
          { type: "endEvent" },
        ],
      };

    case "close": {
      // Clean close: user stop already drove the teardown → terminal no-op.
      if (event.wasClean) {
        return {
          state: { ...state, phase: "disconnected" },
          effects: [{ type: "clearStartWatchdog" }],
        };
      }
      // Unclean before ever reaching live → fatal initial-connect failure.
      // `hasBeenLive` (set on `ready`) is the authoritative live-gate here, NOT
      // the close event's `wasOpened`: a socket that opened but never reached
      // `ready` (session-ready handshake failed) is still a fatal first failure.
      // `wasOpened` rides along on the worker's close message for diagnostics only.
      if (!state.hasBeenLive) {
        return {
          state: { ...INITIAL_STATE },
          effects: [
            { type: "clearStartWatchdog" },
            { type: "disposeTransport" },
            { type: "disposeAudio" },
            { type: "endEvent" },
          ],
        };
      }
      // Unclean after having been live → enter/continue reconnect.
      // From `live` this is the first drop (next attempt index 0);
      // from `reconnecting` the in-flight attempt failed → advance.
      // These two branches clear the watchdog because `userRetry` re-enters
      // `connecting` with hasBeenLive already true — so they ARE reachable
      // with a watchdog armed.
      const nextIndex = state.phase === "reconnecting" ? state.attempt + 1 : 0;
      // MAX_ATTEMPTS is a count: give up once the next index reaches it.
      if (nextIndex >= MAX_ATTEMPTS) {
        return {
          state: { phase: "interrupted", attempt: nextIndex, hasBeenLive: true },
          effects: [
            { type: "clearStartWatchdog" },
            { type: "disposeTransport" },
            { type: "disposeAudio" },
          ],
        };
      }
      return {
        state: { phase: "reconnecting", attempt: nextIndex, hasBeenLive: true },
        effects: [
          { type: "clearStartWatchdog" },
          { type: "disposeTransport" },
          { type: "scheduleRetry", delayMs: backoffMs(nextIndex) },
        ],
      };
    }

    case "retryTimer":
      if (state.phase !== "reconnecting") return { state, effects: [] };
      return { state, effects: [{ type: "connectTransport" }] };

    case "userRetry":
      if (state.phase !== "interrupted") return { state, effects: [] };
      // Arm FIRST: runEffects awaits `acquireAudio`, which re-runs the same
      // unbounded addModule + acquireSource chain. An arm placed after it would
      // be delayed by exactly the hang being bounded.
      return {
        state: { phase: "connecting", attempt: 0, hasBeenLive: true },
        effects: [
          { type: "armStartWatchdog", delayMs: START_TIMEOUT_MS },
          { type: "acquireAudio" },
          { type: "connectTransport" },
        ],
      };
  }
}
