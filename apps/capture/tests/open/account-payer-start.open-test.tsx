// @vitest-environment jsdom
// A Start refused because the credits that pay for the account's meetings
// can't be used right now, in the open build, through the real Activity and
// View, core's own createRelayEvent and the app's create tap. The meeting
// server answers 402 {"error": "payer_unavailable", "payer": "Kari Nordmann"}
// and the screen says "Kari Nordmann's credits can't be used right now. Ask
// Kari Nordmann." with "Use my own credits for this meeting" and no "Top up".
// The button starts at once with "credits": "own" on the create; a 503 to it
// keeps the flag for the next press of Start, and "This meeting will use your
// own credits." shows while it is held; the next press carries it again and
// its 200 ends it. No answer at all keeps it the same way; any other answer
// ends it. A Start refused for the account's own credits is today's. Neither
// the name nor any word of the refused body is in a file written. Fakes as
// account-paid.open-test.tsx. Run only by vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor, within } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";
const NAME = "Kari Nordmann";
const OWN_ANSWER = {
  id: EVENT, hours: { balance_min: 277, warning: false }, photos: { left: 277 }, access: ACCESS,
  credits: { left: 2170, minute: 10, photo: 10, limit: 600 },
};
const REFUSED = { error: "payer_unavailable", message: "SENTINEL message", payer: NAME };
const PAYER_LINE = "Kari Nordmann's credits can't be used right now. Ask Kari Nordmann.";
const USE_OWN = "Use my own credits for this meeting";
const HELD = "This meeting will use your own credits.";
const FAILED = "Arvid could not start the meeting. Try Start again.";
const NO_CREDITS = "Not enough credits to start a meeting. Top up in Billing.";

const fakes = vi.hoisted(() => ({
  files: new Map<string, string>(),
  calls: [] as Array<{ cmd: string; args: unknown }>,
  answers: {} as Record<string, unknown>,
  createAnswers: [] as Array<{ status: number; body: unknown } | "network">,
  creates: [] as string[],
  sources: [] as Array<{ url: string; listeners: Array<(e: MessageEvent) => void> }>,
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
// The plugin's fetch: each create answers the next of the test's answers ("network" throws as a
// failed fetch does; none left: the own meeting's 200); every other call 200 "{}".
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST" && new URL(url).pathname === "/api/events") {
      fakes.creates.push(String(init.body));
      const next = fakes.createAnswers.shift() ?? { status: 200, body: OWN_ANSWER };
      if (next === "network") throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(next.body), { status: next.status, headers: { "Content-Type": "application/json" } });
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
import * as tap from "@/modules/capture/activity/direct/createTap";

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
  fakes.createAnswers = [];
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "signedIn", name: "Ann", email: "ann@example.test", reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null, account: true },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
    arvid_connect_status_get: { site: "account.example.test", connected: true, connecting: false },
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
  _resetAccountBalanceForTests();
  tap._resetCreateTapForTests?.();
});
afterEach(() => { cleanup(); localStorage.clear(); });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const written = () => [...fakes.files.entries()].map(([p, t]) => `${p}\n${t}`).join("\n");
const bodies = () => fakes.creates.map((b) => JSON.parse(b) as Record<string, unknown>);

async function openScreen() {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
}

/** Open the box with the arrow beside Start, In the room, the box's Start: the `n`th create goes out. */
async function pressStart(n: number) {
  fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.creates.length).toBe(n));
}

/** The first Start, refused for the other account's credits, then the button: the second create goes out. */
async function refusedThenOwn() {
  await openScreen();
  await pressStart(1);
  await waitFor(() => expect(screen.getByRole("button", { name: USE_OWN })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: USE_OWN }));
  await waitFor(() => expect(fakes.creates.length).toBe(2));
}

describe("a Start refused for its language (open build)", () => {
  const LANGUAGE = "This language can't be used right now. Choose another.";
  const refusedAs = (error: string) => ({ status: 422, body: { error, message: "SENTINEL message" } });

  it("one sentence and no Top up, no word of the refusal in a file, and the next Start starts", async () => {
    fakes.createAnswers = [refusedAs("language_not_offered"), { status: 200, body: OWN_ANSWER }];
    await openScreen();
    await pressStart(1);
    await waitFor(() => expect(screen.getByText(LANGUAGE)).toBeTruthy());
    expect([screen.queryByText(FAILED), screen.queryByRole("button", { name: "Top up" }), screen.queryByRole("button", { name: USE_OWN })]).toEqual([null, null, null]);
    await waitFor(() => expect(fakes.files.size).toBeGreaterThan(0));
    await settle();
    expect(written()).not.toMatch(/language_not_offered|SENTINEL/);
    await pressStart(2);
    await waitFor(() => expect(screen.getByText("2,170 credits left · about 217 min")).toBeTruthy());
    expect(screen.queryByText(LANGUAGE)).toBeNull();
  });

  it("another refusal with the same number, after one for the language, says what it always said", async () => {
    fakes.createAnswers = [refusedAs("language_not_offered"), refusedAs("plan_limit")];
    await openScreen();
    await pressStart(1);
    await waitFor(() => expect(screen.getByText(LANGUAGE)).toBeTruthy());
    await pressStart(2);
    await waitFor(() => expect(screen.getByText(FAILED)).toBeTruthy());
    expect(screen.queryByText(LANGUAGE)).toBeNull();
  });
});

describe("a Start refused for the other account's credits (open build)", () => {
  it("the one sentence with the name and the button; no Top up; no word of the refusal in a file", async () => {
    fakes.createAnswers = [{ status: 402, body: REFUSED }];
    await openScreen();
    await pressStart(1);
    await waitFor(() => expect(screen.getByText(PAYER_LINE)).toBeTruthy());
    expect(screen.getByRole("button", { name: USE_OWN })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
    expect(screen.queryByText(NO_CREDITS)).toBeNull();
    expect(screen.queryByText(HELD)).toBeNull();
    expect(bodies()[0]).not.toHaveProperty("credits");
    await waitFor(() => expect(fakes.files.size).toBeGreaterThan(0));
    await settle();
    expect(written()).not.toMatch(/Kari|payer_unavailable|SENTINEL/);
  });

  it("the button starts with \"credits\": \"own\"; a 503 keeps it, shown in a line; the next press carries it again and its 200 ends it", async () => {
    fakes.createAnswers = [{ status: 402, body: REFUSED }, { status: 503, body: { error: "unavailable" } }, { status: 200, body: OWN_ANSWER }];
    await refusedThenOwn();
    await waitFor(() => expect(screen.getByText(FAILED)).toBeTruthy());
    expect(screen.getByText(HELD)).toBeTruthy();
    expect(screen.queryByText(PAYER_LINE)).toBeNull();
    await pressStart(3);
    await waitFor(() => expect(screen.getByText("2,170 credits left · about 217 min")).toBeTruthy());
    expect(screen.queryByText(HELD)).toBeNull();
    const [first, second, third] = bodies();
    expect(first).not.toHaveProperty("credits");
    expect(second).toEqual({ ...first, credits: "own" });
    expect(third).toEqual({ ...first, credits: "own" });
  });

  it("no answer at all keeps it like a 503", async () => {
    fakes.createAnswers = [{ status: 402, body: REFUSED }, "network", { status: 200, body: OWN_ANSWER }];
    await refusedThenOwn();
    await waitFor(() => expect(screen.getByText(FAILED)).toBeTruthy());
    expect(screen.getByText(HELD)).toBeTruthy();
    await pressStart(3);
    await waitFor(() => expect(screen.getByText("2,170 credits left · about 217 min")).toBeTruthy());
    expect(bodies()[2]).toMatchObject({ credits: "own" });
    expect(screen.queryByText(HELD)).toBeNull();
  });

  it("any other answer ends it: a 402 for the account's own credits says today's words, and the next press goes without it", async () => {
    fakes.createAnswers = [{ status: 402, body: REFUSED }, { status: 402, body: { error: "hours_used_up" } }, { status: 200, body: OWN_ANSWER }];
    await refusedThenOwn();
    await waitFor(() => expect(screen.getByText(NO_CREDITS)).toBeTruthy());
    expect(screen.getByRole("button", { name: "Top up" })).toBeTruthy();
    expect(screen.queryByText(HELD)).toBeNull();
    expect(screen.queryByRole("button", { name: USE_OWN })).toBeNull();
    await pressStart(3);
    await waitFor(() => expect(screen.getByText("2,170 credits left · about 217 min")).toBeTruthy());
    expect(bodies()[1]).toMatchObject({ credits: "own" });
    expect(bodies()[2]).not.toHaveProperty("credits");
  });

  it("a Start refused for the account's own credits is today's: \"Not enough credits …\" and Top up, no button of its own", async () => {
    fakes.createAnswers = [{ status: 402, body: { error: "hours_used_up" } }];
    await openScreen();
    await pressStart(1);
    await waitFor(() => expect(screen.getByText(NO_CREDITS)).toBeTruthy());
    expect(screen.getByRole("button", { name: "Top up" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: USE_OWN })).toBeNull();
    expect(screen.queryByText(HELD)).toBeNull();
  });
});

describe("\"Use my own credits\" after a change in the box (open build)", () => {
  it.each([["nothing saved for them", null]])("with a choice missing it starts nothing and opens the box: %s", async (_what, their) => {
    if (their) localStorage.setItem("arvid-capture.theirLang", their);
    fakes.createAnswers = [{ status: 402, body: REFUSED }, { status: 200, body: OWN_ANSWER }];
    await openScreen();
    await pressStart(1);
    await waitFor(() => expect(screen.getByRole("button", { name: USE_OWN })).toBeTruthy());
    const box = () => screen.queryByRole("dialog", { name: "Meeting setup" });
    fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Online call" }));
    fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
    expect(box()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: USE_OWN }));
    await settle();
    expect([fakes.creates.length, box() !== null, screen.queryByText(HELD)]).toEqual([1, true, null]);
    fireEvent.click(within(screen.getByRole("group", { name: "They speak" })).getByRole("button", { name: "English" }));
    fireEvent.click(screen.getByRole("button", { name: USE_OWN }));
    await waitFor(() => expect(fakes.creates.length).toBe(2));
    expect(bodies()[1]).toMatchObject({ credits: "own" });
    expect(fakes.creates[1]).toContain('"en"');
  });

  it("what they spoke last is pressed in the box: after a change to an online call it starts at once with it", async () => {
    localStorage.setItem("arvid-capture.theirLang", "de");
    fakes.createAnswers = [{ status: 402, body: REFUSED }, { status: 200, body: OWN_ANSWER }];
    await openScreen();
    await pressStart(1);
    await waitFor(() => expect(screen.getByRole("button", { name: USE_OWN })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Online call" }));
    fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
    fireEvent.click(screen.getByRole("button", { name: USE_OWN }));
    await waitFor(() => expect(fakes.creates.length).toBe(2));
    expect(bodies()[1]).toMatchObject({ credits: "own" });
    expect(fakes.creates[1]).toContain('"de"');
  });
});
