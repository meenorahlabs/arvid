// One computer with Arvid and one platform, for the added-file tests. `open()` starts Arvid on the same disk and the
// same platform; `close()` ends it where it stands: the platform never answers it again, and nothing it does after that
// reaches the disk or the platform. Timers are fake; `until` moves them, with a limit.
import { vi } from "vitest";
import { createAddedFiles } from "@/modules/capture/activity/direct/addFile/addedFiles";
import { FilePlatform, KEY, SERVER } from "./fileWire";
import { MemoryDocs } from "./memoryDocs";

export const START = new Date(2026, 10, 12, 13, 5, 0);
export const FOLDER = "supplier-meeting_2026-11-12_130500";
const b64 = (n: number) => btoa(String.fromCharCode(n));
/** What a photo's bytes look like on the wire: photo 1 is the byte 1. */
export const IMAGE = (n: number) => b64(n);

export async function until(done: () => boolean, what: string, maxMs = 2 * 3_600_000): Promise<void> {
  for (let t = 0; t <= maxMs && !done();) {
    const step = t < 5_000 ? 100 : 5_000;
    await vi.advanceTimersByTimeAsync(step);
    t += step;
  }
  if (!done()) throw new Error(`this never happened: ${what}`);
}

export async function settled<T>(p: Promise<T>): Promise<T> {
  let end: { ok: true; v: T } | { ok: false; e: unknown } | undefined;
  p.then((v) => { end = { ok: true, v }; }, (e: unknown) => { end = { ok: false, e }; });
  await until(() => end !== undefined, "an answer");
  if (!end!.ok) throw end!.e;
  return end!.v;
}

export const photos = (n: number) => Array.from({ length: n }, (_, i) => ({ bytes: new Uint8Array([i + 1]), mime: "image/jpeg", source: "file", takenAt: null }));
export const input = (over: object = {}) => ({
  sound: new File([new Uint8Array([5, 6, 7, 8])], "Memo 12.m4a"), name: "Supplier meeting", startedAt: START, seconds: 2879.9,
  participants: "Kari Nordmann, Ola; Kari Nordmann\nPer ", topic: "Prices", references: "", language: "no", notes: "", photos: [], ...over,
});

export class World {
  docs = new MemoryDocs();
  platform = new FilePlatform();
  changed: Array<[string, boolean]> = [];
  traces: Array<[string, unknown]> = [];
  account: () => Promise<{ server: string; key: string }> = async () => ({ server: SERVER, key: KEY });
  /** The window's own storage, which stays when Arvid is closed. */
  kept: string | null = null;
  online = true;
  /** How Rust tells the sound's size; a test may make it fail. */
  size: (folder: string) => Promise<number> = (folder) => this.docs.soundSize(folder);
  /** How Rust clears the sounds that are not needed any more; a test may make it fail or never answer. */
  clearing: (alive: () => boolean) => Promise<void> = (alive) => this.docs.clearSounds(alive);
  /** The files of the folder at each `changed`: what the index and the sync see. */
  atChanged: string[][] = [];
  close: () => void = () => {};
  files = this.open();   // last: it sets `close`

  open() {
    let closed = false;
    const gone = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
      if (closed) return new Promise<R>(() => {});
      let out: R;
      try { out = await f(...a); } catch (e) { if (closed) return new Promise<R>(() => {}); throw e; }
      return closed ? new Promise<R>(() => {}) : out;
    };
    // The disk fails after that and does not hang: `inTurn` is shared memory here, which a real quit empties.
    const disk = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { if (closed) throw new Error("Arvid is closed"); return f(...a); };
    const d = this.docs;
    const docs = {
      mkdir: disk(d.mkdir), names: disk(d.names), read: disk(d.read), writeText: disk(d.writeText), writePart: disk(d.writePart),
      rename: disk(d.rename), remove: disk(d.remove),
    };
    const made = { service: "arvid-platform" };
    this.close = () => { closed = true; };
    return createAddedFiles({
      docs, stamp: async () => ({ deviceId: "dev-1", owner: { kind: "arvid-account" }, madeWith: { transcript: made, summary: made, pictures: made } }),
      appVersion: () => "0.2.0", account: gone(() => this.account()), soundSize: gone((folder: string) => this.size(folder)), fetch: gone(this.platform.fetch), putSound: gone(this.platform.put),
      clearSounds: disk(() => this.clearing(() => !closed)),
      encode: async (bytes: Uint8Array, mime: string) => ({ bytes, mime, reencoded: false }),
      store: { get: () => this.kept, set: (text: string | null) => { if (!closed) this.kept = text; } },
      online: () => this.online, recording: () => false,
      changed: (folder: string, done: boolean) => { if (!closed) { this.changed.push([folder, done]); this.atChanged.push(this.docs.inMeeting(folder)); } },
      onTrace: (type: string, data: unknown) => { this.traces.push([type, data]); },
    } as never);
  }

  async add(over: object = {}): Promise<string> {
    const got = await settled(this.files.add(input(over) as never));
    if (!got.ok) throw new Error(`not added: ${got.why}`);
    return got.folder;
  }
  /** Until the file is done or stopped; its state. */
  async ended(folder = FOLDER, maxMs?: number) {
    await until(() => ["done", "stopped"].includes(this.files.state(folder)?.at ?? ""), `the end of ${folder}`, maxMs);
    return this.files.state(folder)!;
  }
  async again(folder = FOLDER, opts?: { ownCredits?: boolean }) {
    this.files.tryAgain(folder, opts);
    return this.ended(folder);
  }
  mark = (folder = FOLDER) => this.docs.json(folder, "arvid-account.json");
}
