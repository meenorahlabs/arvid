// @vitest-environment jsdom
// A whole meeting in the open build, with fakes for the Rust side and the
// sound: Start, two sides of live text, Stop, and what lands in the meeting
// folder (transcript.txt, summary_no.txt). The Activity, the caption, save and
// recap code are the real ones; only the Tauri calls, the filesystem and the
// audio graph are faked. Run only by vitest.open.config.ts, which resolves the
// .open twins.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

const fakes = vi.hoisted(() => ({
  writes: [] as Array<{ path: string; content: string }>,
  calls: [] as string[],
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  answers: {} as Record<string, unknown>,
  summaryText: "Et kort sammendrag av møtet.",
  onStop: null as null | (() => void),
  fakeNodes: false,
  binWrites: [] as string[],
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async (path: string, content: string) => { fakes.writes.push({ path, content }); }),
  writeFile: vi.fn(async (path: string) => { fakes.binWrites.push(path); }),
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
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: vi.fn(async (cmd: string) => {
    fakes.calls.push(cmd);
    if (cmd === "ai_summarize") return fakes.summaryText;
    if (cmd === "ai_live_stop") fakes.onStop?.();
    return fakes.answers[cmd];
  }),
}));
// No sound in jsdom: the graph is a stand-in that gives the session no nodes.
vi.mock("@/modules/capture/activity/direct/audioGraph", async (orig) => ({
  ...(await orig<typeof import("@/modules/capture/activity/direct/audioGraph")>()),
  buildAudioGraph: vi.fn(async (o: { dual: boolean }) => {
    // Stand-in nodes, for a test that looks at the recorders.
    const node = () => ({ port: { postMessage: vi.fn(), onmessage: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), start: vi.fn() }, disconnect: vi.fn() });
    return fakes.fakeNodes
      ? { node: node(), themNode: o.dual ? node() : null, stop: vi.fn() }
      : { node: null, themNode: null, stop: vi.fn() };
  }),
}));

import { MODULES } from "@/shell/registry";
import { Shell } from "@/shell/Shell";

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
  fakes.onStop = null;
  fakes.fakeNodes = false;
  fakes.binWrites.length = 0;
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "signedIn", name: "Ann", email: "ann@example.test", reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
    ai_live_start: undefined,
    ai_live_audio: undefined,
    ai_live_stop: undefined,
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
});
afterEach(() => { cleanup(); localStorage.clear(); });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const say = (leg: "you" | "them", kind: string, text: string) =>
  act(() => { fakes.handlers.get("ai:live")?.({ payload: { leg, kind, text } }); });
const fileText = (name: string) =>
  fakes.writes.filter((w) => w.path.endsWith(`/${name}`)).map((w) => w.content).join("");

describe("a whole meeting in the open build", () => {
  it("starts on the project's AI, writes the transcript and the summary, and never asks a gateway", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
    fireEvent.click(screen.getByRole("button", { name: "In the room" }));
    const startButtons = screen.getAllByRole("button", { name: /start recording/i });
    fireEvent.click(startButtons[startButtons.length - 1]);

    await waitFor(() => expect(fakes.calls).toContain("ai_live_start"));
    await waitFor(() => expect(fakes.handlers.has("ai:live")).toBe(true));
    await settle();

    await say("you", "interim", "Hei");
    await say("you", "final", "Hei, velkommen til møtet.");
    await say("you", "final", "Vi starter med status.");
    await settle();

    fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
    await waitFor(() => expect(fileText("summary_no.txt")).toContain("Et kort sammendrag"), { timeout: 5000 });

    expect(fileText("transcript.txt")).toContain("Hei, velkommen til møtet.");
    expect(fileText("transcript.txt")).toContain("Vi starter med status.");
    expect(fakes.calls.indexOf("ai_live_stop")).toBeLessThan(fakes.calls.indexOf("ai_summarize"));
    expect(fakes.calls).not.toContain("ai_describe_image");
    // No storage is configured: the sync hook asked, was told no, and uploaded nothing.
    expect(fakes.calls).toContain("storage_sync_status");
    expect(fakes.calls).not.toContain("storage_sync_folder");
    expect(fakes.calls).not.toContain("storage_sync_sweep");
  });

  it("marks the meeting as the open build's and keeps every file in the Arvid folder", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
    fireEvent.click(screen.getByRole("button", { name: "In the room" }));
    const startButtons = screen.getAllByRole("button", { name: /start recording/i });
    fireEvent.click(startButtons[startButtons.length - 1]);
    await waitFor(() => expect(fakes.handlers.has("ai:live")).toBe(true));
    await settle();
    await say("you", "final", "Hei, velkommen.");
    await settle();

    fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
    await waitFor(() => expect(fileText("summary_no.txt")).toContain("Et kort sammendrag"), { timeout: 5000 });

    expect(fileText("meeting.json")).toContain('"recordedBy": "arvid-open"');
    expect(fakes.writes.length).toBeGreaterThan(0);
    // Meeting files go under Arvid/events/; the other writes (trace, notes
    // draft) stay inside the Arvid folder.
    for (const w of fakes.writes) expect(w.path.startsWith("Arvid/"), w.path).toBe(true);
    for (const w of fakes.writes.filter((x) => /(meeting\.json|transcript\.txt)$/.test(x.path))) {
      expect(w.path.startsWith("Arvid/events/"), w.path).toBe(true);
    }
  });

  it("writes the words the transcriber flushes at Stop to transcript.txt", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
    fireEvent.click(screen.getByRole("button", { name: "In the room" }));
    const startButtons = screen.getAllByRole("button", { name: /start recording/i });
    fireEvent.click(startButtons[startButtons.length - 1]);
    await waitFor(() => expect(fakes.handlers.has("ai:live")).toBe(true));
    await settle();

    await say("you", "final", "Første linje.");
    await settle();
    // The last line only comes out of the transcriber's flush at Stop.
    fakes.onStop = () => { fakes.handlers.get("ai:live")?.({ payload: { leg: "you", kind: "final", text: "Takk for i dag." } }); };
    fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
    await waitFor(() => expect(fileText("summary_no.txt")).toContain("Et kort sammendrag"), { timeout: 5000 });

    expect(fileText("transcript.txt")).toContain("Første linje.");
    expect(fileText("transcript.txt")).toContain("Takk for i dag.");
  });

  it("in a two-party meeting the last chunk of each recorder lands in its own file, and no audio_source.mp3 appears", async () => {
    fakes.fakeNodes = true;
    // The recorder worker, as far as the hook sees it: it answers a stop with its last chunk.
    const workers: Array<{ onmessage: ((e: { data: unknown }) => void) | null }> = [];
    class FakeWorker {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      constructor() { workers.push(this); }
      postMessage(msg: { type: string }) {
        if (msg.type === "stop") {
          // A real worker answers later, after the commit that asked: by then
          // the recorder's path effect has run again.
          setTimeout(() => {
            this.onmessage?.({ data: { type: "chunk", bytes: new Uint8Array([1, 2, 3]) } });
            this.onmessage?.({ data: { type: "stopped" } });
          }, 0);
        }
      }
      terminate() {}
    }
    vi.stubGlobal("Worker", FakeWorker);
    try {
      render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
      await settle();
      fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
      fireEvent.click(screen.getByRole("button", { name: "Online call" }));
      fireEvent.click(screen.getAllByRole("button", { name: "English" }).at(-1)!);
      const startButtons = screen.getAllByRole("button", { name: /start recording/i });
      fireEvent.click(startButtons[startButtons.length - 1]);
      await waitFor(() => expect(workers.length).toBe(2));
      await say("you", "final", "Hei.");
      await settle();

      fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
      await waitFor(() => expect(fileText("summary_no.txt")).toContain("Et kort sammendrag"), { timeout: 5000 });
      await settle();

      const names = fakes.binWrites.map((p) => p.split("/").pop());
      expect(names).toContain("audio_you.mp3");
      expect(names).toContain("audio_them.mp3");
      expect(names).not.toContain("audio_source.mp3");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
