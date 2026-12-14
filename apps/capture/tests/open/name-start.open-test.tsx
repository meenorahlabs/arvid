// @vitest-environment jsdom
// A start on an Arvid account that is stopped before the relay is live, in the
// open build: the title box is free and the typed fields stay, nothing is written
// under events/ (no arvid-account.json either, even with the event id already
// known), and a start that goes live writes the mark. Fakes as
// account-session.open-test.tsx. Run only by vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ACCESS = "acc-test";
const EVENT = "m-0123456789abcdef0123456789abcdef";

const fakes = vi.hoisted(() => ({
  writes: [] as Array<{ path: string; content: string }>,
  files: new Map<string, string>(),
  answers: {} as Record<string, unknown>,
  relayStarts: [] as unknown[],
  relay: null as null | { early: () => void; create: () => void; fail: () => void },
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async (path: string) => { fakes.writes.push({ path, content: "<mkdir>" }); }),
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
        early: () => act(() => { setEventId(EVENT); setAccess(ACCESS); }),
        create: () => act(() => { setEventId(EVENT); setAccess(ACCESS); setState("live"); }),
        fail: () => act(() => { setState("disconnected"); setEventId(null); setAccess(null); }),
      };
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

class FakeEventSource {
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_url: string) {}
  addEventListener() {}
  removeEventListener() {}
  close() {}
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
  fakes.relayStarts.length = 0;
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "signedIn", name: "Ann", email: "ann@example.test", reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null, account: true },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
});
afterEach(() => { cleanup(); localStorage.clear(); });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const underEvents = () => fakes.writes.filter((w) => w.path.includes("/events/")).map((w) => w.path);
const title = () => screen.getByRole("textbox", { name: /meeting title/i }) as HTMLInputElement;
const participants = () => screen.getByRole("textbox", { name: /participants/i }) as HTMLInputElement;

async function pressStart(n: number) {
  fireEvent.click(screen.getAllByRole("button", { name: /start meeting/i })[0]);
  if (n === 1) fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const buttons = screen.getAllByRole("button", { name: /start meeting/i });
  fireEvent.click(buttons[buttons.length - 1]);
  await waitFor(() => expect(fakes.relayStarts.length).toBe(n));
}

describe("a stopped start on an Arvid account (open build)", () => {
  it("(h) the box is free and the fields kept, nothing is written under events/ and no arvid-account.json; a live start writes the mark", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    fireEvent.change(title(), { target: { value: "Alpha" } });
    fireEvent.change(participants(), { target: { value: "Ann" } });
    await pressStart(1);
    fakes.relay!.early();                  // the event id is known, the relay is not live
    await settle();
    expect(title().readOnly).toBe(false);
    fakes.relay!.fail();                   // refused before it went live
    await settle();
    await act(async () => { await new Promise((r) => setTimeout(r, 700)); });

    expect(title().readOnly).toBe(false);
    expect(title().value).toBe("Alpha");
    expect(participants().value).toBe("Ann");
    expect(underEvents()).toEqual([]);
    expect(fakes.writes.some((w) => w.path.endsWith("/arvid-account.json"))).toBe(false);

    await pressStart(2);
    fakes.relay!.create();                 // live
    await settle();
    await waitFor(() => expect(fakes.writes.some((w) => w.path.endsWith("/arvid-account.json"))).toBe(true));
    const mark = fakes.writes.find((w) => w.path.endsWith("/arvid-account.json"))!;
    expect(JSON.parse(mark.content)).toEqual({ arvidAccount: true, eventId: EVENT });
    expect(mark.path).toMatch(/\/events\/alpha_/);
  });
});
