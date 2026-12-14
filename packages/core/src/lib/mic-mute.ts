// MEE-227: accounting for the microphone track's `muted` flag.
//
// `MediaStreamTrack.muted` means the SOURCE stopped supplying audio — the OS
// took the device, a Bluetooth profile switched, an input was unplugged. It
// has nothing to do with the user's mute button, and `readyState` stays
// "live" throughout: the track keeps feeding the audio graph, with zeros. So
// every downstream health signal stays green while the recording is silence.
//
// Pure transitions, applied by useRelayConnection through functional
// setState. Both are idempotent (a duplicate event returns the same object),
// so a doubled UA event or a StrictMode replay can neither restart an episode
// nor count one twice. Times are `Date.now()` epoch ms — wall clock, the
// same clock meeting.json's endedAt/durationSeconds use.

export interface MicMuteState {
  /** The UA currently reports the mic source as not supplying audio. */
  muted: boolean;
  /** Muted ms from episodes already closed (an unmute, or the track's release). */
  closedMs: number;
  /** When the open episode began, or null when none is open. */
  since: number | null;
}

export const MIC_MUTE_IDLE: MicMuteState = { muted: false, closedMs: 0, since: null };

/** The UA fired `mute` (or the track was muted when acquired). */
export function micMuteOpen(s: MicMuteState, now: number): MicMuteState {
  if (s.since !== null) return s;
  return { muted: true, closedMs: s.closedMs, since: now };
}

/** The UA fired `unmute`, or the track is being released. */
export function micMuteClose(s: MicMuteState, now: number): MicMuteState {
  if (s.since === null) return s;
  return { muted: false, closedMs: s.closedMs + Math.max(0, now - s.since), since: null };
}

/** Total muted ms as of `now` — closed episodes plus the one still open.
 *  Read this, not `closedMs`, wherever a total is recorded: on an auto-ended
 *  meeting the rollup fires while the mic is still acquired, so the current
 *  episode has not been closed yet. */
export function micMutedMs(s: MicMuteState, now: number): number {
  return s.closedMs + (s.since !== null ? Math.max(0, now - s.since) : 0);
}
