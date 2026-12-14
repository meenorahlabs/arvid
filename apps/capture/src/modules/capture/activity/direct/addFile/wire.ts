// The calls an added sound file makes to the platform, each with its own limit, and what the module is given to make
// them with. A call gives what came back (`Reply`) or null when nothing did: the network, the limit, a lost body.
// Nothing here is traced: an address and the account's key pass through it.
import type { WireImage } from "@/modules/capture/lib/imageWire";
import type { StampSource } from "@/lib/meetingStamp";
import type { Docs } from "./docs";

export interface Account { server: string; key: string }

/** Everything the module touches outside itself; tests give fakes. Timers are the window's. */
export interface Deps {
  docs: Docs;
  stamp: () => Promise<StampSource>;
  appVersion: () => string;
  /** The account's address and key; rejects when this computer is not connected. */
  account: () => Promise<Account>;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Sends the sound from the meeting's folder; rejects with a word: `network`, `too_slow`, `refused <status>`, or another. */
  /** The sound's size in bytes, asked of Rust: the file is never read here; rejects when it can't be told. */
  soundSize: (folder: string) => Promise<number>;
  putSound: (
    ask: { folder: string; url: string; headers: Record<string, string>; bytes: number; limitS: number },
    onSent: (percent: number) => void,
  ) => Promise<void>;
  /** Removes Arvid's copy of the sound of every finished added file (Rust decides which); rejects when it can't. */
  clearSounds: () => Promise<void>;
  encode: (bytes: Uint8Array, mime: string) => Promise<WireImage>;
  /** One key of the window's own storage. */
  store: { get: () => string | null; set: (text: string | null) => void };
  online: () => boolean;
  recording: () => boolean;
  changed: (folder: string, done: boolean) => void;
  /** A fixed word, a status, a count and the event's id: never a name, an address, a key or a folder. */
  onTrace: (type: string, data: unknown) => void;
}

export interface Reply { status: number; text: string; json: unknown }

export const CREATE_LIMIT_MS = 120_000;
export const CALL_LIMIT_MS = 30_000;
export const PHOTO_LIMIT_MS = 100_000;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The work's answer, or null when it did not come within `ms`. */
export function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The fetch with a limit on each call: a call that is not answered in time rejects. */
export function limited(fetchImpl: Deps["fetch"], ms: number): typeof fetch {
  return ((input: string, init?: RequestInit) => {
    const stop = new AbortController();
    return within(ms, fetchImpl(input, { ...init, signal: stop.signal })).then((res) => {
      if (res === null) { stop.abort(); throw new Error("no answer"); }
      return res;
    });
  }) as typeof fetch;
}

const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };

export function makeWire(deps: Deps, account: Account) {
  const base = account.server.replace(/\/+$/, "");
  const at = (id: string, tail = "") => `/api/events/${encodeURIComponent(id)}${tail}`;

  async function call(method: string, path: string, body?: unknown, ms = CALL_LIMIT_MS): Promise<Reply | null> {
    const stop = new AbortController();
    const work = (async (): Promise<Reply | null> => {
      try {
        const headers: Record<string, string> = { Authorization: `Bearer ${account.key}` };
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const res = await deps.fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: stop.signal });
        const text = await res.text();
        return { status: res.status, text, json: parse(text) };
      } catch {
        return null;
      }
    })();
    const out = await within(ms, work);
    if (out === null) stop.abort();
    return out;
  }

  return {
    base,
    describePath: (id: string) => at(id, "/describe"),
    create: (body: unknown) => call("POST", "/api/events", body, CREATE_LIMIT_MS),
    end: (id: string) => call("DELETE", at(id)),
    go: (id: string, body: unknown) => call("POST", at(id, "/file/go"), body),
    state: (id: string) => call("GET", at(id, "/file")),
    text: (id: string) => call("GET", at(id, "/transcript.jsonl")),
    summary: (id: string, lang: string) => call("GET", at(id, `/summary_${encodeURIComponent(lang)}.txt`)),
    saved: (id: string) => call("POST", at(id, "/saved")),
    offer: () => call("GET", "/api/files/offer"),
  };
}

export type Wire = ReturnType<typeof makeWire>;
