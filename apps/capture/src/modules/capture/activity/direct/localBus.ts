// The open build's caption stream, made locally. The transcriber's events
// (`ai:live`: a side, a kind and a text) become the frames the relay's
// event stream carries, in the same JSON shapes, so the caption, save, panel
// and recap code reads them as it reads the relay's. No component here knows
// a vendor or a socket. Pure: no Tauri, no timers.
//
// What it keeps: the numbered finals (they are the summary's input), and every
// frame except interims, replayed to a subscriber that comes late (the
// relay's stream replays from its start on attach for the same reason).
//
// Nothing here is traced: a frame carries transcript text.

export type Leg = "you" | "them";

/** The `ai:live` payload. */
export interface LiveEvent {
  leg: Leg;
  kind: "interim" | "final" | "degraded" | "recovered" | "closed";
  text: string;
}

/** One kept final, shaped for `ai_summarize`. `speaker` is set in a two-party
 *  meeting only; the summary prompt labels YOU and THEM from it. */
export interface SummaryLine {
  ts: string;
  text: string;
  speaker?: Leg;
}

export type FrameHandler = (data: string) => void;

const KINDS: readonly string[] = ["interim", "final", "degraded", "recovered", "closed"];

/** An `ai:live` payload, if it has the transcriber's shape. */
export function asLiveEvent(p: unknown): LiveEvent | null {
  if (p === null || typeof p !== "object") return null;
  const { leg, kind, text } = p as { leg?: unknown; kind?: unknown; text?: unknown };
  if (leg !== "you" && leg !== "them") return null;
  if (typeof kind !== "string" || !KINDS.includes(kind)) return null;
  if (typeof text !== "string") return null;
  return { leg, kind: kind as LiveEvent["kind"], text };
}

const two = (n: number) => String(n).padStart(2, "0");
/** Clock time, the way the prompt and the server's lines show it. */
function clock(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

export function createLocalBus(now: () => number = Date.now) {
  const handlers = new Set<FrameHandler>();
  let dual = false;
  let generation = 0;
  let nextId = 1;
  let kept: string[] = [];
  let finals: SummaryLine[] = [];

  const send = (frame: Record<string, unknown>, keep: boolean) => {
    const data = JSON.stringify(frame);
    if (keep) kept.push(data);
    for (const h of Array.from(handlers)) h(data);
  };

  return {
    /** A new meeting: ids, finals and the replay start again, and the meeting
     *  counter moves on, so the tail of an earlier meeting can tell it is over.
     *  Subscribers stay. */
    reset(isDual: boolean): void {
      generation += 1;
      dual = isDual;
      nextId = 1;
      kept = [];
      finals = [];
    },

    push(ev: LiveEvent): void {
      const speaker = dual ? { speaker: ev.leg } : {};
      switch (ev.kind) {
        case "interim":
          send({ type: "transcript", text: ev.text, isFinal: false, ...speaker }, false);
          break;
        case "final": {
          const text = ev.text.trim();
          if (text === "") break;
          const ts = now();
          send({ type: "transcript", text: ev.text, isFinal: true, id: nextId++, ts, ...speaker }, true);
          finals.push({ ts: clock(ts), text, ...(dual ? { speaker: ev.leg } : {}) });
          break;
        }
        // A repeated degraded is an update of the reason, so it is sent again.
        // The frame never carries the reason: that is for the screen only.
        case "degraded":
          send({ type: "stt_degraded", speaker: ev.leg }, true);
          break;
        case "recovered":
          send({ type: "stt_recovered", speaker: ev.leg }, true);
          break;
        case "closed":
          break;
      }
    },

    streamEnded(): void { send({ type: "stream_ended" }, true); },
    summary(lang: string, text: string): void { send({ type: "summary", lang, text }, true); },
    eventEnd(): void { send({ type: "event_end" }, true); },

    /** Which meeting the bus is carrying; every reset is a new one. */
    generation(): number { return generation; },

    /** The finals so far, in order. */
    finals(): SummaryLine[] { return finals.slice(); },

    subscribe(handler: FrameHandler): () => void {
      for (const data of kept.slice()) handler(data);
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
  };
}

export type LocalBus = ReturnType<typeof createLocalBus>;

/** The one bus of the running meeting. The connection hook feeds it and the
 *  stream hook reads it; they meet here because the session hands them nothing
 *  to share. */
export const sessionBus: LocalBus = createLocalBus();
