// @vitest-environment jsdom
// The meeting screen of an Arvid account meeting in the open build: the line
// "N minutes · M photos left" under the meters, from the meeting's figures
// (the creation answer's, put in the holder here as the tap does; the tap
// itself is create-tap.open-test.ts), each newer photos left, and at 0 photos
// "You've used your photos." with "Buy more photos", which opens the account's
// Billing page. Fakes for the Rust side, the sound, the core relay hook and
// the browser's EventSource, as account-session.open-test.tsx; the Activity and
// the View are the real ones. Run only by vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";

const fakes = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: unknown }>,
  answers: {} as Record<string, unknown>,
  relayStarts: [] as unknown[],
  relay: null as null | { create: () => void },
  sources: [] as Array<{ url: string; listeners: Array<(e: MessageEvent) => void> }>,
  opened: [] as string[],
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async () => { throw new Error("no file"); }),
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
      fakes.relay = { create: () => act(() => { setEventId(EVENT); setAccess(ACCESS); setState("live"); }) };
      return {
        state, error: null, eventId, access, warning: null, autoEndWarning: null,
        audioNode: null, themNode: null, legStatus: { you: null, them: null },
        micMute: { muted: false, closedMs: 0, since: null }, hinterpreterKey: null, assistEnabled: false,
        reconnectAttempt: 0, retry: () => {}, continueEvent: async () => {}, dismissAutoEndWarning: () => {},
        start: async (c: unknown) => { fakes.relayStarts.push(c); setState("connecting"); },
        stop: () => { setState("disconnected"); setEventId(null); setAccess(null); },
      };
    },
  };
});

import { MODULES } from "@/shell/registry";
import { Shell } from "@/shell/Shell";
import * as seam from "@/modules/capture/activity/pipelineSeam";
import { _resetAccountBalanceForTests, notePhotosLeft, readCreateAnswer } from "@/modules/capture/activity/direct/accountBalance";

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
  fakes.calls.length = 0;
  fakes.relayStarts.length = 0;
  fakes.sources.length = 0;
  fakes.opened.length = 0;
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

/** Start an account meeting; `figures` is the creation answer the tap would read, or none. */
async function startMeeting(figures?: { balance_min: number; left: number; at?: number; id?: string }) {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.relayStarts.length).toBe(1));
  if (figures) {
    readCreateAnswer(
      { id: figures.id ?? EVENT, hours: { balance_min: figures.balance_min, warning: false }, photos: { left: figures.left } },
      figures.at ?? Date.now(),
    );
  }
  fakes.relay!.create();
  await waitFor(() => expect(fakes.sources.length).toBeGreaterThan(0));
  await settle();
}

describe("the meeting screen's minutes and photos left (open build, Arvid account)", () => {
  it("shows the creation answer's figures, less the minutes already gone", async () => {
    await startMeeting({ balance_min: 142, left: 80, at: Date.now() - 61_000 });
    expect(screen.getByText("141 minutes · 80 photos left")).toBeTruthy();
  });

  it("a newer photos left from a described photo shows at once", async () => {
    await startMeeting({ balance_min: 142, left: 80 });
    act(() => { notePhotosLeft(EVENT, 77); });
    expect(screen.getByText("142 minutes · 77 photos left")).toBeTruthy();
  });

  it("at 0 photos: \"You've used your photos.\" and \"Buy more photos\" opens the account's Billing page", async () => {
    await startMeeting({ balance_min: 142, left: 2 });
    act(() => { notePhotosLeft(EVENT, 0); });
    expect(screen.getByText("142 minutes · You've used your photos.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Buy more photos" }));
    await waitFor(() => expect(fakes.opened).toEqual(["https://account.example.test/account/billing"]));
    expect(fakes.calls.filter((c) => c.cmd === "arvid_connect_status_get")).toHaveLength(1);
  });

  it("no line without figures, and none for another event's answer", async () => {
    await startMeeting();
    expect(screen.queryByText(/photos left/)).toBeNull();
    cleanup();
    fakes.relayStarts.length = 0;
    fakes.sources.length = 0;
    await startMeeting({ balance_min: 142, left: 80, id: "m-fedcba9876543210fedcba9876543210" });
    expect(screen.queryByText(/photos left/)).toBeNull();
  });

  it("the open seam names the same two names as the team build's", () => {
    expect(typeof seam.useAccountBalance).toBe("function");
    expect(typeof seam.openAccountBilling).toBe("function");
  });
});
