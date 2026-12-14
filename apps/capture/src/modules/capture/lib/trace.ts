// apps/capture/src/modules/capture/lib/trace.ts
/** Per-session diagnostic trace for a live Capture session.
 *
 * One JSONL file per session under `arvid-capture/logs/` — deliberately SEPARATE
 * from the per-event folder (`arvid-capture/events/<session>/`) so the whole
 * diagnostic trail (sidecar status, relay lifecycle, app events) lives in one
 * place the user can grab and send, without digging into each event folder.
 *
 * Append-only; writes are serialized through a promise chain so concurrent
 * `log()` calls can never interleave a half-written line. Best-effort: a failed
 * write is swallowed (diagnostics must never break a live capture). */
import { mkdir, writeTextFile, BaseDirectory } from "@tauri-apps/plugin-fs";
import { LOGS_DIR } from "@/modules/capture/storage";

export const TRACE_ROOT = LOGS_DIR;
const DOC = { baseDir: BaseDirectory.Document } as const;

export interface TraceWriter {
  /** Append one timestamped event line. */
  log(type: string, data?: unknown): Promise<void>;
  /** Write the closing line. NOT the session end: this fires when the next
   *  session opens or the app unmounts, which can be long after the meeting
   *  finished — the 2026-08-11 trace stamped it 84 minutes late. The session's
   *  real end is the `relay_state: disconnected` line. */
  close(): Promise<void>;
  /** Stop the periodic heartbeat, leaving the writer usable for event-driven
   *  lines. Idempotent, and safe after close().
   *
   *  Called when the session ends. The heartbeat exists to timestamp a death
   *  DURING a meeting, but the writer deliberately outlives the meeting —
   *  post-meeting sync still writes here — so without this an idle app appends
   *  a line every minute indefinitely. Observed on 0.0.40: ticks kept arriving
   *  at 60/120/180 after the session was over. */
  stopHeartbeat(): void;
  /** Resolves once `logs/` exists and `session_start` is on disk. Tests await
   *  this; production callers do not need to. */
  ready: Promise<void>;
}

/** Open (create) the per-session trace file `logs/<sessionName>.jsonl` and write
 *  the opening `session_start` line. `now` is injectable for tests.
 *
 *  SYNCHRONOUS by design (MEE-122). The caller assigns the writer and starts
 *  logging in the same tick, which is what stops the session's first relay
 *  transition being lost: while this was `async`, `App.tsx`'s `traceRef` stayed
 *  null through the commit that moves the session into `connecting`, so that
 *  line — the most diagnostic one there is — was dropped from every session. */
export function openTrace(
  sessionName: string,
  now: () => Date = () => new Date(),
  heartbeatMs = 60_000,
): TraceWriter {
  const file = `${TRACE_ROOT}/${sessionName}.jsonl`;
  const openedAt = now().getTime();
  // Swallowed writes are COUNTED, not merely ignored: without this a full disk
  // reads exactly like a quiet meeting (MEE-122 finding 4).
  let dropped = 0;

  // Serialize appends: each write waits for the previous one, so lines never
  // interleave. Errors are swallowed so a disk hiccup can't break capture.
  //
  // The queue STARTS with the mkdir rather than awaiting it, so a log() issued
  // before the directory exists is held behind it instead of racing it. A
  // failed mkdir is swallowed like any other write error — the appends queued
  // behind it still get their chance.
  let queue: Promise<void> = mkdir(TRACE_ROOT, { ...DOC, recursive: true })
    .then(() => {})
    .catch(() => { dropped += 1; });

  const append = (obj: Record<string, unknown>): Promise<void> => {
    const line = JSON.stringify(obj) + "\n";
    queue = queue
      .then(() => writeTextFile(file, line, { ...DOC, append: true }))
      .catch(() => { dropped += 1; });
    return queue;
  };

  const log = (type: string, data?: unknown): Promise<void> =>
    append(data === undefined
      ? { t: now().toISOString(), type }
      : { t: now().toISOString(), type, data });

  // Timestamps a death DURING a meeting. Without it, an app that froze at
  // minute 2 of a quiet 15-minute session is indistinguishable from one that
  // simply had nothing to report, and the client timeline cannot be lined up
  // against the gateway's liveness window — which is what made 2026-08-12
  // diagnosable. Bounded by stopHeartbeat() at session end.
  let timer: ReturnType<typeof setInterval> | null = setInterval(() => {
    const upSeconds = Math.round((now().getTime() - openedAt) / 1000);
    void log("heartbeat", dropped > 0 ? { upSeconds, droppedLines: dropped } : { upSeconds });
  }, heartbeatMs);
  const stopHeartbeat = () => {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  };

  const ready = log("session_start", { sessionName });
  return {
    log,
    // droppedLines rides the closing line too: a meeting shorter than one
    // heartbeat interval never ticks, so this is the only place a swallowed
    // write could otherwise be reported. Best-effort by nature — if the disk
    // is the problem, this line can be lost as well.
    close: () => {
      stopHeartbeat();
      return log("trace_closed", dropped > 0 ? { droppedLines: dropped } : undefined);
    },
    stopHeartbeat,
    ready,
  };
}

/** The app-level trace's file stem: `app_<YYYY-MM-DD>`, the LAUNCH date in
 *  local time (like eventFolderName). A session file is always
 *  `<slug>_<YYYY-MM-DD>_<HHMMSS>` — the six-digit time suffix is unconditional
 *  — so this shape can never collide with one, whatever the slug. */
export function appTraceName(at: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `app_${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** Open the APP-level trace, `logs/app_<date>.jsonl`: the writer that exists
 *  from mount, for what happens OUTSIDE a meeting (MEE-224). The session
 *  writer opens at Start, but the launch sweep fires 3 s after mount — so its
 *  `sync_disabled` line, the one that explains an upload outage, was written
 *  into nothing and every session log read as "sync never ran".
 *
 *  The same writer as a session's, minus the heartbeat: that exists to
 *  timestamp a death DURING a meeting, and a writer that lives for the whole
 *  app run would otherwise tick once a minute for days. Append-only like the
 *  rest, so one file collects every launch of the day, each delimited by its
 *  own `session_start`. */
export function openAppTrace(now: () => Date = () => new Date()): TraceWriter {
  const tw = openTrace(appTraceName(now()), now);
  tw.stopHeartbeat();
  return tw;
}
