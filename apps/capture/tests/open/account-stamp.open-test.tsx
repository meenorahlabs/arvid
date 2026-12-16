// @vitest-environment jsdom
// An Arvid account meeting in the open build: its meeting.json names the account and the person from the Start
// answer, this computer, private, and the Arvid platform with the profile's plain number for all three outputs, never
// a vendor, a region or a model, from the first write to the last one at Stop (the relay's own event id is gone by
// then; the meeting's is kept). Fakes for the Rust side, the sound, the core relay hook and the browser's EventSource
// as account-balance.open-test.tsx; the Start answer is noted as the tap does (the tap itself is
// start-answer.open-test.ts). Run only by vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";
const DEVICE = "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a";
const PLATFORM = { service: "arvid-platform" };

const fakes = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: unknown }>,
  answers: {} as Record<string, unknown>,
  writes: [] as Array<{ path: string; content: string }>,
  relayStarts: [] as unknown[],
  relay: null as null | { create: () => void },
  sources: [] as Array<{ url: string; listeners: Array<(e: MessageEvent) => void> }>,
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async (path: string, content: string) => { fakes.writes.push({ path, content }); }),
  writeFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async () => { throw new Error("no file"); }),
}));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/d/") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn(), openUrl: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn(async () => new Response("{}", { status: 200 })) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emitTo: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.1.7") }));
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
import { _resetAccountStartForTests, noteStartAnswer } from "@/modules/capture/activity/direct/accountStart";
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
  fakes.calls.length = 0;
  fakes.writes.length = 0;
  fakes.relayStarts.length = 0;
  fakes.sources.length = 0;
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "unavailable", name: null, email: null, reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null, account: true },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
    arvid_connect_status_get: { site: "account.example.test", connected: true, connecting: false },
    meeting_stamp_get: { deviceId: DEVICE, owner: { kind: "arvid-account" }, madeWith: { transcript: PLATFORM, summary: PLATFORM, pictures: PLATFORM } },
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
  _resetAccountStartForTests();
  _resetAccountBalanceForTests();
});
afterEach(() => { cleanup(); localStorage.clear(); });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const meetingWrites = () => fakes.writes.filter((w) => w.path.endsWith("/meeting.json"));
const lastMeeting = () => {
  const w = meetingWrites().at(-1);
  return w ? (JSON.parse(w.content) as Record<string, unknown>) : null;
};

describe("an Arvid account meeting's meeting.json (open build)", () => {
  it("names the account, the person, this computer, private and the platform with the profile's number, and no vendor, through Stop", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
    fireEvent.click(screen.getByRole("button", { name: "In the room" }));
    const startButtons = screen.getAllByRole("button", { name: /start recording/i });
    fireEvent.click(startButtons[startButtons.length - 1]);
    await waitFor(() => expect(fakes.relayStarts.length).toBe(1));
    noteStartAnswer({ id: EVENT, access: ACCESS, hours: { balance_min: 142, warning: false }, photos: { left: 80 }, profile: "ceremony", owner: { account: "a-fjordlys", person: "17" }, profile_number: 4 });
    fakes.relay!.create();
    await waitFor(() => expect(fakes.sources.length).toBeGreaterThan(0));
    const onPlatform = { service: "arvid-platform", profile: 4 };
    await waitFor(() => expect(lastMeeting()?.madeWith).toEqual({ transcript: onPlatform, summary: onPlatform, pictures: onPlatform }), { timeout: 5000 });
    const meta = lastMeeting()!;
    expect(meta).toMatchObject({ eventId: EVENT, appVersion: "0.1.7", owner: { kind: "arvid-account", account: "a-fjordlys", person: "17" }, deviceId: DEVICE, visibility: "private" });
    // Stop: the fake relay's stop clears its event id and access, as the real one does; the last meeting.json, the one
    // with endedAt, still holds the account, the person, the event and the profile's number for all three outputs.
    fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
    await waitFor(() => expect(meetingWrites().some((w) => "endedAt" in JSON.parse(w.content))).toBe(true), { timeout: 5000 });
    await settle();
    const last = lastMeeting()!;
    expect(typeof last.endedAt).toBe("string");
    expect(last.eventId).toBe(EVENT);
    expect(last.owner).toEqual({ kind: "arvid-account", account: "a-fjordlys", person: "17" });
    expect(last.madeWith).toEqual({ transcript: onPlatform, summary: onPlatform, pictures: onPlatform });
    const all = meetingWrites().map((w) => w.content).join("");
    for (const never of ["\"model\"", "vendor", "region", "gemini", "Standard", "ceremony", KEY, ACCESS]) expect(all).not.toContain(never);
    expect(fakes.calls.filter((c) => c.cmd === "meeting_stamp_get")).toHaveLength(1);
  });
});
