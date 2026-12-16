// @vitest-environment jsdom
// A meeting in the open build on the company's own Google cloud: its meeting.json carries the stamp Rust gave at
// Start (this computer, the signed-in owner, private, the services and models), read once; a sign-in change during
// the meeting does not change it; a refused read still gives a private meeting. Fakes for the Rust side, the sound and
// the filesystem as session.open-test.tsx. Run only by vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

const fakes = vi.hoisted(() => ({
  writes: [] as Array<{ path: string; content: string }>,
  calls: [] as string[],
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  answers: {} as Record<string, unknown>,
  stampRefused: false,
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async (path: string, content: string) => { fakes.writes.push({ path, content }); }),
  writeFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async () => { throw new Error("no draft"); }),
}));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/d/") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, h: (e: { payload: unknown }) => void) => {
    fakes.handlers.set(name, h);
    return () => { if (fakes.handlers.get(name) === h) fakes.handlers.delete(name); };
  }),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.1.7") }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: vi.fn(async (cmd: string) => {
    fakes.calls.push(cmd);
    if (cmd === "ai_summarize") return "Et kort sammendrag av møtet.";
    if (cmd === "meeting_stamp_get" && fakes.stampRefused) throw new Error("Only the main window can read the meeting stamp");
    return fakes.answers[cmd];
  }),
}));
vi.mock("@/modules/capture/activity/direct/audioGraph", async (orig) => ({
  ...(await orig<typeof import("@/modules/capture/activity/direct/audioGraph")>()),
  buildAudioGraph: vi.fn(async () => ({ node: null, themNode: null, stop: vi.fn() })),
}));

import { MODULES } from "@/shell/registry";
import { Shell } from "@/shell/Shell";

const DEVICE = "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a";
const OLA_OWNER = { kind: "google", id: "google:1047", email: "ola@fjordlys.example", company: "fjordlys.example" };
const MADE = {
  transcript: { service: "google-vertex", model: "gemini-3.5-transcribe-live" },
  summary: { service: "google-vertex", model: "gemini-3.5-flash" },
  pictures: { service: "google-vertex", model: "gemini-3.5-flash" },
};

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
  fakes.calls.length = 0;
  fakes.handlers.clear();
  fakes.stampRefused = false;
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "signedIn", name: "Ola", email: "ola@fjordlys.example", reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
    meeting_stamp_get: { deviceId: DEVICE, owner: OLA_OWNER, madeWith: MADE },
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
});
afterEach(() => { cleanup(); localStorage.clear(); });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const say = (text: string) => act(() => { fakes.handlers.get("ai:live")?.({ payload: { leg: "you", kind: "final", text } }); });
const lastMeeting = () => {
  const w = fakes.writes.filter((x) => x.path.endsWith("/meeting.json")).at(-1);
  return w ? (JSON.parse(w.content) as Record<string, unknown>) : null;
};

async function meeting(during?: () => void) {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  const startButtons = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(startButtons[startButtons.length - 1]);
  await waitFor(() => expect(fakes.handlers.has("ai:live")).toBe(true));
  await settle();
  await say("Hei, velkommen.");
  during?.();
  await say("Vi starter med status.");
  await settle();
  fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
  await waitFor(() => expect(fakes.writes.some((w) => w.path.endsWith("/summary_no.txt"))).toBe(true), { timeout: 5000 });
  await settle();
}

describe("the meeting stamp in the open build's meeting.json", () => {
  it("carries this computer, the signed-in owner, private and what made it, read once at Start", async () => {
    await meeting(() => {
      fakes.answers.meeting_stamp_get = { deviceId: DEVICE, owner: { kind: "google", id: "google:2093", email: "per@fjordlys.example" }, madeWith: MADE };
    });
    expect(lastMeeting()).toMatchObject({ schemaVersion: 2, appVersion: "0.1.7", recordedBy: "arvid-open", owner: OLA_OWNER, deviceId: DEVICE, visibility: "private", madeWith: MADE });
    expect(fakes.calls.filter((c) => c === "meeting_stamp_get")).toHaveLength(1);
    expect(fakes.writes.filter((w) => w.path.endsWith("/meeting.json")).map((w) => w.content).join("")).not.toContain("per@fjordlys.example");
  });

  it("a refused read still writes a private meeting with nothing guessed", async () => {
    fakes.stampRefused = true;
    await meeting();
    const meta = lastMeeting()!;
    expect(meta.visibility).toBe("private");
    expect(["owner", "deviceId", "madeWith"].filter((k) => k in meta)).toEqual([]);
  });
});
