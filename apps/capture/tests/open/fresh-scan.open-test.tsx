// @vitest-environment jsdom
// The fresh scan at a meeting's end, in the open build, through the real Shell,
// Activity and View: the shell asks Rust for `index_fresh_scan` once when the
// meeting bus's current meeting goes to none, which Capture does when the
// caption stream closes after event_end. Not at mount, at Start or while live;
// not after Stop while the summary still drains; not on a drop with no
// event_end; once for the server's own end; once per meeting for two
// meetings. The fakes are server-end.open-test.tsx's, with every invoke
// recorded. Run only by vitest.open.config.ts.
import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";
const EVENT2 = "m-fedcba9876543210fedcba9876543210";

const fakes = vi.hoisted(() => ({
  files: new Map<string, string>(),
  answers: {} as Record<string, unknown>,
  invokes: [] as string[],
  relayStarts: [] as unknown[],
  stops: 0,
  relay: null as null | { create: (id: string) => void; event: (id: string) => void; set: (s: string) => void },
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
  invoke: vi.fn(async (cmd: string) => {
    fakes.invokes.push(cmd);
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
        event: (id: string) => act(() => { setEventId(id); setAccess(ACCESS); }),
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

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const frame = (f: Record<string, unknown>, id: number = fakes.nextId++) =>
  act(() => {
    for (const s of fakes.sources) for (const l of s.listeners) l(new MessageEvent("caption", { data: JSON.stringify(f), lastEventId: String(id) }));
  });
const final = (text: string) => frame({ type: "transcript", text, isFinal: true, id: fakes.nextId, ts: Date.now() });
const openStreams = () => fakes.sources.filter((s) => !s.closed);
const stopButtons = () => screen.queryAllByRole("button", { name: /^stop$/i });
const relay = () => fakes.relay!;
const scans = () => fakes.invokes.filter((c) => c === "index_fresh_scan").length;

async function pressStart() {
  const before = fakes.relayStarts.length;
  fireEvent.click(screen.getAllByRole("button", { name: /start meeting/i })[0]);
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.relayStarts.length).toBe(before + 1));
}

async function startMeeting() {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  expect(scans()).toBe(0);
  await pressStart();
  relay().create(EVENT);
  await waitFor(() => expect(openStreams().length).toBe(1));
  await settle();
}

async function serverEnds(reason: string) {
  await final("Hei, velkommen.");
  await frame({ type: "stream_ended" });
  await frame({ type: "event_end", reason });
  await settle();
}

describe("a meeting's end asks Rust for one fresh scan (open build)", () => {
  it("(a) nothing at mount, at Start or while the meeting is live", async () => {
    await startMeeting();
    await final("Hei.");
    await settle();
    expect(scans()).toBe(0);
  });

  it("(b) Stop, then the summary drains: no scan until event_end closes the stream, then exactly one", async () => {
    await startMeeting();
    fireEvent.click(stopButtons()[0]);
    await settle();
    await frame({ type: "summary", lang: "no", text: "Kort." });
    await settle();
    expect(openStreams().length).toBe(1);
    expect(scans()).toBe(0);
    await serverEnds("stopped");
    await waitFor(() => expect(scans()).toBe(1));
    await settle();
    expect(scans()).toBe(1);
  });

  it("(c) the server's own end asks once, and the relay's drop after it asks nothing more", async () => {
    await startMeeting();
    await serverEnds("max_duration");
    await waitFor(() => expect(scans()).toBe(1));
    relay().set("reconnecting");
    await settle();
    await waitFor(() => expect(fakes.stops).toBe(1));
    await settle();
    expect(scans()).toBe(1);
  });

  it("(d) a drop with no event_end asks nothing: the meeting may still run", async () => {
    await startMeeting();
    relay().set("reconnecting");
    await settle();
    relay().set("interrupted");
    await settle();
    expect(openStreams().length).toBe(1);
    expect(scans()).toBe(0);
  });

  it("(e) two meetings in a row ask once each", async () => {
    await startMeeting();
    await serverEnds("max_duration");
    await waitFor(() => expect(scans()).toBe(1));
    relay().create(EVENT2);
    await waitFor(() => expect(openStreams().some((s) => s.url.includes(EVENT2))).toBe(true));
    await settle();
    expect(scans()).toBe(1);
    await serverEnds("max_duration");
    await waitFor(() => expect(scans()).toBe(2));
  });

  it("(f) under React's StrictMode, as main.tsx renders it, a meeting's end still asks once", async () => {
    render(<StrictMode><Shell modules={MODULES} initialRoute={{ module: "capture" }} /></StrictMode>);
    await settle();
    await pressStart();
    relay().create(EVENT);
    await waitFor(() => expect(openStreams().length).toBe(1));
    await settle();
    await serverEnds("max_duration");
    await waitFor(() => expect(scans()).toBeGreaterThan(0));
    await settle();
    expect(scans()).toBe(1);
  });
});
