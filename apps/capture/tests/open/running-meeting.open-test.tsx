// @vitest-environment jsdom
// Which meeting runs reaches Rust in the open build, through the real Shell,
// Activity and View: the shell says `running_meeting_set` with no meeting at
// mount, with the meeting (its folder's name and its start) once the caption
// stream is open, and with no meeting again when the stream closes after
// event_end. This is the started meeting setting the meeting bus, end to end;
// Rust writes the file the assistants' door reads from these calls. The fakes
// are fresh-scan.open-test.tsx's, with every invoke and its arguments
// recorded. Run only by vitest.open.config.ts.
import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";

const fakes = vi.hoisted(() => ({
  files: new Map<string, string>(),
  answers: {} as Record<string, unknown>,
  invokes: [] as Array<[string, unknown]>,
  relayStarts: [] as unknown[],
  stops: 0,
  relay: null as null | { create: (id: string) => void; set: (s: string) => void },
  sources: [] as Array<{ url: string; closed: boolean; listeners: Array<(e: MessageEvent) => void> }>,
  nextId: 1,
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async (path: string, content: string, o?: { append?: boolean }) => {
    fakes.files.set(path, o?.append ? (fakes.files.get(path) ?? "") + content : content);
  }),
  writeFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async (path: string) => {
    const text = fakes.files.get(path);
    if (text === undefined) throw new Error("no file");
    return new TextEncoder().encode(text);
  }),
}));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/d/") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn(), openUrl: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: vi.fn(async () => new Response("{}", { status: 200 })),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    fakes.invokes.push([cmd, args]);
    if (cmd === "arvid_account_get") return { server: SERVER, key: KEY };
    return fakes.answers[cmd];
  }),
}));
vi.mock("@arvid/core/hooks/useRelayConnection", async () => {
  const { useState } = await import("react");
  return {
    useRelayConnection: () => {
      const [state, setState] = useState("disconnected");
      const [eventId, setEventId] = useState<string | null>(null);
      const [access, setAccess] = useState<string | null>(null);
      fakes.relay = {
        create: (id: string) => act(() => { setEventId(id); setAccess(ACCESS); setState("live"); }),
        set: (s: string) => act(() => { setState(s); }),
      };
      return {
        state, error: null, eventId, access, warning: null, autoEndWarning: null,
        audioNode: null, themNode: null, legStatus: { you: null, them: null },
        micMute: { muted: false, closedMs: 0, since: null }, hinterpreterKey: null, assistEnabled: false,
        reconnectAttempt: 0, retry: () => {}, continueEvent: async () => {}, dismissAutoEndWarning: () => {},
        start: async (c: unknown) => { fakes.relayStarts.push(c); setState("connecting"); },
        stop: () => { fakes.stops += 1; setState("disconnected"); setEventId(null); setAccess(null); },
      };
    },
  };
});

import { MODULES } from "@/shell/registry";
import { Shell } from "@/shell/Shell";

class FakeEventSource {
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  entry: (typeof fakes.sources)[number];
  constructor(url: string) { this.entry = { url, closed: false, listeners: [] }; fakes.sources.push(this.entry); }
  addEventListener(_n: string, l: (e: MessageEvent) => void) { this.entry.listeners.push(l); }
  removeEventListener(_n: string, l: (e: MessageEvent) => void) { this.entry.listeners = this.entry.listeners.filter((x) => x !== l); }
  close() { this.entry.closed = true; this.entry.listeners = []; }
}
vi.stubGlobal("EventSource", FakeEventSource);

Object.defineProperty(navigator, "mediaDevices", {
  configurable: true,
  value: {
    getUserMedia: vi.fn().mockRejectedValue(new Error("no perm")),
    enumerateDevices: vi.fn().mockResolvedValue([{ kind: "audioinput", deviceId: "d1", label: "Mic" }]),
  },
});
if (!HTMLElement.prototype.scrollTo) HTMLElement.prototype.scrollTo = () => {};

beforeEach(() => {
  fakes.files.clear();
  fakes.invokes.length = 0;
  fakes.relayStarts.length = 0;
  fakes.sources.length = 0;
  fakes.stops = 0;
  fakes.nextId = 1;
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "signedIn", name: "Ann", email: "ann@example.test", reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null, account: true },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
    arvid_connect_status_get: { site: "account.example.test", connected: true, connecting: false },
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
});
afterEach(() => { cleanup(); localStorage.clear(); });

type Args = { meeting: { meetingId: string; startedAt: string } | null };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const frame = (f: Record<string, unknown>, id: number = fakes.nextId++) =>
  act(() => {
    for (const s of fakes.sources) for (const l of s.listeners) l(new MessageEvent("caption", { data: JSON.stringify(f), lastEventId: String(id) }));
  });
const openStreams = () => fakes.sources.filter((s) => !s.closed);
const relay = () => fakes.relay!;
const sets = () => fakes.invokes.filter(([c]) => c === "running_meeting_set").map(([, a]) => a as Args);
const last = () => sets().at(-1);

async function pressStart() {
  const before = fakes.relayStarts.length;
  fireEvent.click(screen.getAllByRole("button", { name: /start meeting/i })[0]);
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.relayStarts.length).toBe(before + 1));
}

async function serverEnds() {
  await frame({ type: "transcript", text: "Hei, velkommen.", isFinal: true, id: fakes.nextId, ts: Date.now() });
  await frame({ type: "stream_ended" });
  await frame({ type: "event_end", reason: "max_duration" });
  await settle();
}

/** The meeting Rust was last told of, checked against the meeting the app writes. */
async function liveMeeting() {
  await waitFor(() => expect(last()?.meeting).not.toBeNull());
  const m = last()!.meeting!;
  expect(m.meetingId).toMatch(/^[^/\\:.][^/\\:]*$/);
  expect(m.meetingId).not.toContain("..");
  expect(m.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  await waitFor(() => expect([...fakes.files.keys()].some((p) => p.includes(`/events/${m.meetingId}/`))).toBe(true));
  return m;
}

describe("the running meeting reaches Rust (open build)", () => {
  it("(a) at mount, before any meeting, Rust is told there is none, once", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    expect(sets()).toEqual([{ meeting: null }]);
  });

  it("(b) a started meeting is told with its folder and start, and its end as none", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    await pressStart();
    expect(sets()).toEqual([{ meeting: null }]);
    relay().create(EVENT);
    await waitFor(() => expect(openStreams().length).toBe(1));
    await settle();
    const m = await liveMeeting();
    expect(sets().filter((a) => a.meeting !== null).every((a) => JSON.stringify(a.meeting) === JSON.stringify(m))).toBe(true);
    await serverEnds();
    await waitFor(() => expect(last()).toEqual({ meeting: null }));
    const n = sets().length;
    relay().set("reconnecting");
    await settle();
    expect(sets().length).toBe(n);
  });

  it("(c) under React's StrictMode, as main.tsx renders it, the meeting and its end still reach Rust", async () => {
    render(<StrictMode><Shell modules={MODULES} initialRoute={{ module: "capture" }} /></StrictMode>);
    await settle();
    await pressStart();
    relay().create(EVENT);
    await waitFor(() => expect(openStreams().length).toBe(1));
    await settle();
    await liveMeeting();
    await serverEnds();
    await waitFor(() => expect(last()).toEqual({ meeting: null }));
  });
});
