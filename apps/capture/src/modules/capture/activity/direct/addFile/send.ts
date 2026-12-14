// From a made event to a finished file: the sound and the photos side by side, "go", and following the platform's
// state. The mark is written before anything is sent, so a closed Arvid can find the event again.
import type { AddedWhy } from "@/shell/contract";
import { patchMark, type Facts, type Mark } from "./details";
import { finishFile } from "./finish";
import { describePhotos, makeCut } from "./photos";
import { readState, type Outcome } from "./states";
import { sleep, within, type Account, type Deps, type Wire } from "./wire";

const MIN = 60_000;
const SOUND_SPARE_S = 600;
const PHOTO_TIME_MS = 20 * MIN;
const GO_TRIES = 5;
const FOLLOW_GAP_MS = 5000;
const SILENT_MAX_MS = 10 * MIN;
const WORKING_MAX_MS = 6 * 60 * MIN;

/** What a run holds: the calls, the account for this run only, and what the page is shown. */
export interface Ctx {
  deps: Deps; wire: Wire; account: Account; folder: string; facts: Facts;
  progress: { step: "sending" | "writing"; sent: number; done: number; of: number };
  show: () => void;
  trace: (at: string, extra?: Record<string, unknown>) => void;
  stop: (why: AddedWhy, extra?: { needs?: number; has?: number; payer?: string }) => Outcome;
}

export interface Event { id: string; putUrl: string; headers: Record<string, string>; goS: number; bytes: number }

const fin = (c: Ctx) => ({ deps: c.deps, wire: c.wire, folder: c.folder, trace: c.trace });

/** Ends the event with DELETE, up to 3 times 2 s apart. The status it got, or null. */
export async function abandon(c: Ctx, id: string): Promise<number | null> {
  for (let i = 0; i < 3; i += 1) {
    if (i > 0) await sleep(2000);
    const r = await c.wire.end(id);
    if (r !== null && (r.status === 200 || r.status === 404 || r.status === 409)) { c.trace("end", { status: r.status }); return r.status; }
  }
  c.trace("end", { status: 0 });
  return null;
}

/** Follows the state until it ends. */
export async function follow(c: Ctx, mark: Mark): Promise<Outcome> {
  const began = Date.now();
  let silent: number | null = null;
  for (;;) {
    const s = readState(await c.wire.state(mark.eventId));
    if (s.is === "done") return finishFile(fin(c), mark);
    if (s.is === "failed") {
      await c.wire.saved(mark.eventId);
      c.trace("failed", { id: mark.eventId });
      return s.outcome(c.deps.online());
    }
    if (s.is === "gone") return c.stop("unsure");
    if (s.is === "none") {
      silent ??= Date.now();
      if (Date.now() - silent >= SILENT_MAX_MS) return c.stop("unreachable");
    } else {
      silent = null;
    }
    if (Date.now() - began >= WORKING_MAX_MS) return c.stop("unreachable");
    await sleep(FOLLOW_GAP_MS);
  }
}

/** "Go", written into the mark first; then follow. */
export async function goAndFollow(c: Ctx, mark: Mark): Promise<Outcome> {
  await patchMark(c.deps.docs, c.folder, { goAt: Date.now() });
  const { names, topic } = c.facts;
  const body = { ...(names.length > 0 ? { names } : {}), ...(topic !== "" ? { topic } : {}) };
  for (let i = 0; i < GO_TRIES; i += 1) {
    if (i > 0) await sleep(2000);
    const r = await c.wire.go(mark.eventId, body);
    c.trace("go", { status: r?.status ?? 0 });
    if (r === null || r.status >= 500 || r.status === 423) continue;
    if (r.status === 409 || r.status === 400) {
      // The platform says the file works: a job that runs is paid for, so it is followed.
      if ((await abandon(c, mark.eventId)) === 409) return follow(c, mark);
      return c.stop("failed");
    }
    return follow(c, mark);
  }
  return c.stop("unreachable");
}

/** Photos still to describe, from the moment this runs and at most 20 minutes, never past `goBy`; then "go". */
export async function photosThenGo(c: Ctx, mark: Mark): Promise<Outcome> {
  const cut = makeCut();
  cut.at(Math.min(Date.now() + PHOTO_TIME_MS, mark.goBy));
  const failed = await photosRun(c, mark, cut).then(() => false, () => true);
  cut.stop();
  if (failed) throw new Error("photos");
  return goAndFollow(c, mark);
}

function photosRun(c: Ctx, mark: Mark, cut: ReturnType<typeof makeCut>): Promise<void> {
  return describePhotos({
    deps: c.deps, wire: c.wire, account: c.account, folder: c.folder, eventId: mark.eventId,
    lang: c.facts.lang, name: c.facts.name, topic: c.facts.topic, sentBefore: mark.photosSent ?? 0, end: mark.photosEnd ?? Infinity, cut,
    onOne: () => { c.progress.done += 1; c.show(); },
  });
}

const soundWhy = (word: string): AddedWhy => (word === "network" || word === "too_slow" || /^refused 5\d\d$/.test(word) ? "unreachable" : "failed");

/** The sound and the photos beside it, then "go". The mark is already written. */
export async function sendAll(c: Ctx, ev: Event, mark: Mark): Promise<Outcome> {
  const limitS = ev.goS - SOUND_SPARE_S;
  const cut = makeCut();
  const sound = within((limitS + 60) * 1000, c.deps.putSound(
    { folder: c.folder, url: ev.putUrl, headers: ev.headers, bytes: ev.bytes, limitS },
    (p) => { c.progress.sent = Math.max(c.progress.sent, Math.floor(p)); c.show(); },
  ).then(() => "up", (why: unknown) => (typeof why === "string" ? why : "network")));
  let broken = false;
  const photos = photosRun(c, mark, cut).catch(() => { broken = true; });
  const got = (await sound) ?? "too_slow";
  if (got !== "up") {
    cut.halt();
    await photos;
    await abandon(c, ev.id);
    c.trace("sound", { why: soundWhy(got) });
    return c.stop(soundWhy(got));
  }
  c.progress.step = "writing";
  c.progress.sent = 100;
  c.show();
  const upAt = Date.now();
  try {
    await patchMark(c.deps.docs, c.folder, { soundAt: upAt });
  } catch (e) {
    cut.halt();
    await photos;
    throw e;
  }
  cut.at(Math.min(upAt + PHOTO_TIME_MS, mark.goBy));
  await photos;
  cut.stop();
  if (broken) throw new Error("photos");
  return goAndFollow(c, mark);
}
