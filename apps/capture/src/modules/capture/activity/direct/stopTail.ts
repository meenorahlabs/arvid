// What happens after the Stop click, in the open build's meeting.
//
//   Flush  (state still `live`, so the transcript saver keeps writing): the
//          audio has already been stopped by the caller. The sender's call in
//          flight is waited for (0.5 s at most), then `ai_live_stop` (2 s at
//          most; Rust's own bound is 1.5 s), then a 0.1 s settle for the events
//          of the last flush to reach the webview, then the listener goes.
//          2.6 s at the worst.
//   Tail   (state `disconnected`; the session's rollup fires 20 s after this
//          unless event_end came): stream_ended, `ai_summarize` (15 s at most),
//          the summary, 0.25 s so the summary file's write is under way before
//          event_end can release a waiting quit, then event_end.
//          15.25 s at the worst, which leaves 4.75 s under the rollup.
//
// A new meeting (a reset of the bus) ends this tail silently: its frames and
// its summary are dropped. Nothing here is traced that is a word, a reason or
// an error text.
import { langName } from "./langName";
import type { LocalBus } from "./localBus";
import type { createParcelSender } from "./audioGraph";

/** A summary that has not answered by now is given up; event_end follows. */
export const SUMMARY_CAP_MS = 15_000;
/** The transcriber's own stop takes 1.5 s at most; this is the same bound in JS. */
export const LIVE_STOP_CAP_MS = 2_000;
/** The call in flight when the audio stops is waited for this long. */
export const SENDER_DRAIN_CAP_MS = 500;
/** Lets the events of the last flush reach the webview after `ai_live_stop` answers. */
export const EVENT_SETTLE_MS = 100;
/** Before event_end, always: the summary file's and the recorders' last writes land before a waiting ⌘Q. */
export const SUMMARY_WRITE_GAP_MS = 250;

type Raced<T> = { kind: "ok"; value: T } | { kind: "timeout" } | { kind: "error" };

/** The first of the promise and the timer. A late answer is not delivered. */
export function race<T>(p: Promise<T>, ms: number): Promise<Raced<T>> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: Raced<T>) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => finish({ kind: "timeout" }), ms);
    p.then((value) => finish({ kind: "ok", value }), () => finish({ kind: "error" }));
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface StopTail {
  invoke: (cmd: string, args?: unknown) => Promise<unknown>;
  bus: LocalBus;
  trace: (type: string, data?: unknown) => void;
  sender: ReturnType<typeof createParcelSender>;
  unlisten: () => void;
  /** The meeting's language code; the summary file is named from it. */
  lang: string;
  /** Called between the flush and the tail: the state becomes `disconnected`. */
  onFlushed: () => void;
}

export async function runStopTail(c: StopTail): Promise<void> {
  const { bus, trace } = c;
  const gen = bus.generation();
  const current = () => bus.generation() === gen;
  // A trace line of a tail that a new meeting has overtaken would land in the new meeting's trace.
  const traceSummary = (data: Record<string, unknown>) => { if (current()) trace("summary", data); };
  try {
    const drained = await race(c.sender.idle(), SENDER_DRAIN_CAP_MS);
    if (drained.kind !== "ok") trace("stop_step", { step: "audio_drain", at: "timeout" });
    if (c.sender.failures() > 0) trace("audio_send", { at: "stop", failures: c.sender.failures() });
    const stopped = await race(c.invoke("ai_live_stop"), LIVE_STOP_CAP_MS);
    if (stopped.kind !== "ok") trace("stop_step", { step: "ai_live_stop", at: stopped.kind });
    await sleep(EVENT_SETTLE_MS);
    c.unlisten();
    c.onFlushed();

    bus.streamEnded();
    const lines = bus.finals();
    if (lines.length > 0) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          settled = true;
          traceSummary({ at: "error", reason: "timeout" });
          resolve();
        }, SUMMARY_CAP_MS);
        c.invoke("ai_summarize", { req: { lines, langName: langName(c.lang) } }).then(
          (text) => {
            // The tail has moved on: a late answer is dropped.
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (typeof text === "string" && text.trim() !== "") {
              if (current()) bus.summary(c.lang, text);
              traceSummary({ at: "ok", lines: lines.length });
            } else {
              traceSummary({ at: "error", reason: "empty" });
            }
            resolve();
          },
          () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            traceSummary({ at: "error", reason: "failed" });
            resolve();
          },
        );
      });
    }
    await sleep(SUMMARY_WRITE_GAP_MS);
  } catch {
    trace("stop_step", { step: "tail", at: "error" });
  } finally {
    if (current()) bus.eventEnd();
  }
}
