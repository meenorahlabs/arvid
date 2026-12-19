// @vitest-environment jsdom
// A meeting the server ends by itself (a credits stop or any max_duration,
// idle) in the open build, through the real Activity and View. The server
// sends its last frames (stream_ended, then event_end with the reason) and
// then closes the app's audio socket with a close the core relay hook reads
// as a drop: it reconnects, is refused, and settles at interrupted. The
// session stops the relay once when the meeting's event_end has come while
// the relay reconnects or is interrupted: no header word, no Stop, the
// caption stream stays closed and the meeting bus null, the folder marked
// saved once. A drop with no event_end, a press of Stop and a new Start are
// as before. Both orders are driven; the server's own is event_end first.
// Fakes for the Rust side, the sound, the core relay hook, the browser's
// EventSource and the platform's "saved" call. Run only by
// vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor, within } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";
const EVENT2 = "m-fedcba9876543210fedcba9876543210";

const fakes = vi.hoisted(() => ({
  files: new Map<string, string>(),
  fetches: [] as Array<{ url: string }>,
  answers: {} as Record<string, unknown>,
  relayStarts: [] as unknown[],
  stops: 0,
  relay: null as null | { create: (id: string) => void; event: (id: string) => void; set: (s: string) => void },
  sources: [] as Array<{ url: string; closed: boolean; listeners: Array<(e: MessageEvent) => void> }>,
  bus: [] as Array<string | null>,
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
  fetch: vi.fn(async (url: string) => { fakes.fetches.push({ url }); return new Response("{}", { status: 200 }); }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "arvid_account_get") return { server: SERVER, key: KEY };
    return fakes.answers[cmd];
  }),
}));
// The core relay hook as far as the session sees it: a create that goes live,
// an event that exists before live, the reconnect states the hook moves
// through after a drop, and a stop that does what the core's userStop does
// (back to disconnected, the event deleted, its id gone). Each stop is counted.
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
// The shell's meeting bus, real, with every change of its current meeting
// recorded (the event id, or null): what Arvid Help and the meetings list read.
vi.mock("@/shell/meeting", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/shell/meeting")>();
  return {
    ...real,
    createMeetingBus: () => {
      const bus = real.createMeetingBus();
      bus.subscribeCurrent((ref) => { fakes.bus.push(ref ? ref.eventId : null); });
      return bus;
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
  fakes.fetches.length = 0;
  fakes.relayStarts.length = 0;
  fakes.sources.length = 0;
  fakes.bus.length = 0;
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
const relayWords = () => (document.body.textContent ?? "").match(/reconnecting|interrupted/gi) ?? [];
const stopButtons = () => screen.queryAllByRole("button", { name: /^stop$/i });
const savedPosts = () => fakes.fetches.filter((f) => f.url.endsWith("/saved"));
const relay = () => fakes.relay!;

/** The Capture screen, the box (the arrow beside Start), In the room, Start: the relay hook is asked to start. */
async function pressStart() {
  const before = fakes.relayStarts.length;
  fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.relayStarts.length).toBe(before + 1));
}

/** A meeting that went live, its caption stream open. */
async function startMeeting() {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  await pressStart();
  relay().create(EVENT);
  await waitFor(() => expect(openStreams().length).toBe(1));
  await settle();
}

/** The server's last frames: a line, stream_ended, then event_end with its reason (ids 1 to n, then n + 1). */
async function serverEnds(reason: string) {
  await final("Hei, velkommen.");
  await frame({ type: "stream_ended" });
  await frame({ type: "event_end", reason });
  await settle();
}

/** The meeting reads ended: the stop came once, no relay word, no Stop, the recap as today. */
async function expectEnded() {
  await waitFor(() => expect(fakes.stops).toBe(1));
  await waitFor(() => expect(relayWords()).toEqual([]));
  expect(stopButtons()).toEqual([]);
  expect(screen.getByRole("dialog", { name: "Meeting saved" })).toBeTruthy();
}

describe("a meeting the server ends reaches ended (open build)", () => {
  it("(a) the server's order: event_end first, then the relay goes to reconnecting: stopped once, no header word, no Stop, and Open folder back above the notes", async () => {
    // "Open folder" by its exact name: the meeting-saved card's own button reads "Open folder ↗".
    const openFolders = () => [...document.querySelectorAll("button")].filter((b) => b.textContent === "Open folder");
    await startMeeting();
    expect(stopButtons().length).toBeGreaterThan(0);
    await final("Hei, velkommen.");
    await waitFor(() => expect(openFolders()).toHaveLength(1));
    expect(openFolders()[0].closest('[data-slot="session-part"]'), "while the meeting runs it is on the top bar's second line, drawn once").not.toBeNull();
    await serverEnds("max_duration");
    // event_end alone, while the relay is still live, stops nothing yet.
    expect(fakes.stops).toBe(0);
    relay().set("reconnecting");
    await settle();
    await expectEnded();
    expect(openFolders()).toHaveLength(1);
    expect(openFolders()[0].closest('[data-slot="capture-header"]'), "once the relay is down it is in the header row above the notes again").not.toBeNull();
    expect(document.querySelector('[data-slot="session-part"]')?.textContent ?? "", "nothing of the meeting is left on the top bar").toBe("");
  });

  it("(a) the repo's order: reconnecting first, then event_end: the same", async () => {
    await startMeeting();
    relay().set("reconnecting");
    await settle();
    expect(relayWords()).not.toEqual([]);
    expect(fakes.stops).toBe(0);
    await serverEnds("max_duration");
    await expectEnded();
  });

  it("(a) once: a late tick of the reconnect loop after the stop does not stop it again", async () => {
    await startMeeting();
    await serverEnds("max_duration");
    relay().set("reconnecting");
    await settle();
    await waitFor(() => expect(fakes.stops).toBe(1));
    relay().set("interrupted");
    await settle();
    relay().set("reconnecting");
    await settle();
    expect(fakes.stops).toBe(1);
  });

  it("(b) the server's order from interrupted: event_end first, then interrupted", async () => {
    await startMeeting();
    await serverEnds("max_duration");
    relay().set("interrupted");
    await settle();
    await expectEnded();
  });

  it("(b) interrupted first, then event_end", async () => {
    await startMeeting();
    relay().set("interrupted");
    await settle();
    expect(relayWords().map((w) => w.toLowerCase())).toContain("interrupted");
    expect(stopButtons().length).toBeGreaterThan(0);
    await serverEnds("max_duration");
    await expectEnded();
  });

  it("(c) an idle end takes the same path", async () => {
    await startMeeting();
    await serverEnds("idle");
    relay().set("reconnecting");
    await settle();
    await expectEnded();
  });

  it("(d) a drop with no event_end still reads reconnecting, then interrupted, with Stop: the meeting may still run", async () => {
    await startMeeting();
    relay().set("reconnecting");
    await settle();
    expect(relayWords().map((w) => w.toLowerCase())).toContain("reconnecting");
    expect(stopButtons().length).toBeGreaterThan(0);
    relay().set("interrupted");
    await settle();
    expect(relayWords().map((w) => w.toLowerCase())).toContain("interrupted");
    expect(stopButtons().length).toBeGreaterThan(0);
    expect(fakes.stops).toBe(0);
    expect(openStreams().length).toBe(1);
  });

  it("(e) meeting 1's ended never stops meeting 2: Start again without Clear, through connecting to live", async () => {
    await startMeeting();
    await serverEnds("max_duration");
    relay().set("reconnecting");
    await settle();
    await waitFor(() => expect(fakes.stops).toBe(1));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Meeting saved" })).getByRole("button", { name: "Close" }));
    await settle();
    await pressStart();
    await settle();
    expect(fakes.stops).toBe(1);
    relay().create(EVENT2);
    await waitFor(() => expect(openStreams().some((s) => s.url.includes(EVENT2))).toBe(true));
    await settle();
    expect(fakes.stops).toBe(1);
    expect(stopButtons().length).toBeGreaterThan(0);
  });

  it("(e) meeting 2's own server end is stopped too: Start makes the once-per-meeting stop ready again", async () => {
    await startMeeting();
    await serverEnds("max_duration");
    relay().set("reconnecting");
    await settle();
    await waitFor(() => expect(fakes.stops).toBe(1));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Meeting saved" })).getByRole("button", { name: "Close" }));
    await settle();
    await pressStart();
    await settle();
    relay().create(EVENT2);
    await waitFor(() => expect(openStreams().some((s) => s.url.includes(EVENT2))).toBe(true));
    await settle();
    expect(fakes.stops).toBe(1);
    // Meeting 2's last frames reach its own stream, then the server closes its audio socket too.
    await serverEnds("max_duration");
    relay().set("reconnecting");
    await settle();
    await waitFor(() => expect(fakes.stops).toBe(2));
    await waitFor(() => expect(relayWords()).toEqual([]));
    expect(stopButtons()).toEqual([]);
    expect(fakes.bus).toEqual([EVENT, null, EVENT2, null]);
    expect(openStreams()).toEqual([]);
  });

  it("(e) a start that never went live is not stopped by an event_end", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    await pressStart();
    relay().event(EVENT);
    await waitFor(() => expect(openStreams().length).toBe(1));
    relay().set("reconnecting");
    await settle();
    await serverEnds("max_duration");
    expect(fakes.stops).toBe(0);
  });

  it("(f) the server's order: event_end first, then the relay goes to reconnecting: the stream stays closed, the bus stays null, the gateway field is free", async () => {
    await startMeeting();
    expect(fakes.bus).toEqual([EVENT]);
    await serverEnds("max_duration");
    expect(fakes.bus).toEqual([EVENT, null]);
    expect(openStreams()).toEqual([]);
    relay().set("reconnecting");
    await settle();
    await waitFor(() => expect(fakes.stops).toBe(1));
    await settle();
    // No second stream was opened against the gone event, and the bus was never set again; the
    // Settings gateway lock is the same value as the stream's (CaptureSession's captionStreamOpen).
    expect(fakes.sources.length).toBe(1);
    expect(openStreams()).toEqual([]);
    expect(fakes.bus).toEqual([EVENT, null]);
  });

  it("(f) the repo's order: reconnecting first, then event_end: cleared once at event_end and not set again", async () => {
    await startMeeting();
    relay().set("reconnecting");
    await settle();
    expect(fakes.bus).toEqual([EVENT]);
    await serverEnds("max_duration");
    await waitFor(() => expect(fakes.stops).toBe(1));
    await settle();
    expect(fakes.sources.length).toBe(1);
    expect(openStreams()).toEqual([]);
    expect(fakes.bus).toEqual([EVENT, null]);
  });

  it("(g) the account folder is marked saved once", async () => {
    await startMeeting();
    await serverEnds("max_duration");
    relay().set("reconnecting");
    await settle();
    await waitFor(() => expect(savedPosts().length).toBe(1), { timeout: 6000 });
    expect(savedPosts()[0].url).toBe(`${SERVER}/api/events/${EVENT}/saved`);
    await settle();
    await settle();
    expect(savedPosts().length).toBe(1);
    expect(fakes.stops).toBe(1);
  });

  it("(h) an ordinary Stop is pressed once and ends as today: the stream drains until event_end", async () => {
    await startMeeting();
    fireEvent.click(stopButtons()[0]);
    await settle();
    expect(fakes.stops).toBe(1);
    expect(openStreams().length).toBe(1);
    await serverEnds("stopped");
    expect(openStreams()).toEqual([]);
    expect(fakes.bus).toEqual([EVENT, null]);
    expect(fakes.stops).toBe(1);
    expect(relayWords()).toEqual([]);
  });

  // The end card's length is meeting.json's durationSeconds for the same
  // meeting: one end, the one the meeting's own record is written with. Only
  // the clock is faked; every wait stays on real timers.
  const lastMeta = () => {
    const metas = [...fakes.files].filter(([p]) => p.endsWith("/meeting.json")).map(([, text]) => JSON.parse(text) as { durationSeconds?: number });
    return metas.at(-1);
  };

  it("(i) Start again without Clear, live, the server ends it 101 s later: the card reads 1:41, as meeting.json", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 1, 9, 0, 0));
      await startMeeting();
      await serverEnds("max_duration");
      relay().set("reconnecting");
      await settle();
      await waitFor(() => expect(fakes.stops).toBe(1));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
      await settle();
      vi.setSystemTime(new Date(2026, 11, 1, 9, 7, 48));
      await pressStart();
      await settle();
      relay().create(EVENT2);
      await waitFor(() => expect(openStreams().some((s) => s.url.includes(EVENT2))).toBe(true));
      await settle();
      vi.setSystemTime(new Date(2026, 11, 1, 9, 9, 29));
      await serverEnds("max_duration");
      relay().set("reconnecting");
      await settle();
      await waitFor(() => expect(within(screen.getByRole("dialog")).getByText(/^1:41/)).toBeTruthy());
      await waitFor(() => expect(lastMeta()?.durationSeconds).toBe(101));
    } finally {
      vi.useRealTimers();
    }
  });

  it("(j) an ordinary Stop and a summary drain: the card reads the Stop's length, as meeting.json, not the drain's end", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
      await startMeeting();
      await final("Hei.");
      vi.setSystemTime(new Date(2026, 11, 1, 10, 1, 41));
      fireEvent.click(stopButtons()[0]);
      await settle();
      vi.setSystemTime(new Date(2026, 11, 1, 10, 1, 56));
      await frame({ type: "summary", lang: "no", text: "Kort." });
      await frame({ type: "stream_ended" });
      await frame({ type: "event_end", reason: "stopped" });
      await settle();
      await waitFor(() => expect(within(screen.getByRole("dialog")).getByText("1:41 · 1 language")).toBeTruthy());
      await waitFor(() => expect(lastMeta()?.durationSeconds).toBe(101));
    } finally {
      vi.useRealTimers();
    }
  });

  it("(k) a silent meeting the server ends: the card lists no transcript.txt and says no speech was heard; no transcript.txt in the folder", async () => {
    await startMeeting();
    await frame({ type: "stream_ended" });
    await frame({ type: "event_end", reason: "max_duration" });
    relay().set("reconnecting");
    await settle();
    const card = await waitFor(() => screen.getByRole("dialog"));
    expect(within(card).queryByText("transcript.txt")).toBeNull();
    expect(within(card).getByText("No speech was heard, so there is no transcript.")).toBeTruthy();
    expect(card.textContent).not.toMatch(/languages?/i);
    expect([...fakes.files.keys()].some((p) => p.endsWith("/transcript.txt"))).toBe(false);
  });
});
