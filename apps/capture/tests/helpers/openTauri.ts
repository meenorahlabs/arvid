// The Tauri side of the open build for tests that mount the real Activity or the whole app: the plugins as fakes over the
// shared disk (memoryDocs) and the shared wire (fileWire), and the relay hook as far as a session sees it. A test names
// each one in a vi.mock that imports it from here. `bad` collects calls the real plugins would refuse.
import { act } from "@testing-library/react";
import { useState } from "react";
import { beginAccountMeeting, beginCloudMeeting } from "@/modules/capture/activity/direct/accountMeeting";
import { FilePlatform, KEY, SERVER } from "./fileWire";
import { MemoryDocs } from "./memoryDocs";

type Handler = (e: { payload: unknown }) => void;
export const tauri = {
  docs: new MemoryDocs(), platform: new FilePlatform(), invoked: [] as Array<[string, unknown]>, bad: [] as string[],
  listeners: new Map<string, Set<Handler>>(), relay: null as null | { set: (state: string) => void },
  /** "Index my meetings". The index itself never answers here. */
  indexOn: true,
  reset() {
    this.indexOn = true;
    this.docs = new MemoryDocs(); this.platform = new FilePlatform(); this.invoked.length = 0; this.bad.length = 0; this.listeners.clear();
    beginCloudMeeting();
  },
  emit(event: string, payload: unknown = null) { act(() => { for (const h of [...(this.listeners.get(event) ?? [])]) h({ payload }); }); },
  calls: (cmd: string) => tauri.invoked.filter(([c]) => c === cmd).map(([, a]) => a),
};

const D = 6;
const base = (o?: { baseDir?: number }) => { if (o?.baseDir !== D) tauri.bad.push("a path outside Documents"); };
export const fs = {
  BaseDirectory: { Document: D },
  mkdir: async (p: string, o: never) => { base(o); await tauri.docs.mkdir(p); },
  readDir: async (p: string, o: never) => { base(o); return (await tauri.docs.names(p)).map((name) => ({ name, isFile: true, isDirectory: false, isSymlink: false })); },
  readFile: async (p: string, o: never) => { base(o); return tauri.docs.read(p); },
  writeTextFile: async (p: string, t: string, o: never) => { base(o); if (/\/(adding|events)\//.test(p)) await tauri.docs.writeText(p, t); },
  writeFile: async (p: string, b: Uint8Array, o: { append?: boolean; baseDir?: number }) => {
    base(o);
    if (!(b instanceof Uint8Array)) tauri.bad.push("a stream needs another permission");
    await tauri.docs.writePart(p, b, o.append !== true);
  },
  rename: async (a: string, b: string, o: { oldPathBaseDir?: number; newPathBaseDir?: number }) => {
    if (o?.oldPathBaseDir !== D || o.newPathBaseDir !== D) tauri.bad.push("a rename outside Documents");
    await tauri.docs.rename(a, b);
  },
  remove: async (p: string, o: { recursive?: boolean; baseDir?: number }) => { base(o); if (!o.recursive) tauri.bad.push("a folder needs recursive"); await tauri.docs.remove(p); },
};
export const path = { documentDir: async () => "/d/" };
export const opener = { openPath: async () => {}, openUrl: async () => {} };
export const http = { fetch: (u: unknown, i: RequestInit) => tauri.platform.fetch(u, i) };
export const app = { getVersion: async () => "0.2.0" };
export const event = {
  listen: async (name: string, h: Handler) => {
    if (!tauri.listeners.has(name)) tauri.listeners.set(name, new Set());
    tauri.listeners.get(name)!.add(h);
    return () => { tauri.listeners.get(name)?.delete(h); };
  },
  emitTo: async () => {},
};
export const core = {
  Channel: class { onmessage: (p: number) => void = () => {}; },
  convertFileSrc: (p: string, scheme: string) => `${scheme}://localhost/${encodeURIComponent(p)}`,
  invoke: async (cmd: string, args?: never) => {
    tauri.invoked.push([cmd, args]);
    if (cmd === "arvid_account_get") return { server: SERVER, key: KEY };
    if (cmd === "ai_status_get") return { ready: true, reason: null, account: true };
    if (cmd === "index_settings_get") return { enabled: tauri.indexOn, folder: "/i", bytes: null };
    if (cmd.startsWith("index_")) throw tauri.indexOn ? { code: -32005, message: "unavailable" } : { code: -32010, message: "off" };
    if (cmd === "storage_sync_status") return { configured: true, signedIn: true, latched: null };
    if (cmd === "storage_sync_folder") return { status: "synced", uploaded: 1, failed: 0, code: null };
    if (cmd === "added_sound_size") return tauri.docs.soundSize((args as unknown as { folder: string }).folder);
    if (cmd === "added_sounds_clear") return tauri.docs.clearSounds();
    if (cmd === "added_sound_put") {
      const a = args as unknown as { onSent: { onmessage: (p: number) => void } };
      return tauri.platform.put(args as never, (p) => a.onSent.onmessage(p));
    }
    return undefined;
  },
};
/** The core relay hook: a test moves its state with `tauri.relay.set`. */
export const relay = {
  useRelayConnection: () => {
    const [state, setState] = useState("disconnected");
    // The session follows the relay only in an account meeting, which Start begins.
    tauri.relay = { set: (s) => act(() => { if (s !== "disconnected") beginAccountMeeting({ server: SERVER, key: KEY }); setState(s); }) };
    return {
      state, error: null, eventId: state === "live" ? "m-live" : null, access: state === "live" ? "acc" : null, warning: null, autoEndWarning: null,
      audioNode: null, themNode: null, legStatus: { you: null, them: null }, micMute: { muted: false, closedMs: 0, since: null },
      hinterpreterKey: null, assistEnabled: false, reconnectAttempt: 0, retry: () => {}, continueEvent: async () => {}, dismissAutoEndWarning: () => {},
      start: async () => { setState("connecting"); }, stop: () => { setState("disconnected"); },
    };
  },
};

export class SilentEventSource { readyState = 1; onopen = null; onerror = null; addEventListener() {} removeEventListener() {} close() {} }
export function noMicrophone(): void {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true, value: { getUserMedia: async () => { throw new Error("no"); }, enumerateDevices: async () => [] },
  });
}
