// A Documents folder in memory for the added-file tests: the operations of `Docs`, with the refusals the real one has
// (a missing parent, a file that is already there, a folder that is not empty), and failures a test asks for.
import { EVENTS_DIR } from "@/modules/capture/storage";

const parent = (p: string) => p.slice(0, p.lastIndexOf("/"));

export class MemoryDocs {
  files = new Map<string, Uint8Array>();
  dirs = new Set<string>();
  /** Every operation as "<word> <path>", refused ones too. */
  ops: string[] = [];
  private refusals: Array<{ match: RegExp; skip: number; times: number }> = [];

  /** Refuses operations that match, after `skip` that went through, `times` times. */
  refuse(match: RegExp, times = 1, skip = 0): void { this.refusals.push({ match, skip, times }); }

  /** Called with every operation as it starts, before a refusal; a test may close Arvid there. */
  before: (op: string) => void = () => {};

  private step(word: string, path: string): void {
    const op = `${word} ${path}`;
    this.ops.push(op);
    this.before(op);
    for (const r of this.refusals) {
      if (!r.match.test(op) || r.times === 0) continue;
      if (r.skip > 0) { r.skip -= 1; continue; }
      r.times -= 1;
      throw new Error(`refused: ${path}`);
    }
  }
  private inside(path: string): void {
    if (!this.dirs.has(parent(path))) throw new Error(`no folder for ${path}`);
  }

  mkdir = async (path: string): Promise<void> => {
    this.step("mkdir", path);
    for (let p = path; p.includes("/"); p = parent(p)) this.dirs.add(p);
    this.dirs.add(path.split("/")[0]);
  };
  names = async (path: string): Promise<string[]> => {
    this.step("names", path);
    if (!this.dirs.has(path)) throw new Error(`no folder ${path}`);
    const all = [...this.files.keys(), ...this.dirs].filter((p) => parent(p) === path && p !== path);
    return all.map((p) => p.slice(path.length + 1)).sort();
  };
  read = async (path: string): Promise<Uint8Array> => {
    this.step("read", path);
    const got = this.files.get(path);
    if (!got) throw new Error(`no file ${path}`);
    return got;
  };
  writeText = async (path: string, text: string): Promise<void> => {
    this.step("text", path);
    this.inside(path);
    this.files.set(path, new TextEncoder().encode(text));
  };
  writePart = async (path: string, bytes: Uint8Array, first: boolean): Promise<void> => {
    this.step("part", path);
    this.inside(path);
    const had = this.files.get(path);
    if (first && had) throw new Error(`already there: ${path}`);
    if (!first && !had) throw new Error(`nothing to add to: ${path}`);
    const out = new Uint8Array((had?.length ?? 0) + bytes.length);
    if (had) out.set(had);
    out.set(bytes, had?.length ?? 0);
    this.files.set(path, out);
  };
  rename = async (from: string, to: string): Promise<void> => {
    this.step("rename", `${from} ${to}`);
    this.inside(to);
    const file = this.files.get(from);
    if (file) { this.files.delete(from); this.files.set(to, file); return; }
    if (!this.dirs.has(from)) throw new Error(`nothing at ${from}`);
    if (this.dirs.has(to)) throw new Error(`not empty: ${to}`);
    for (const [p, b] of [...this.files]) if (p.startsWith(`${from}/`)) { this.files.delete(p); this.files.set(to + p.slice(from.length), b); }
    for (const d of [...this.dirs]) if (d === from || d.startsWith(`${from}/`)) { this.dirs.delete(d); this.dirs.add(to + d.slice(from.length)); }
  };
  remove = async (path: string): Promise<void> => {
    this.step("remove", path);
    if (!/^[^/]+\/adding\/[^/]+$/.test(path)) throw new Error(`may not remove ${path}`);
    for (const p of [...this.files.keys()]) if (p.startsWith(`${path}/`)) this.files.delete(p);
    for (const d of [...this.dirs]) if (d === path || d.startsWith(`${path}/`)) this.dirs.delete(d);
  };

  /**
   * What Rust's `added_sounds_clear` does, in short: in each folder of events/ that a finished added file on an Arvid
   * account left (a mark with `goAt` and no `soundGone`, a transcript with text, and a `meeting.json` that says
   * file-upload, `addedAt`, `soundFile` and the platform's transcript), the one sound whose ending is `soundFile`'s
   * goes, and then the mark gets `soundGone`. Trouble in a folder leaves it as it is; `alive` false stops everything.
   */
  clearSounds = async (alive: () => boolean = () => true): Promise<void> => {
    const object = (path: string): Record<string, any> | null => {
      try {
        const v = JSON.parse(new TextDecoder().decode(this.files.get(path)));
        return typeof v === "object" && v !== null && !Array.isArray(v) ? v : null;
      } catch { return null; }
    };
    const text = (v: unknown) => typeof v === "string" && v !== "";
    for (const folder of [...this.dirs].filter((d) => parent(d) === EVENTS_DIR)) {
      const [mark, meeting] = [object(`${folder}/arvid-account.json`), object(`${folder}/meeting.json`)];
      if (!mark || !meeting || !this.files.get(`${folder}/transcript.txt`)?.length) continue;
      if (mark.arvidAccount !== true || !text(mark.eventId) || typeof mark.goAt !== "number" || mark.soundGone === true) continue;
      if (meeting.source !== "file-upload" || !text(meeting.addedAt) || !text(meeting.soundFile) || meeting.madeWith?.transcript?.service !== "arvid-platform") continue;
      const named = [...this.files.keys(), ...this.dirs].filter((p) => parent(p) === folder && /^audio_source\.[A-Za-z0-9]+$/.test(p.slice(folder.length + 1)));
      const ending = String(meeting.soundFile).split(".").pop()!.toLowerCase();
      if (named.length > 1 || (named.length === 1 && (!this.files.has(named[0]) || named[0] !== `${folder}/audio_source.${ending}`))) continue;
      try {
        if (!alive()) return;
        if (named.length === 1) { this.step("clear", named[0]); this.files.delete(named[0]); }
        if (!alive()) return;
        this.step("clear", `${folder}/arvid-account.json`);
        this.files.set(`${folder}/arvid-account.json`, new TextEncoder().encode(JSON.stringify({ ...mark, soundGone: true })));
      } catch { /* the folder stays as it was; the next start tries again */ }
    }
  };

  /** A file of a meeting as text; undefined when it is not there. */
  text(folder: string, name: string): string | undefined {
    const got = this.files.get(`${EVENTS_DIR}/${folder}/${name}`);
    return got && new TextDecoder().decode(got);
  }
  json(folder: string, name = "meeting.json"): Record<string, unknown> {
    return JSON.parse(this.text(folder, name) ?? "null") as Record<string, unknown>;
  }
  /** The file names of one meeting. */
  inMeeting(folder: string): string[] {
    const at = `${EVENTS_DIR}/${folder}/`;
    return [...this.files.keys()].filter((p) => p.startsWith(at)).map((p) => p.slice(at.length)).sort();
  }
  /** The size of a meeting's sound, the way Rust tells it: no read of the file. Rejects when there is none. */
  soundSize = async (folder: string): Promise<number> => {
    const at = `${EVENTS_DIR}/${folder}/audio_source.`;
    const found = [...this.files].find(([p]) => p.startsWith(at));
    if (!found) throw "no_sound";
    return found[1].length;
  };

  /** Everything outside events/ that is still there. */
  leftovers(): string[] {
    return [...this.files.keys()].filter((p) => !p.startsWith(`${EVENTS_DIR}/`));
  }
}
