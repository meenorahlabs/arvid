// @vitest-environment jsdom
// A Start on an Arvid account set up through its website, on a computer that is not connected (open build, through
// the real Shell, Activity and View): Rust refuses the account read with its own line, the meeting screen says
// "This computer is not connected to your Arvid account yet." with Connect beside it, Connect runs the same
// `arvid_connect` as Settings, and once connected the line says "Connected. Press Start.". A 401 at the account's
// server keeps its line and gets the same Connect. Fakes as account-credits.open-test.tsx. Run only by
// vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor, within } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";
const RUST = "This computer is not connected to the Arvid account. Press Connect in Settings";
const SITE = "account.example.test";

const fakes = vi.hoisted(() => ({
  files: new Map<string, string>(),
  calls: [] as Array<{ cmd: string; args: unknown }>,
  answers: {} as Record<string, unknown>,
  relayStarts: [] as unknown[],
  relay: null as null | { create: () => void; fail: (status: number) => void },
  sources: [] as Array<{ url: string; listeners: Array<(e: MessageEvent) => void> }>,
  opened: [] as string[],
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
vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: vi.fn(),
  openUrl: vi.fn(async (url: string) => { fakes.opened.push(url); }),
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn(async () => new Response("{}", { status: 200 })) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    fakes.calls.push({ cmd, args });
    const answer = fakes.answers[cmd];
    if (typeof answer === "function") return (answer as () => unknown)();
    return answer;
  }),
}));
// The core relay hook, as far as the session sees it (account-session.open-test.tsx's):
// a create, a 402 refusal on Start (traced as the core traces it), and a stop
// that clears its event id and token.
vi.mock("@arvid/core/hooks/useRelayConnection", async () => {
  const { useState } = await import("react");
  return {
    useRelayConnection: (o: { onTrace?: (t: string, d?: unknown) => void } = {}) => {
      const [state, setState] = useState("disconnected");
      const [eventId, setEventId] = useState<string | null>(null);
      const [access, setAccess] = useState<string | null>(null);
      const [error, setError] = useState<string | null>(null);
      fakes.relay = {
        create: () => act(() => { setEventId(EVENT); setAccess(ACCESS); setState("live"); }),
        fail: (status: number) => act(() => {
          o.onTrace?.("startup_step", { step: "create_event", at: "error", kind: "http", status });
          setError(`Event creation failed (${status})`); setState("disconnected");
        }),
      };
      return {
        state, error, eventId, access, warning: null, autoEndWarning: null,
        audioNode: null, themNode: null, legStatus: { you: null, them: null },
        micMute: { muted: false, closedMs: 0, since: null }, hinterpreterKey: null, assistEnabled: false,
        reconnectAttempt: 0, retry: () => {}, continueEvent: async () => {}, dismissAutoEndWarning: () => {},
        start: async (c: unknown) => { fakes.relayStarts.push(c); setError(null); setState("connecting"); },
        stop: () => { setState("disconnected"); setEventId(null); setAccess(null); },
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
  fakes.relayStarts.length = 0;
  fakes.sources.length = 0;
  fakes.answers = {
    login_status_get: { supported: true, configured: false, status: "unavailable", name: null, email: null, reason: null, lastError: null, direct: true, provider: null,
      setup: { state: "account", reason: null, destination: { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null } } },
    ai_status_get: { ready: true, reason: null, account: true },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
    arvid_connect_status_get: { site: SITE, connected: false, connecting: false },
    arvid_account_get: () => { throw RUST; },
    arvid_connect: { site: SITE, connected: true, connecting: false },
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
});
afterEach(() => { cleanup(); localStorage.clear(); });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

/** The Capture screen, In the room, Start. */
async function pressStart() {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await settle();
}

describe("a Start on a computer that is not connected (open build)", () => {
  it("the plain line with Connect; Connect runs arvid_connect; then 'Connected. Press Start.'", async () => {
    // A status that still said connected (stale): the box lets Start through, and Rust refuses the account read.
    fakes.answers.arvid_connect_status_get = { site: SITE, connected: true, connecting: false };
    fakes.answers.arvid_connect = () => new Promise((r) => setTimeout(() => r({ site: SITE, connected: true, connecting: false }), 20));
    await pressStart();
    await waitFor(() => expect(screen.getByText("This computer is not connected to your Arvid account yet.", { exact: false })).toBeTruthy());
    expect(document.body.textContent).not.toContain(RUST);
    expect(fakes.relayStarts).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(screen.getByText("Connected. Press Start.")).toBeTruthy());
    expect(fakes.calls.filter((c) => c.cmd === "arvid_connect").length).toBe(1);
  });

  it("a 401 at the account's server: its own line, and Connect beside it", async () => {
    fakes.answers.arvid_connect_status_get = { site: SITE, connected: true, connecting: false };
    fakes.answers.arvid_account_get = { server: SERVER, key: KEY };
    await pressStart();
    await waitFor(() => expect(fakes.relayStarts.length).toBe(1));
    fakes.relay!.fail(401);
    await waitFor(() => expect(screen.getByText("This computer is no longer connected to the Arvid account.", { exact: false })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(fakes.calls.filter((c) => c.cmd === "arvid_connect").length).toBe(1));
  });

  it("the box opens with 'Connect this computer' as step 1; Start recording waits with its reason; after Connect the step goes and the box stays", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    const headerStart = screen.getByRole("button", { name: /start meeting/i }) as HTMLButtonElement;
    expect(headerStart.disabled).toBe(false); // green and pressable, never a grey button with a tooltip
    fireEvent.click(headerStart);
    await settle();
    const box = () => screen.getByRole("dialog", { name: "Meeting setup" });
    expect(within(box()).getByRole("region", { name: "Connect this computer" }).textContent).toContain("example.test");
    fireEvent.click(within(box()).getByRole("button", { name: "In the room" }));
    const start = () => within(box()).getByRole("button", { name: "Start recording" }) as HTMLButtonElement;
    expect(start().disabled).toBe(true);
    expect(within(box()).getByText("Connect this computer first")).toBeTruthy();
    fakes.answers.arvid_account_get = { server: SERVER, key: KEY };
    fireEvent.click(within(box()).getByRole("button", { name: "Connect to Arvid account" }));
    await waitFor(() => expect(within(box()).queryByRole("region", { name: "Connect this computer" })).toBeNull());
    expect(fakes.calls.filter((c) => c.cmd === "arvid_connect").length).toBe(1);
    expect(start().disabled).toBe(false);
    fireEvent.click(start());
    await waitFor(() => expect(fakes.relayStarts.length).toBe(1));
  });
});
