// @vitest-environment jsdom
// An Arvid account meeting on credits in the open build, through the real
// Activity and View: the creation answer's credits block (put in the holder
// here as the tap does; the tap itself is create-tap.open-test.ts) gives
// "2,170 credits left · about 217 min"; each described photo's photos left
// takes a photo's credits and a raise gives them back; below 0 the credits
// with "Top up", which opens the account's Billing page; a Start refused with
// 402 says "Not enough credits …" with the same button; a meeting the server
// ended at the limit says so on its recap in credits; without a block the
// line is today's. Fakes
// for the Rust side, the sound, the core relay hook and the browser's
// EventSource, as account-session.open-test.tsx. Run only by
// vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor, within } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";
const BILLING = "https://account.example.test/account/billing";
const NO_CREDITS = "Not enough credits to start a meeting. Top up in Billing.";
const CREDITS = { left: 2170, minute: 10, photo: 10, limit: 600 };

const fakes = vi.hoisted(() => ({
  files: new Map<string, string>(),
  calls: [] as Array<{ cmd: string; args: unknown }>,
  answers: {} as Record<string, unknown>,
  relayStarts: [] as unknown[],
  relay: null as null | { create: () => void; fail: () => void },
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
    if (cmd === "arvid_account_get") return { server: SERVER, key: KEY };
    return fakes.answers[cmd];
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
        fail: () => act(() => {
          o.onTrace?.("startup_step", { step: "create_event", at: "error", kind: "http", status: 402 });
          setError("Event creation failed (402)"); setState("disconnected");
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
  fakes.files.clear();
  fakes.calls.length = 0;
  fakes.relayStarts.length = 0;
  fakes.sources.length = 0;
  fakes.opened.length = 0;
  fakes.nextId = 1;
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
const final = (text: string) => frame({ type: "transcript", text, isFinal: true, id: fakes.nextId, ts: Date.now() });

/** The Capture screen, In the room, Start: the relay hook is asked to start. */
async function pressStart() {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.relayStarts.length).toBe(1));
}

/** Start an account meeting whose creation answer (read at `at`) adds `extra` to today's figures. */
async function startMeeting(extra: Record<string, unknown>, at = Date.now()) {
  await pressStart();
  readCreateAnswer({ id: EVENT, hours: { balance_min: 277, warning: false }, photos: { left: 277 }, ...extra }, at);
  fakes.relay!.create();
  await waitFor(() => expect(fakes.sources.length).toBeGreaterThan(0));
  await settle();
}

describe("an Arvid account meeting on credits (open build)", () => {
  it("the creation answer's credits first: \"2,170 credits left · about 217 min\", and no photos beside them", async () => {
    await startMeeting({ credits: CREDITS });
    expect(screen.getByText("2,170 credits left · about 217 min")).toBeTruthy();
    expect(screen.queryByText(/minutes? ·|photos? left|min left/)).toBeNull();
    const part = document.querySelector<HTMLElement>('[data-slot="session-part"]')!;
    expect(within(part).getByText("2,170 credits left · about 217 min"), "on the top bar's second line").toBeTruthy();
    expect(document.querySelector('[data-slot="live-bar"]'), "the row above the images holds nothing else, so it is not drawn").toBeNull();
    expect(screen.queryByRole("button", { name: "Live" }), "one tab is no choice").toBeNull();
    expect(document.querySelector('[data-slot="capture-header"]'), "during a meeting the header row is drawn only with its tabs").toBeNull();
  });

  it("the minutes gone and each described photo take their credits; a raise gives them back", async () => {
    await startMeeting({ credits: CREDITS }, Date.now() - 61_000);
    expect(screen.getByText("2,160 credits left · about 216 min")).toBeTruthy();
    act(() => { notePhotosLeft(EVENT, 274); });
    expect(screen.getByText("2,130 credits left · about 213 min")).toBeTruthy();
    act(() => { notePhotosLeft(EVENT, 474); });
    expect(screen.getByText("4,130 credits left · about 413 min")).toBeTruthy();
  });

  it("below 0: the credits, and \"Top up\" opens the account's Billing page", async () => {
    await startMeeting({ credits: { ...CREDITS, left: -120 } });
    expect(screen.getByText("−120 credits · recording goes on for up to 48 min more")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/min over|about \d/);
    fireEvent.click(screen.getByRole("button", { name: "Top up" }));
    await waitFor(() => expect(fakes.opened).toEqual([BILLING]));
  });

  it("a Start refused with 402 (no credits block was ever read): \"Not enough credits …\" and \"Top up\", which opens Billing; no meeting", async () => {
    await pressStart();
    fakes.relay!.fail();
    await waitFor(() => expect(screen.getByText(NO_CREDITS)).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/no minutes left|about \d/);
    fireEvent.click(screen.getByRole("button", { name: "Top up" }));
    await waitFor(() => expect(fakes.opened).toEqual([BILLING]));
    expect(fakes.sources).toEqual([]);
  });

  it("a meeting the server ended at the limit: the recap says recording stopped at −600 credits", async () => {
    await startMeeting({ credits: { ...CREDITS, left: 10 } }, Date.now() - 61 * 60_000);
    expect(screen.getByText("−600 credits · recording stops now")).toBeTruthy();
    await final("Hei.");
    await frame({ type: "stream_ended" });
    await frame({ type: "event_end", reason: "max_duration" });
    await waitFor(() => expect(screen.getByText("Recording stopped at −600 credits. Top up to record again.")).toBeTruthy(), { timeout: 5000 });
  });

  it("the same end with credits well above the limit (the two-hour cap): today's recap, no stop words", async () => {
    await startMeeting({ credits: CREDITS });
    await final("Hei.");
    await frame({ type: "stream_ended" });
    await frame({ type: "event_end", reason: "max_duration" });
    await waitFor(() => expect(screen.getByText("✓ Meeting saved")).toBeTruthy(), { timeout: 5000 });
    expect(screen.queryByText(/Recording stopped/)).toBeNull();
  });

  it("without a credits block: today's line, word for word, and the open seam knows the 402's words", async () => {
    await startMeeting({}, Date.now() - 61_000);
    expect(screen.getByText("276 minutes · 277 photos left")).toBeTruthy();
    expect(screen.queryByText(/credits left|credits ·/)).toBeNull();
    const noCreditsToStart = (seam as unknown as { noCreditsToStart: (e: string | null) => boolean }).noCreditsToStart;
    expect(noCreditsToStart(NO_CREDITS)).toBe(true);
    expect(noCreditsToStart("Event creation failed (402)")).toBe(false);
  });
});
