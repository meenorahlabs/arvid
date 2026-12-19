// @vitest-environment jsdom
// The switch "Index my meetings" in the real shell (the owner's decision of 2026-11-28; Global Constraint 3): starting
// Arvid asks the index only for Home's latest meetings, never its settings; the Meetings module's section is in Settings and reads the
// index's settings only once Settings is open; with the switch off, Meetings says "Indexing is off" and scans
// nothing; its button opens Settings at the switch; turning the switch on makes the screen scan and the list fill.
// The shell is mounted with the Meetings module alone; Tauri is mocked as in meetings-shell.test.tsx, with an index
// that answers `off` to every index command while its switch is off (aidxb's Contract).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const ipc = vi.hoisted(() => ({ enabled: true, handlers: new Map<string, () => void>() }));
const ROW = {
  id: "weekly-with-acme_2026-11-03_130000", title: "Weekly with Acme", date: Date.UTC(2026, 10, 3, 13, 0, 0), date_source: "meta",
  length_s: 1860, ended: true, kind: "live", account: false, people: ["Ann Berg"], photos: 0, screenshots: 0, meta_ok: true, topic: null,
};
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
  listen: vi.fn(async (event: string, handler: () => void) => {
    ipc.handlers.set(event, handler);
    return () => {};
  }),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: { enabled?: boolean }) => {
    const view = () => ({ enabled: ipc.enabled, folder: "/Users/ann/Library/Application Support/Arvid/index", bytes: ipc.enabled ? 40960 : null });
    if (cmd === "index_settings_get") return view();
    if (cmd === "index_settings_set") {
      ipc.enabled = args?.enabled === true;
      return view();
    }
    if (cmd.startsWith("index_") && !ipc.enabled) throw { code: -32010, message: "off" };
    if (cmd === "index_status") {
      return { state: "idle", version: "0.1.0", index_version: 1, sqlite: "3.54.1", meetings: 1, passages: 4, bytes: 40960, opened: "created", events_read: true, last_scan: null, last_read_at: null, progress: null, settings: {} };
    }
    if (cmd === "index_scan") return { seen: 1, added: 1, changed: 0, removed: 0, unchanged: 0, failed: 0, changed_during_read: 0, ms: 1 };
    if (cmd === "index_list") return { meetings: [ROW], total: 1 };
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
  vi.mocked(invoke).mockClear();
  ipc.enabled = true;
  ipc.handlers.clear();
});

describe("the index switch in the shell", () => {
  it("starting Arvid asks only for Home's latest meetings; Settings shows the switch and reads the index's settings once", async () => {
    render(<Shell modules={[meetings]} />);
    await settle();
    expect(indexCalls()).toEqual([["index_list", { params: { limit: 5 } }]]);
    vi.mocked(invoke).mockClear();
    await act(async () => { ipc.handlers.get("menu:settings")?.(); });
    await settle();
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    await act(async () => { fireEvent.click(within(dialog).getByRole("tab", { name: "Meetings" })); });
    expect(within(dialog).getByRole("switch", { name: "Index my meetings" }).getAttribute("aria-checked")).toBe("true");
    expect(indexCalls().map((c) => c[0])).toEqual(["index_settings_get", "index_assistants_get"]);
  });

  it("off: Meetings says Indexing is off and scans nothing; its button opens Settings at the switch; on again, it scans and the list fills", async () => {
    ipc.enabled = false;
    render(<Shell modules={[meetings]} />);
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Meetings" })); });
    await settle();
    expect(screen.getByText("Indexing is off")).toBeTruthy();
    expect(scans()).toBe(0);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open Settings" })); });
    await settle();
    expect(within(screen.getByRole("dialog", { name: "Settings" })).getByRole("tab", { name: "Meetings" }).getAttribute("aria-selected"), "Open Settings opens Meetings").toBe("true");
    const toggle = within(screen.getByRole("dialog", { name: "Settings" })).getByRole("switch", { name: "Index my meetings" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => { fireEvent.click(toggle); });
    await settle();
    expect(indexCalls()).toContainEqual(["index_settings_set", { enabled: true }]);
    expect(scans()).toBe(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Done" })); });
    await settle();
    expect(screen.queryByText("Indexing is off")).toBeNull();
    expect(within(screen.getByRole("list", { name: "Meeting list" })).getByText("Weekly with Acme")).toBeTruthy();
  });
});
