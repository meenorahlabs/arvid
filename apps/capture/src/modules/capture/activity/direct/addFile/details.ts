// The meeting folder's two files that the sending changes: `meeting.json` and the mark `arvid-account.json`. Both are
// read, changed and written through a temporary file and a rename, one after the other for a folder (`inTurn`), so a
// rename by the person stays and keys Arvid does not know stay too.
import { inTurn } from "@/lib/meetingFile";
import { EVENTS_DIR } from "@/modules/capture/storage";
import type { Docs } from "./docs";
import { sleep } from "./wire";

export const MARK = "arvid-account.json";
export const dirOf = (folder: string) => `${EVENTS_DIR}/${folder}`;

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const TRIES = 5;
const WAIT_MS = 200;

/** Tries a read or a write up to 5 times, 200 ms apart: another program (a virus scanner, a cloud drive) may hold the file for a moment. */
async function held<T>(go: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i += 1) {
    try { return await go(); } catch (e) { if (i === TRIES) throw e; }
    await sleep(WAIT_MS);
  }
}

/** Writes the text beside the file and renames it over: the file is the old one or the new one, never half. */
export const writeWhole = (docs: Docs, path: string, text: string): Promise<void> =>
  held(async () => {
    await docs.writeText(`${path}.tmp`, text);
    await docs.rename(`${path}.tmp`, path);
  });

/** What `arvid-account.json` holds. Everything but the last four is needed after a restart. */
export interface Mark {
  arvidAccount: true;
  eventId: string;
  /** The code of the summary's file name, from the create's answer. */
  lang: string;
  /** The platform's profile number for what was made. */
  profile: number;
  /** When "go" must have been sent: the answer's time plus its `go_s`, less 5 minutes (ms). */
  goBy: number;
  soundAt?: number;
  goAt?: number;
  /** How many photos have been sent, in order; raised before each is sent. */
  photosSent?: number;
  /** Photos at this index and later are not described for this event (the platform's limit of photos per file). */
  photosEnd?: number;
  savedAt?: string;
  /** Arvid has removed its own copy of the sound; set by the clearing, never by a run. */
  soundGone?: true;
}

const whole = (v: unknown, min = 0): v is number => typeof v === "number" && Number.isInteger(v) && v >= min;

function asMark(v: unknown): Mark | null {
  if (!isObject(v) || v.arvidAccount !== true) return null;
  if (typeof v.eventId !== "string" || v.eventId === "" || typeof v.lang !== "string" || v.lang === "") return null;
  if (!whole(v.profile, 1) || typeof v.goBy !== "number" || !Number.isFinite(v.goBy)) return null;
  for (const k of ["soundAt", "goAt"]) if (v[k] !== undefined && typeof v[k] !== "number") return null;
  if (v.photosSent !== undefined && !whole(v.photosSent)) return null;
  if (v.photosEnd !== undefined && !whole(v.photosEnd)) return null;
  return v as unknown as Mark;
}

/** `none`: the folder has no mark. `bad`: it has one that can't be read; that is never taken for none. */
export async function readMark(docs: Docs, folder: string): Promise<{ is: "none" } | { is: "bad" } | { is: "ok"; mark: Mark }> {
  let names: string[];
  try { names = await docs.names(dirOf(folder)); } catch { return { is: "bad" }; }
  if (!names.includes(MARK)) return { is: "none" };
  try {
    const mark = asMark(JSON.parse(decode(await docs.read(`${dirOf(folder)}/${MARK}`))));
    return mark ? { is: "ok", mark } : { is: "bad" };
  } catch {
    return { is: "bad" };
  }
}

/** Puts a whole new mark in place of the old one. */
export const replaceMark = (docs: Docs, folder: string, mark: Mark): Promise<void> =>
  inTurn(folder, () => writeWhole(docs, `${dirOf(folder)}/${MARK}`, JSON.stringify(mark)));

/** Changes the mark that is there; rejects when it can't be read or written. */
export const patchMark = (docs: Docs, folder: string, patch: Partial<Mark>): Promise<void> =>
  inTurn(folder, async () => {
    const path = `${dirOf(folder)}/${MARK}`;
    const mark = asMark(JSON.parse(decode(await docs.read(path))));
    if (!mark) throw new Error("mark");
    await writeWhole(docs, path, JSON.stringify({ ...mark, ...patch }));
  });

export async function readMeeting(docs: Docs, folder: string): Promise<Record<string, unknown>> {
  const meeting: unknown = JSON.parse(decode(await docs.read(`${dirOf(folder)}/meeting.json`)));
  if (!isObject(meeting)) throw new Error("meeting.json");
  return meeting;
}

/** Reads `meeting.json`, lets `change` alter it, writes it; what `change` does not touch stays. */
export const updateMeeting = (docs: Docs, folder: string, change: (meeting: Record<string, unknown>) => void): Promise<void> =>
  inTurn(folder, async () => {
    const meeting = await readMeeting(docs, folder);
    change(meeting);
    await writeWhole(docs, `${dirOf(folder)}/meeting.json`, JSON.stringify(meeting, null, 2) + "\n");
  });

/** A file of the folder as text; null when the folder does not list it. A file that is listed and can't be read rejects, never null. */
export async function readText(docs: Docs, folder: string, name: string): Promise<string | null> {
  if (!(await docs.names(dirOf(folder))).includes(name)) return null;
  return decode(await held(() => docs.read(`${dirOf(folder)}/${name}`)));
}

/** What the meeting says about itself that the sending uses. */
export interface Facts { name: string; lang: string; topic: string; names: string[]; seconds: number | null; visuals: Array<{ status: string }> }

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The meeting as it is on disk now; null when it has no language to send in. */
export async function readFacts(docs: Docs, folder: string): Promise<Facts | null> {
  const m = await readMeeting(docs, folder);
  const lang = Array.isArray(m.languages) ? text(m.languages[0]) : "";
  if (lang === "") return null;
  const names = [...new Set(String(m.participants ?? "").split(/[,;\r\n]+/).map((n) => n.trim()).filter((n) => n !== ""))];
  return {
    name: text(m.name), lang, topic: text(m.topic), names,
    seconds: typeof m.durationSeconds === "number" ? Math.ceil(m.durationSeconds) : null,
    visuals: Array.isArray(m.visuals) ? (m.visuals as Array<{ status: string }>) : [],
  };
}

/** The sound's size (told by Rust) and kind: the folder's one `audio_source.<ending>`; null when either can't be told. */
export async function soundIn(docs: Docs, folder: string, size: (folder: string) => Promise<number>): Promise<{ kind: string; bytes: number } | null> {
  const name = (await docs.names(dirOf(folder))).find((n) => /^audio_source\.[A-Za-z0-9]+$/.test(n));
  if (!name) return null;
  const bytes = await size(folder);
  if (!Number.isInteger(bytes) || bytes < 1) return null;
  return { kind: name.slice(name.indexOf(".") + 1).toLowerCase(), bytes };
}
