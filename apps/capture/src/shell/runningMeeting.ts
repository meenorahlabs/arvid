// Telling Rust which meeting runs: the webview's half. The shell calls `set`
// once when it starts watching, at each change of the bus's current meeting and
// every minute while a meeting is set. Rust writes the running-meeting file from
// each call and has no timer of its own, so a window that is gone stops the
// renewals and the file goes stale. No Tauri here: the caller passes `set`.
import type { MeetingService } from "./contract";

export const RUNNING_MEETING_COMMAND = "running_meeting_set";
export const RENEW_MS = 60_000;

export type RunningArgs = { meeting: { meetingId: string; startedAt: string } | null };

/** Calls `set` at once and at each change of the current meeting, and every
 *  `RENEW_MS` while one is set (one timer at most). One call is in flight at a
 *  time: when `set` returns a promise, a call that falls due before it settles
 *  is remembered once and sent when it has settled (resolved or refused), with
 *  the meeting as it is then, so the end of a meeting is the last call sent. A
 *  `set` that throws or returns nothing leaves nothing in flight; a refusal is
 *  dropped. Returns one function that stops it all. */
export function watchRunningMeeting(
  meeting: MeetingService,
  set: (args: RunningArgs) => Promise<unknown> | void,
): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;
  let remembered = false;
  let stopped = false;
  const stopTimer = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const send = () => {
    const ref = meeting.getCurrent();
    try {
      const result = set({ meeting: ref === null ? null : { meetingId: ref.folderName, startedAt: ref.startedAt } });
      if (result && typeof result.then === "function") {
        inFlight = true;
        result.then(settled, settled);
      }
    } catch {
      // Rust logs; the next call tries again.
    }
  };
  const settled = () => {
    inFlight = false;
    const again = remembered && !stopped;
    remembered = false;
    if (again) send();
  };
  const call = () => {
    if (stopped) return;
    if (inFlight) remembered = true;
    else send();
  };
  const apply = () => {
    stopTimer();
    call();
    if (meeting.getCurrent() !== null) timer = setInterval(call, RENEW_MS);
  };
  apply();
  const off = meeting.subscribeCurrent(apply);
  return () => {
    stopped = true;
    remembered = false;
    off();
    stopTimer();
  };
}
