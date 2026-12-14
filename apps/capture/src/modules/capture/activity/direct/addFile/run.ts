// One added file, from the mark to "saved". A new event is made only when the folder has no mark, or when the platform
// itself said that the marked event failed or is not there: a lost answer is never taken for "not made", so the file
// is paid once. Every call has a limit, and the run never rejects.
import { readFacts, readMark, replaceMark, soundIn, updateMeeting, type Mark } from "./details";
import { finishFile } from "./finish";
import { described } from "./photos";
import { abandon, follow, goAndFollow, photosThenGo, sendAll, type Ctx, type Event } from "./send";
import { createRefusal, NOT_PAID, readState, stopped, type Outcome } from "./states";
import { sleep, within, makeWire, type Deps } from "./wire";
import type { AddedState } from "@/shell/contract";

const MIN = 60_000;
const CREATE_TRIES = 3;
const SMALL_GO_S = 600;
const ASKS_AFTER_END = 20;

export interface RunOpts {
  ownCredits?: boolean;
  show: (state: AddedState) => void;
  /** The meeting's name, once read. */
  named: (name: string) => void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

interface Made { ev: Event; lang: string; profile: number; account: string; person: string | null }

/** The create's answer; `id` alone when it has no whole file, so the event can still be ended. */
function readMade(json: unknown, bytes: number): Made | { id: string | null } {
  if (!isObject(json)) return { id: null };
  const id = text(json.id);
  const file = json.file;
  const owner = isObject(json.owner) ? json.owner : {};
  const profile = json.profile_number;
  if (id === null || !isObject(file) || !isObject(file.headers)) return { id };
  const headers = Object.entries(file.headers);
  const lang = text(json.source_lang);
  const account = text(owner.account);
  if (!text(file.put_url) || !headers.every(([, v]) => typeof v === "string") || !Number.isInteger(file.go_s)) return { id };
  if (lang === null || account === null || typeof profile !== "number" || !Number.isInteger(profile) || profile < 1) return { id };
  return {
    ev: { id, putUrl: file.put_url as string, headers: Object.fromEntries(headers) as Record<string, string>, goS: file.go_s as number, bytes },
    lang, profile, account, person: text(owner.person),
  };
}

/** Ends an event the platform may still hold, and waits for its word that it is free. "free", or how it ended instead. */
async function release(c: Ctx, mark: Mark): Promise<"free" | Outcome> {
  const status = await abandon(c, mark.eventId);
  if (status === 200 || status === 404) {
    for (let i = 0; i < ASKS_AFTER_END; i += 1) {
      const s = readState(await c.wire.state(mark.eventId));
      if (s.is === "failed") await c.wire.saved(mark.eventId);
      if (s.is === "failed" || s.is === "gone") return "free";
      if (s.is === "done") return finishFile({ deps: c.deps, wire: c.wire, folder: c.folder, trace: c.trace }, mark);
      await sleep(1000);
    }
  }
  return follow(c, mark);
}

/** `paid`: "go" was sent for the event this one replaces, so the platform that knew it may have charged for it. */
async function fresh(c: Ctx, o: RunOpts, carry: number, paid = false): Promise<Outcome> {
  const sound = await within(30_000, soundIn(c.deps.docs, c.folder, c.deps.soundSize));
  if (!sound) return c.stop("unsure");
  const { count: photos, end } = described(c.facts.visuals, carry);
  const body = {
    name: c.facts.name, mode: "relay", source_lang: c.facts.lang, target_languages: [], pipeline: "meeting",
    ...(o.ownCredits ? { credits: "own" } : {}),
    file: { kind: sound.kind, bytes: sound.bytes, seconds: c.facts.seconds, photos },
  };
  let gaveUp = false;
  for (;;) {
    let reply = null;
    for (let i = 0; i < CREATE_TRIES; i += 1) {
      if (i > 0) await sleep(2000);
      reply = await c.wire.create(body);
      const refused = reply?.status === 200 ? null : createRefusal(reply, c.deps.online());
      c.trace("create", { status: reply?.status ?? 0 });
      if (refused === null) break;
      if (refused !== "retry") return paid && refused.at === "stopped" && NOT_PAID.has(refused.why) ? c.stop("unsure") : refused;
      if (i === CREATE_TRIES - 1) return c.stop("unreachable");
    }
    const at = Date.now();
    const made = readMade(reply?.json, sound.bytes);
    if (!("ev" in made)) {
      if (made.id !== null) await abandon(c, made.id);
      return c.stop(paid ? "unsure" : "failed");
    }
    const { ev } = made;
    const mark: Mark = { arvidAccount: true, eventId: ev.id, lang: made.lang, profile: made.profile, goBy: at + ev.goS * 1000 - 5 * MIN, photosSent: carry, photosEnd: end };
    if (ev.goS <= SMALL_GO_S) {
      if (gaveUp) { await abandon(c, ev.id); return c.stop("failed"); }
      gaveUp = true;
      const freed = await release(c, mark);
      if (freed === "free") continue;
      return freed;
    }
    try {
      await replaceMark(c.deps.docs, c.folder, mark);
      await updateMeeting(c.deps.docs, c.folder, (m) => { m.owner = { kind: "arvid-account", account: made.account, ...(made.person ? { person: made.person } : {}) }; });
    } catch {
      await abandon(c, ev.id);
      return c.stop(paid ? "unsure" : "failed");
    }
    c.trace("made", { id: ev.id });
    return sendAll(c, ev, mark);
  }
}

/** The folder has a mark: the platform says what became of its event. */
async function resume(c: Ctx, o: RunOpts, mark: Mark): Promise<Outcome> {
  const s = readState(await c.wire.state(mark.eventId));
  c.trace("asked", { id: mark.eventId, is: s.is });
  if (s.is === "none") return c.stop("unreachable");
  if (s.is === "done") return finishFile({ deps: c.deps, wire: c.wire, folder: c.folder, trace: c.trace }, mark);
  if (s.is === "failed" || s.is === "gone") {
    if (s.is === "failed") await c.wire.saved(mark.eventId);
    return fresh(c, o, mark.photosSent ?? 0, s.is === "gone" && mark.goAt !== undefined);
  }
  if (mark.soundAt !== undefined) return mark.goAt !== undefined ? goAndFollow(c, mark) : photosThenGo(c, mark);
  const freed = await release(c, mark);
  return freed === "free" ? fresh(c, o, mark.photosSent ?? 0) : freed;
}

export async function runFile(deps: Deps, folder: string, o: RunOpts): Promise<Outcome> {
  const progress = { step: "sending" as const, sent: 0, done: 0, of: 0 } as Ctx["progress"];
  const show = () => { o.show({ at: "working", step: progress.step, sent: progress.sent, photos: { done: progress.done, of: progress.of } }); };
  const trace = (at: string, extra: Record<string, unknown> = {}) => { try { deps.onTrace("added_file", { at, ...extra }); } catch { /* a trace never breaks a file */ } };
  const stop: Ctx["stop"] = (why, extra) => stopped(why, deps.online(), extra);
  try {
    show();
    const asked = await within(30_000, Promise.resolve().then(() => deps.account()).then((a) => ({ a: a as unknown }), () => ({ a: "refused" as unknown })));
    if (asked === null) return stop("unreachable");
    const answer = asked.a;
    if (!isObject(answer) || !text(answer.server) || !text(answer.key)) return stop("not_connected");
    const got = { server: answer.server as string, key: answer.key as string };
    const facts = await readFacts(deps.docs, folder);
    if (!facts) return stop("unsure");
    o.named(facts.name);
    progress.of = facts.visuals.length;
    progress.done = facts.visuals.filter((v) => v.status !== "pending").length;
    const c: Ctx = { deps, wire: makeWire(deps, got), account: got, folder, facts, progress, show, trace, stop };
    const found = await readMark(deps.docs, folder);
    if (found.is === "bad") return stop("unsure");
    return found.is === "ok" ? await resume(c, o, found.mark) : await fresh(c, o, 0);
  } catch {
    trace("error");
    return stop("unsure");
  }
}
