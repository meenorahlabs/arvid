// @vitest-environment jsdom
// The open build as a user sees it: Capture and Meetings are its modules, the Capture
// view has no "From a link" tab, and the floating panel has three tabs and no
// Arvid Help. Run only by vitest.open.config.ts, which resolves the .open
// twins; under the full config these imports would reach the full files.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

// The Tauri stubs the shell needs to mount (same surface as shell.test.tsx).
vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async () => { throw new Error("no draft"); }),
}));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/d/") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
// The open build asks Rust two things when it mounts: the sign-in's status
// (the shell) and whether AI can be used (the meeting's ready flag). Idle, with
// no project set, so the view is looked at as a first launch sees it.
const answers = vi.hoisted(() => ({
  login_status_get: {
    supported: true, configured: true, status: "signedOut",
    name: null, email: null, reason: null, lastError: null,
  },
  ai_status_get: { ready: false, reason: "Sign in in Settings to use AI" },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => (answers as Record<string, unknown>)[cmd]),
}));

import { MODULES } from "@/shell/registry";
import { Shell } from "@/shell/Shell";
import { PanelView } from "@/modules/capture/panel/PanelView";
import { makeT } from "@/shell/services";
import type { PanelSnapshot } from "@/modules/capture/lib/panelBridge";

Object.defineProperty(navigator, "mediaDevices", {
  configurable: true,
  value: {
    getUserMedia: vi.fn().mockRejectedValue(new Error("no perm")),
    enumerateDevices: vi.fn().mockResolvedValue([]),
  },
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  answers.ai_status_get = { ready: false, reason: "Sign in in Settings to use AI" };
});

const settle = () => act(async () => {});

describe("the open build", () => {
  it("registers Capture, then Meetings, and nothing else", () => {
    expect(MODULES.map((m) => m.id)).toEqual(["capture", "meetings"]);
  });

  it("the shell shows no module bar and no Help entry", async () => {
    const { container } = render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    expect(container.querySelector('[data-slot="bar"]')).toBeNull();
    expect(screen.queryByText(/Arvid Help/)).toBeNull();
  });

  it("the Capture view has Live and Upload tabs and no link tab", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    expect(screen.getByRole("button", { name: "Live" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upload a file" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "From a link" })).toBeNull();
  });

  it("explains why a meeting cannot start while AI is not set up, for the reason Rust gives", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    expect(screen.getAllByTitle("Sign in in Settings \u2318, to use AI").length).toBeGreaterThan(0);
  });

  it("falls back to the app's own hint when Rust gives no reason", async () => {
    answers.ai_status_get = { ready: false, reason: null as unknown as string };
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    const hint = makeT("en")("capture.setup.aiNotReadyTitle");
    expect(hint).toBe("Sign in in Settings \u2318, to use AI, and add the project");
    expect(screen.getAllByTitle(hint).length).toBeGreaterThan(0);
  });

  it("the panel has exactly three tabs: Transcript, Notes, Images", () => {
    const snapshot: PanelSnapshot = {
      v: 1, origin: "o", seq: 1, sentAt: 0, phase: "live",
      legStatus: { you: true, them: true },
      degradedLegs: { you: false, them: false, unattributed: false },
      micMuted: false, dual: false, startedAt: null, name: "Standup", eventId: "e1",
      interim: null, tail: [], notes: [], visuals: [], imagesOpen: true,
      assistEnabled: true, assists: [],
    };
    render(
      <PanelView
        snapshot={snapshot}
        stale={false}
        elapsedSeconds={0}
        t={makeT("en")}
        onStop={vi.fn()}
        onNote={vi.fn()}
        onVisual={vi.fn(async () => "ok" as const)}
        onCamera={vi.fn()}
        onAsk={vi.fn()}
        onOpenAssist={vi.fn()}
        onShowMain={vi.fn()}
        onMoveDisplay={vi.fn()}
        onKeyboard={vi.fn()}
      />,
    );
    const names = screen.getAllByRole("tab").map((el) => el.textContent);
    expect(names).toEqual(["Transcript", "Notes", "Images"]);
  });
});
