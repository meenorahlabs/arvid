// @vitest-environment jsdom
// Meetings in the real shell (Rulings 8, 16, 19; Global Constraint 3): starting Arvid asks the index for Home's card's
// latest meetings and nothing else (no scan, no status); opening
// Meetings in the sidebar sends the screen's first commands (one scan among them) through the real client and Tauri's
// invoke; leaving it stops its scans and its progress listener. The shell is mounted with the Meetings module alone, so
// no other module's Activity runs (the Tauri stubs are shell.test.tsx's and build.open-test.tsx's surface).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const ipc = vi.hoisted(() => ({ listened: [] as string[], unlistened: [] as string[] }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async () => { throw new Error("no draft"); }),
}));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/d/"), homeDir: vi.fn(async () => "/h/") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn(), openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string) => {
    ipc.listened.push(event);
    return () => { ipc.unlistened.push(event); };
  }),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "index_status") {
      return { state: "idle", version: "0.1.0", index_version: 1, sqlite: "3.54.1", meetings: 0, passages: 0, bytes: 0, opened: "created", events_read: true, last_scan: null, last_read_at: null, progress: null, settings: {} };
    }
    if (cmd === "index_scan") return { seen: 0, added: 0, changed: 0, removed: 0, unchanged: 0, failed: 0, changed_during_read: 0, ms: 1 };
    if (cmd === "index_list") return { meetings: [], total: 0 };
    if (cmd === "login_status_get") return { supported: true, configured: true, status: "signedOut", name: null, email: null, reason: null, lastError: null };
    return undefined;
  }),
}));

import { invoke } from "@tauri-apps/api/core";
import { Shell } from "@/shell/Shell";
import { meetings } from "@/modules/meetings";

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => {});
};
const indexCalls = () => vi.mocked(invoke).mock.calls.filter((c) => String(c[0]).startsWith("index_"));
const scans = () => indexCalls().filter((c) => c[0] === "index_scan").length;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(invoke).mockClear();
  ipc.listened.length = 0;
  ipc.unlistened.length = 0;
});

describe("Meetings in the shell", () => {
  it("starting Arvid asks only for Home's latest meetings; opening Meetings sends one scan, the list and the status", async () => {
    render(<Shell modules={[meetings]} />);
    await settle();
    expect(indexCalls()).toEqual([["index_list", { params: { limit: 5 } }]]);
    expect(ipc.listened.filter((e) => e === "index:progress")).toHaveLength(1);
    vi.mocked(invoke).mockClear();
    ipc.listened.length = 0;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Meetings" })); });
    await settle();
    expect(screen.getByRole("heading", { level: 1, name: "Meetings" })).toBeTruthy();
    expect(scans()).toBe(1);
    expect(indexCalls()).toContainEqual(["index_list", { params: { limit: 500 } }]);
    expect(new Set(indexCalls().map((c) => c[0]))).toEqual(new Set(["index_scan", "index_list", "index_status"]));
    expect(ipc.listened.filter((e) => e === "index:progress")).toHaveLength(1);
  });

  it("leaving Meetings stops its scans and its progress listener", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    render(<Shell modules={[meetings]} />);
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Meetings" })); });
    await settle();
    expect(scans()).toBe(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Home" })); });
    await settle();
    expect(ipc.unlistened).toContain("index:progress");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(30_000);
    });
    await settle();
    expect(scans()).toBe(1);
  });
});
