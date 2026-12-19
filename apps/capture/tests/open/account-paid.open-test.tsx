// @vitest-environment jsdom
// A meeting paid for by another account, in the open build, through the real
// Activity and View and core's own createRelayEvent: the creation answer's
// credits block carries `payer`, the shown name of the account whose credits
// the meeting uses, and the app's create tap reads it. The line under the
// meters reads "Paid by Kari Nordmann · 2,170 credits left · about 217 min"
// by the same figure and help rules as an own meeting, with no "Top up"
// anywhere, below 0 too; a meeting the server ended at the limit says
// "Recording stopped: Kari Nordmann's credits are used up."; a block whose
// payer is not a name is no block (today's minutes line); a meeting without
// a payer is today's, word for word. The name is never in a file written.
// Fakes for the Rust side, the sound, the plugin's fetch and the browser's
// EventSource; the core relay hook is a fake whose Start creates the event
// with core's own createRelayEvent, so the create goes through the tap. Run
// only by vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor, within } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";
const NAME = "Kari Nordmann";
const CREDITS = { left: 2170, minute: 10, photo: 10, limit: 600 };
const answer = (credits?: Record<string, unknown>) =>
  ({ id: EVENT, hours: { balance_min: 277, warning: false }, photos: { left: 277 }, access: ACCESS, ...(credits ? { credits } : {}) });

const fakes = vi.hoisted(() => ({
  files: new Map<string, string>(),
  calls: [] as Array<{ cmd: string; args: unknown }>,
  answers: {} as Record<string, unknown>,
  create: { status: 200, body: {} as unknown },
  creates: [] as string[],
  sources: [] as Array<{ url: string; listeners: Array<(e: MessageEvent) => void> }>,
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
// The plugin's fetch: the create answers what the test set; every other call 200 "{}".
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST" && new URL(url).pathname === "/api/events") {
      fakes.creates.push(String(init.body));
      return new Response(JSON.stringify(fakes.create.body), { status: fakes.create.status, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 200 });
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    fakes.calls.push({ cmd, args });
    if (cmd === "arvid_account_get") return { server: SERVER, key: KEY };
    return fakes.answers[cmd];
  }),
}));
// The core relay hook as far as the session sees it; its Start creates the
// event with core's own createRelayEvent and traces a refusal as core does.
vi.mock("@arvid/core/hooks/useRelayConnection", async () => {
  const { useState } = await import("react");
  const { createRelayEvent, classifyStartError } = await import("@arvid/core/lib/relay-events");
  return {
    useRelayConnection: (o: { onTrace?: (t: string, d?: unknown) => void } = {}) => {
      const [state, setState] = useState("disconnected");
      const [eventId, setEventId] = useState<string | null>(null);
      const [access, setAccess] = useState<string | null>(null);
      const [error, setError] = useState<string | null>(null);
      return {
        state, error, eventId, access, warning: null, autoEndWarning: null,
        audioNode: null, themNode: null, legStatus: { you: null, them: null },
        micMute: { muted: false, closedMs: 0, since: null }, hinterpreterKey: null, assistEnabled: false,
        reconnectAttempt: 0, retry: () => {}, continueEvent: async () => {}, dismissAutoEndWarning: () => {},
        start: async (c: Parameters<typeof createRelayEvent>[0]) => {
          setError(null); setState("connecting");
          try {
            const created = await createRelayEvent(c);
            setEventId(created.eventId); setAccess(created.access); setState("live");
          } catch (e) {
            o.onTrace?.("startup_step", { step: "create_event", at: "error", ...classifyStartError(e, "create_event") });
            setError(e instanceof Error ? e.message : String(e)); setState("disconnected");
          }
        },
        stop: () => { setState("disconnected"); setEventId(null); setAccess(null); },
      };
    },
  };
});

import { MODULES } from "@/shell/registry";
import { Shell } from "@/shell/Shell";
import { _resetAccountBalanceForTests } from "@/modules/capture/activity/direct/accountBalance";

class FakeEventSource {
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  entry: (typeof fakes.sources)[number];
  constructor(url: string) { this.entry = { url, listeners: [] }; fakes.sources.push(this.entry); }
  addEventListener(_n: string, l: (e: MessageEvent) => void) { this.entry.listeners.push(l); }
  removeEventListener(_n: string, l: (e: MessageEvent) => void) { this.entry.listeners = this.entry.listeners.filter((x) => x !== l); }
  close() { this.entry.listeners = []; }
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
  fakes.calls.length = 0;
  fakes.creates.length = 0;
  fakes.sources.length = 0;
  fakes.nextId = 1;
  fakes.create = { status: 200, body: answer() };
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "signedIn", name: "Ann", email: "ann@example.test", reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null, account: true },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
    arvid_connect_status_get: { site: "account.example.test", connected: true, connecting: false },
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
  _resetAccountBalanceForTests();
});
afterEach(() => { cleanup(); localStorage.clear(); });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const frame = (f: Record<string, unknown>, id: number = fakes.nextId++) =>
  act(() => {
    for (const s of fakes.sources) for (const l of s.listeners) l(new MessageEvent("caption", { data: JSON.stringify(f), lastEventId: String(id) }));
  });
const written = () => [...fakes.files.entries()].map(([p, t]) => `${p}\n${t}`).join("\n");

/** The Capture screen, In the room, Start: the create answers `credits` (none when absent), and the meeting goes live. */
async function startMeeting(credits?: Record<string, unknown>) {
  fakes.create = { status: 200, body: answer(credits) };
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.creates.length).toBe(1));
  await waitFor(() => expect(fakes.sources.length).toBeGreaterThan(0));
  await settle();
}

describe("a meeting paid for by another account (open build)", () => {
  it("\"Paid by Kari Nordmann · 2,170 credits left · about 217 min\", no Top up; the create itself is today's", async () => {
    await startMeeting({ ...CREDITS, payer: NAME });
    expect(screen.getByText("Paid by Kari Nordmann · 2,170 credits left · about 217 min")).toBeTruthy();
    const part = document.querySelector<HTMLElement>('[data-slot="session-part"]')!;
    expect(within(part).getByText("Paid by Kari Nordmann · 2,170 credits left · about 217 min"), "on the top bar's second line").toBeTruthy();
    expect(document.querySelector('[data-slot="live-bar"]'), "the row above the images holds nothing else, so it is not drawn").toBeNull();
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
    expect(JSON.parse(fakes.creates[0])).not.toHaveProperty("credits");
  });

  it("below 0: the same words as an own meeting after \"Paid by\", and still no Top up", async () => {
    await startMeeting({ ...CREDITS, left: -120, payer: NAME });
    expect(screen.getByText("Paid by Kari Nordmann · −120 credits · recording goes on for up to 48 min more")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
  });

  it("a meeting the server ended at the limit: the recap names the account, no Top up; no file holds the name", async () => {
    await startMeeting({ ...CREDITS, left: -590, payer: NAME });
    expect(screen.getByText("Paid by Kari Nordmann · −590 credits · recording goes on for up to 1 min more")).toBeTruthy();
    await frame({ type: "transcript", text: "Hei.", isFinal: true, id: fakes.nextId, ts: Date.now() });
    await frame({ type: "stream_ended" });
    await frame({ type: "event_end", reason: "max_duration" });
    await waitFor(() => expect(screen.getByText("Recording stopped: Kari Nordmann's credits are used up.")).toBeTruthy(), { timeout: 5000 });
    expect(screen.queryByText(/Top up to record again/)).toBeNull();
    await settle();
    expect(fakes.files.size).toBeGreaterThan(0);
    expect(written()).not.toContain(NAME);
  });

  it("a payer that is not a name makes no block: today's minutes line, no credits, no Top up", async () => {
    await startMeeting({ ...CREDITS, payer: "" });
    expect(screen.getByText("277 minutes · 277 photos left")).toBeTruthy();
    expect(screen.queryByText(/Paid by|credits/)).toBeNull();
  });

  it("an own meeting (no payer): today's line, word for word", async () => {
    await startMeeting(CREDITS);
    expect(screen.getByText("2,170 credits left · about 217 min")).toBeTruthy();
    expect(screen.queryByText(/Paid by/)).toBeNull();
  });
});
