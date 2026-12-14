// The one fake of what the app and the platform say to each other about an added sound file. Its answers are the examples
// that the app and the platform both hold (file-wire-examples.json), with the event's own values in them, and a request
// whose keys are not the example's is refused. It keeps what the platform would keep (events, what was paid) and is strict:
// another server, a call without the key or an unknown address is an error, not an answer.
import examples from "./file-wire-examples.json";

export type Step = "offer" | "create" | "put" | "describe" | "go" | "state" | "end" | "text" | "summary" | "saved";
/** network: no answer and nothing done; lost: done, and the answer is lost; hang: never an answer; a number: that status. */
export type Fault = "network" | "lost" | "hang" | number;
interface Answer { status: number; headers?: Record<string, string>; optional?: string[]; body?: unknown; lines?: unknown[]; text?: string }
interface Call { method: string; path: string; goes_to: string; request_optional?: string[]; requests: Record<string, unknown>; answers: Record<string, Answer> }

export const CALLS = examples.calls as unknown as Record<Step, Call>;
export const ROUTER = examples.router as unknown as Record<string, Answer>;
const MADE = examples.calls.create.answers.made.body;
export const SERVER = "https://gw.example.test";
export const KEY = "arvid_ck_key-marker";
export const ADDRESS_MARKER = new URL(MADE.file.put_url).search.slice(1);
export const MODEL_MARKER = examples.calls.describe.answers.described.body.model;
export const SUMMARY = examples.calls.summary.answers.summary.text;

export interface FileEvent {
  id: string; url: string; at: number; state: "working" | "done" | "failed"; put: boolean; go: boolean; asks: number; saved: boolean;
  /** What the state says once it has ended. */
  said?: Record<string, unknown>;
  /** Given up with DELETE: its place is free, and the state says so after this many more questions. */
  ending: number;
  body: { name: string; source_lang: string; credits?: string; file: { kind: string; bytes: number; seconds: number | null; photos: number } };
}

const never = <T,>() => new Promise<T>(() => {});
/** The code of the summary's file name for a sent language: `nb` is `no`. */
const spokenForm = (code: string) => (examples.spoken as Record<string, string>)[code];
const keysOf = (v: unknown, at = ""): string[] =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? Object.entries(v).flatMap(([k, x]) => [at + k, ...keysOf(x, `${at}${k}.`)]) : [];

const kindOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v === "object" ? "object" : typeof v === "string" ? "text" : typeof v);
const kindsOf = (v: unknown, at = ""): Array<[string, string]> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? Object.entries(v).flatMap(([k, x]) => [[at + k, kindOf(x)] as [string, string], ...kindsOf(x, `${at}${k}.`)]) : [];

/** What a request has too much or too little of against its call's examples, or a value of another kind; null when nothing. */
export function offTheWire(step: Step, body: unknown): string | null {
  const { requests, request_optional: may = [] } = CALLS[step];
  const bodies = Object.values(requests).filter((r) => r !== null);
  if (bodies.length === 0) return body === undefined ? null : `${step}: takes no body`;
  if (typeof body !== "string") return `${step}: needs a body`;
  const sent = keysOf(JSON.parse(body));
  const all = [...new Set(bodies.flatMap((r) => keysOf(r)))];
  const odd = [...sent.filter((k) => !all.includes(k)), ...all.filter((k) => !sent.includes(k) && !may.includes(k))];
  if (odd.length === 0) {
    const kinds = bodies.flatMap((r) => kindsOf(r));
    odd.push(...kindsOf(JSON.parse(body)).filter(([k, kind]) => !kinds.some(([k2, kind2]) => k2 === k && kind2 === kind)).map(([k]) => k));
  }
  return odd.length > 0 ? `${step}: ${odd.join(", ")}` : null;
}

/** The example answer with this status; on the way to the account's server the router may have given it. */
const withStatus = (step: Step, status: number): Answer =>
  [...Object.values(CALLS[step].answers), ...(CALLS[step].goes_to === "server" ? Object.values(ROUTER) : [])].find((a) => a.status === status) ?? { status };

const ROUTES = (Object.keys(CALLS) as Step[]).filter((step) => step !== "put").map((step) => {
  const path = CALLS[step].path.replaceAll(".", "\\.").replace("{id}", "([^/]+)").replace("{source_lang}", "([^/]+)");
  return { step, at: new RegExp(`^${CALLS[step].method} ${path}$`) };
});

export class FilePlatform {
  events: FileEvent[] = [];
  log: Step[] = [];
  /** Requests that are not the wire's: each test's end looks here. */
  refused: string[] = [];
  /** What the account paid: one entry per file, one per described photo. */
  paid: Array<{ what: "file" | "photo"; event: string; credits: number }> = [];
  creates: Array<Record<string, unknown>> = [];
  gos: unknown[] = [];
  described: Array<{ event: string; image: string; context: unknown }> = [];
  faults: Partial<Record<Step, Fault[]>> = {};
  offer: unknown = CALLS.offer.answers.offered.body;
  /** Answers the next creates with these examples instead, the router's among them. */
  refuse: string[] = [];
  /** How a file ends, after `asksToEnd` questions that follow "go": an example of the state's, or a body of the test's own. */
  outcome: string | Record<string, unknown> = "done";
  asksToEnd = 2;
  measured = 2880;
  rows: unknown[] = CALLS.text.answers.lines.lines!;
  summary: string | null = SUMMARY;
  /** Seconds from the first create to "go". The create's answer says what is left; a file without "go" then has failed. */
  goS: number | undefined = MADE.file.go_s;   // undefined: not in the answer
  /** How long each PUT was allowed to take. */
  limits: number[] = [];
  /** Leaves out every key that may be absent from an answer. */
  bare = false;
  /** A server that does not know files: the create makes a live meeting. */
  old = false;
  /** Called before a step is done and after it, before its answer is on its way. */
  onStep: (step: Step, when: "before" | "after") => void | Promise<void> = () => {};

  count = (step: Step) => this.log.filter((s) => s === step).length;
  paidFor = (what: "file" | "photo") => this.paid.filter((p) => p.what === what);
  /** The files that hold the account's one place. */
  holding = () => this.events.filter((e) => e.state === "working" && e.ending === 0).length;

  /** An example as it comes over the line, with `own` in the place of its values. */
  private say(a: Answer, own: Record<string, unknown> = {}): Response {
    if (a.lines) return new Response(this.rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n", { status: a.status });
    if (a.text !== undefined) return new Response(this.summary, { status: a.status });
    const body = a.body ? structuredClone({ ...(a.body as Record<string, any>), ...own }) : null;
    for (const path of this.bare && body ? (a.optional ?? []) : []) {
      const [last, ...above] = path.split(".").reverse();
      delete above.reverse().reduce((o, k) => o[k], body as Record<string, any>)[last];
    }
    return new Response(body && JSON.stringify(body), { status: a.status, headers: { ...a.headers, "content-type": "application/json" } });
  }

  private async act<T>(step: Step, work: () => T, status: (n: number) => T): Promise<T> {
    this.log.push(step);
    await this.onStep(step, "before");
    const fault = this.faults[step]?.shift();
    if (fault === "hang") return never<T>();
    if (fault === "network") throw new TypeError(`could not load ${SERVER} ${KEY}`);
    if (typeof fault === "number") return status(fault);
    const out = work();
    await this.onStep(step, "after");
    if (fault === "lost") throw new TypeError("the connection was lost");
    return out;
  }

  fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin !== SERVER) throw new Error(`another server: ${url.origin}`);
    if (new Headers(init.headers).get("authorization") !== `Bearer ${KEY}`) throw new Error("a call without the account's key");
    const at = `${init.method ?? "GET"} ${url.pathname}`;
    const route = ROUTES.find((r) => r.at.test(at));
    const odd = route ? offTheWire(route.step, init.body ?? undefined) : `no such call: ${at}`;
    if (!route || odd) { this.refused.push(odd!); throw new Error(odd!); }
    const [, id, lang] = route.at.exec(at)!;
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    return this.act(route.step, () => this.answer(route.step, id, lang, body), (n) => this.say(withStatus(route.step, n)));
  };

  private answer(step: Step, id: string, lang: string, body: Record<string, unknown>): Response {
    const { answers } = CALLS[step];
    for (const e of this.events) if (e.state === "working" && !e.go && this.left(e) <= 0) this.ends(e, "failed");
    if (step === "offer") return new Response(JSON.stringify(this.offer));
    if (step === "create") return this.create(body);
    if (step === "go") this.gos.push(body);
    const e = this.events.find((x) => x.id === id);
    const gone = this.say(withStatus(step, 404));
    if (!e) return gone;
    const open = e.state === "working" && e.ending === 0;
    const kept = e.state === "done" && !e.saved;
    switch (step) {
      case "end":
        if (!open) return gone;
        if (e.go) return this.say(answers.file_working);
        e.ending = 3;
        return this.say(answers.ended, { id });
      case "describe": return open && !e.go ? this.describe(e, body) : gone;
      case "go":
        if (!open) return gone;
        if (!e.put) return this.say(answers.file_missing);
        e.go = true;
        return this.say(answers.working);
      case "state": return this.stateOf(e);
      case "text": return kept ? this.say(answers.lines) : gone;
      case "summary": return kept && this.summary !== null && lang === spokenForm(e.body.source_lang) ? this.say(answers.summary) : gone;
      default:
        if (e.state === "working") return this.say(answers.not_ended);
        e.saved = true;
        return this.say(answers.emptied);
    }
  }

  private create(body: Record<string, unknown>): Response {
    this.creates.push(body);
    const { answers } = CALLS.create;
    const refuse = this.refuse.shift();
    if (refuse) return this.say(answers[refuse] ?? ROUTER[refuse]);
    const asked = body as FileEvent["body"];
    const key = (b: FileEvent["body"]) => JSON.stringify([b.file.kind, b.file.bytes, b.file.seconds, b.source_lang]);
    // The same create again before "go" is the same event: the app did not get the first answer.
    const same = this.events.find((e) => e.state === "working" && !e.go && e.ending === 0 && key(e.body) === key(asked));
    if (!same && this.holding() > 0) return this.say(answers.file_busy);
    const id = same?.id ?? `m-${String(this.events.length + 1).padStart(32, "0")}`;
    const url = MADE.file.put_url.replace(examples.id, id);
    const e: FileEvent = same ?? { id, url, at: Date.now(), state: "working", put: false, go: false, asks: 0, saved: false, ending: 0, body: asked };
    if (!same) this.events.push(e);
    const own = { id, source_lang: spokenForm(asked.source_lang) };
    if (this.old) return this.say(answers.older_server, own);
    const go_s = this.goS === undefined ? undefined : this.left(e);
    return this.say(answers.made, { ...own, file: { ...MADE.file, put_url: url, headers: { "Content-Length": String(asked.file.bytes) }, go_s } });
  }

  private left = (e: FileEvent) => (this.goS ?? MADE.file.go_s) - Math.floor((Date.now() - e.at) / 1000);

  private describe(e: FileEvent, body: Record<string, unknown>): Response {
    this.described.push({ event: e.id, image: String(body.image), context: body.context });
    this.paid.push({ what: "photo", event: e.id, credits: 10 });
    return this.say(CALLS.describe.answers.described, { description: `Text of ${String(body.image)}` });
  }

  private ends(e: FileEvent, how: string | Record<string, unknown>): void {
    e.said = typeof how === "string" ? (CALLS.state.answers[how].body as Record<string, unknown>) : how;
    e.state = e.said.state as "done" | "failed";
  }

  private stateOf(e: FileEvent): Response {
    if (e.ending > 0 && --e.ending === 0) this.ends(e, "failed");
    if (e.state === "working" && e.go && ++e.asks >= this.asksToEnd) {
      this.ends(e, this.outcome);
      if (e.said?.state === "done") this.paid.push({ what: "file", event: e.id, credits: 7 * Math.ceil(this.measured / 60) });
    }
    return this.say(CALLS.state.answers.working, e.said);
  }

  /** The storage's side of the one PUT, as Rust answers it: nothing, or a word. */
  put = (a: { folder: string; url: string; headers: Record<string, string>; bytes: number; limitS: number }, onSent: (percent: number) => void): Promise<void> =>
    this.act("put", () => {
      this.limits.push(a.limitS);
      onSent(40);
      const e = this.events.find((x) => a.url === x.url);
      if (!e || e.state !== "working" || a.bytes !== e.body.file.bytes || a.headers["Content-Length"] !== String(a.bytes)) throw `refused ${CALLS.put.answers.refused.status}`;
      e.put = true;
    }, (n) => { throw `refused ${n}`; }).catch((why: unknown) => { throw typeof why === "string" ? why : "network"; });

  /** The platform's own limit for a file that got no "go". */
  expire(): void { for (const e of this.events) if (e.state === "working" && !e.go) this.ends(e, "failed"); }
}
