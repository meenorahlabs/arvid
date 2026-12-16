// @vitest-environment jsdom
// A whole meeting on an Arvid account in the open build, with fakes for the Rust
// side, the sound, the core relay hook and the browser's EventSource. The
// Activity, the caption, save and recap code are the real ones. What it pins:
// the live text comes after Stop (the holder outlives the relay's own clear),
// the Upload tab and the translation select are gone, the meeting folder has the
// account mark, and neither the key, the access token nor the server address is
// in any file written or any text on screen. Run only by vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";

const fakes = vi.hoisted(() => ({
  writes: [] as Array<{ path: string; content: string }>,
  files: new Map<string, string>(),
  calls: [] as Array<{ cmd: string; args: unknown }>,
  answers: {} as Record<string, unknown>,
  relayStarts: [] as unknown[],
  relay: null as null | { create: () => void; fail: () => void },
  sources: [] as Array<{ url: string; listeners: Array<(e: MessageEvent) => void> }>,
  fetches: [] as Array<{ url: string; init?: RequestInit }>,
  nextId: 1,
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async (path: string, content: string, o?: { append?: boolean }) => {
    fakes.writes.push({ path, content });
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
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: vi.fn(async (url: string, init?: RequestInit) => { fakes.fetches.push({ url, init }); return new Response("{}", { status: 200 }); }),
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
// The core relay hook, as far as the session sees it: it records its start
// options, and it clears its event id and token on stop(), as the real hook does.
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
  fakes.writes.length = 0;
  fakes.files.clear();
  fakes.calls.length = 0;
  fakes.relayStarts.length = 0;
  fakes.sources.length = 0;
  fakes.fetches.length = 0;
  fakes.nextId = 1;
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "signedIn", name: "Ann", email: "ann@example.test", reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null, account: true },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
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
const savedPosts = () => fakes.fetches.filter((f) => f.url.endsWith("/saved"));
const fileText = (name: string) => fakes.writes.filter((w) => w.path.endsWith(`/${name}`)).map((w) => w.content).join("");

async function startMeeting() {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.relayStarts.length).toBe(1));
  fakes.relay!.create();
  await waitFor(() => expect(fakes.sources.length).toBeGreaterThan(0));
}

describe("a whole meeting on an Arvid account in the open build", () => {
  it("starts the relay on the account, reads the live text with the token, and writes the files after Stop", async () => {
    await startMeeting();
    expect(fakes.relayStarts[0]).toMatchObject({ baseUrl: SERVER, customerToken: KEY, targetLanguages: [], pipeline: "meeting" });
    expect(fakes.sources.at(-1)!.url).toBe(`${SERVER}/api/events/${EVENT}/stream?access=${ACCESS}`);
    expect(fakes.calls.map((c) => c.cmd)).not.toContain("ai_live_start");

    await final("Hei, velkommen til møtet.");
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
    await settle();
    // After Stop the relay's own event id is gone; the stream stays open.
    await final("Takk for i dag.");
    await frame({ type: "summary", lang: "no", text: "Et kort sammendrag av møtet." });
    await frame({ type: "event_end" });
    await waitFor(() => expect(fileText("summary_no.txt")).toContain("Et kort sammendrag"), { timeout: 5000 });
    await settle();

    expect(fileText("transcript.txt")).toContain("Hei, velkommen til møtet.");
    expect(fileText("transcript.txt")).toContain("Takk for i dag.");
    const mark = fakes.writes.find((w) => w.path.endsWith("/arvid-account.json"));
    expect(mark).toBeDefined();
    expect(JSON.parse(mark!.content)).toEqual({ arvidAccount: true, eventId: EVENT });

    // A clean end (ids 1 to n, then event_end with n + 1) and every line on disk: "saved" once, with the key.
    await waitFor(() => expect(savedPosts().length).toBe(1), { timeout: 6000 });
    expect(savedPosts()[0].url).toBe(`${SERVER}/api/events/${EVENT}/saved`);
    expect((savedPosts()[0].init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    await waitFor(() => expect(JSON.parse([...fakes.files].find(([p]) => p.endsWith("/arvid-account.json"))![1]).savedAt).toBeDefined());
  });

  it("sends no \"saved\" when a frame was skipped, or when the end carries no id", async () => {
    await startMeeting();
    await final("Hei.");
    fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
    await settle();
    fakes.nextId += 1;                                  // one frame never arrived
    await final("Takk for i dag.");
    await frame({ type: "summary", lang: "no", text: "Sammendrag." });
    await frame({ type: "event_end" });
    await waitFor(() => expect(fileText("summary_no.txt")).toContain("Sammendrag"), { timeout: 5000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 1500)); });
    expect(savedPosts()).toEqual([]);
  });

  it("hides the Upload tab and the translation select", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture", params: { view: "upload" } }} />);
    await settle();
    expect(screen.queryByRole("button", { name: /upload a file/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
    fireEvent.click(screen.getByRole("button", { name: "Online call" }));
    expect(screen.queryByLabelText(/translate to/i)).toBeNull();
  });

  it("without an account the same screens still show the Upload tab and the translation select", async () => {
    fakes.answers.ai_status_get = { ready: true, reason: null };
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    expect(screen.getByRole("button", { name: /upload a file/i })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
    fireEvent.click(screen.getByRole("button", { name: "Online call" }));
    expect(screen.getByLabelText(/translate to/i)).toBeTruthy();
  });

  it("never puts the key, the access token or the server address in a file or on the screen", async () => {
    await startMeeting();
    await final("Hei.");
    fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
    await settle();
    await frame({ type: "summary", lang: "no", text: "Sammendrag." });
    await frame({ type: "event_end" });
    await waitFor(() => expect(fileText("summary_no.txt")).toContain("Sammendrag"), { timeout: 5000 });
    await settle();
    for (const w of fakes.writes) {
      for (const secret of [KEY, ACCESS, "gw.example.test"]) expect(`${w.path}\n${w.content}`, `${w.path} holds ${secret}`).not.toContain(secret);
    }
    for (const secret of [KEY, ACCESS, "gw.example.test"]) expect(document.body.textContent ?? "").not.toContain(secret);
  });

  it("a 402 on Start shows the plain words and no meeting", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
    fireEvent.click(screen.getByRole("button", { name: "In the room" }));
    const startButtons = screen.getAllByRole("button", { name: /start recording/i });
    fireEvent.click(startButtons[startButtons.length - 1]);
    await waitFor(() => expect(fakes.relayStarts.length).toBe(1));
    fakes.relay!.fail();
    await waitFor(() => expect(document.body.textContent).toContain("Not enough credits to start a meeting. Top up in Billing."));
    expect(fakes.sources).toEqual([]);
  });
});
