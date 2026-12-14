// @vitest-environment jsdom
// The index's part of Settings (the owner's decision of 2026-11-28; aidxb's Contract): the client's three settings commands
// and its switch signal; the Meetings module's Settings section over the fake client: the switch "Index my meetings",
// where the index is kept and its size in the app's language, Open folder, Rebuild index (never while off), a file
// the switch could not delete with Try again, a change that could not be saved, a rebuild that could not start; the
// section's and the off state's main words in Norwegian. No tuning value is shown.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { INDEX_SETTINGS_COMMANDS, createIndexClient, readIndexError } from "@/modules/meetings/lib/client";
import { formatBytes, indexTime } from "@/modules/meetings/lib/format";
import { SettingsSection } from "@/modules/meetings/views/SettingsSection";
import { nb } from "@/shell/i18n/nb";
import { renderInShell } from "../../../helpers/renderInShell";
import { ERR, INDEX_FOLDER, LAST_READ, fakeIndex, settingsView } from "./fakeIndex";

const TAURI_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../src-tauri/src");
const DELETE_FAILED = "Arvid could not delete meetings.sqlite-wal from the index folder. Close any app that has it open, then try again.";
const SAVE_FAILED = "Arvid could not change this setting just now. Try again in a moment.";
const REBUILD_FAILED = "Arvid could not start the rebuild just now. Try again in a moment.";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => {});
};

describe("the client's settings commands", () => {
  function rig(answer: unknown = { ok: true }) {
    const invoke = vi.fn(async (..._args: unknown[]) => answer);
    const client = createIndexClient({ invoke, listen: vi.fn(async () => () => {}) });
    return { client, invoke };
  }

  it("names exactly the three settings commands", () => {
    expect(INDEX_SETTINGS_COMMANDS).toEqual({ settings: "index_settings_get", setEnabled: "index_settings_set", openFolder: "index_open_folder" });
  });

  it("the names are the ones the Rust side registers", () => {
    const lib = fs.readFileSync(path.join(TAURI_SRC, "lib.rs"), "utf8");
    for (const name of Object.values(INDEX_SETTINGS_COMMANDS)) {
      expect(lib, name).toMatch(new RegExp(`^\\s*index::${name},\\s*$`, "m"));
    }
  });

  it("each sends its command with exactly its argument, and the answer comes back as Rust sent it", async () => {
    const answer = { enabled: true, folder: INDEX_FOLDER, bytes: 10, last_read_at: null };
    const r = rig(answer);
    await expect(r.client.settings()).resolves.toBe(answer);
    await expect(r.client.setEnabled(false)).resolves.toBe(answer);
    await r.client.setEnabled(true);
    await r.client.openIndexFolder();
    expect(r.invoke.mock.calls).toEqual([
      ["index_settings_get"],
      ["index_settings_set", { enabled: false }],
      ["index_settings_set", { enabled: true }],
      ["index_open_folder"],
    ]);
  });

  it("tells its switch listeners after a change: the answer's value, false after delete_failed, nothing after another refusal", async () => {
    const r = rig();
    const heard: boolean[] = [];
    const stop = r.client.onSwitch((on) => heard.push(on));
    r.invoke.mockResolvedValueOnce(settingsView({ enabled: false, bytes: null }));
    await r.client.setEnabled(false);
    r.invoke.mockResolvedValueOnce(settingsView({ enabled: true }));
    await r.client.setEnabled(true);
    r.invoke.mockRejectedValueOnce({ code: -32011, message: "delete_failed", data: { file: "meetings.sqlite-wal", kind: "busy" } });
    await expect(r.client.setEnabled(false)).rejects.toEqual({ code: -32011, message: "delete_failed", file: "meetings.sqlite-wal" });
    r.invoke.mockRejectedValueOnce({ code: -32603, message: "internal" });
    await expect(r.client.setEnabled(true)).rejects.toEqual({ code: -32603, message: "internal" });
    await r.client.settings();
    expect(heard).toEqual([false, true, false]);
    stop();
    r.invoke.mockResolvedValueOnce(settingsView({ enabled: false }));
    await r.client.setEnabled(false);
    expect(heard).toHaveLength(3);
  });

  it("keeps the file of delete_failed, a plain file name only, and nothing of another code", () => {
    const ROWS: Array<[unknown, Record<string, unknown>]> = [
      [{ code: -32011, message: "delete_failed", data: { file: "meetings.sqlite-wal", kind: "busy" } }, { code: -32011, message: "delete_failed", file: "meetings.sqlite-wal" }],
      [{ code: -32011, message: "delete_failed", data: { file: "/Users/ann/Library/meetings.sqlite" } }, { code: -32011, message: "delete_failed" }],
      [{ code: -32011, message: "delete_failed", data: { file: "a\\b" } }, { code: -32011, message: "delete_failed" }],
      [{ code: -32011, message: "delete_failed", data: { file: "" } }, { code: -32011, message: "delete_failed" }],
      [{ code: -32004, message: "busy", data: { file: "meetings.sqlite" } }, { code: -32004, message: "busy" }],
      [{ code: -32010, message: "off" }, { code: -32010, message: "off" }],
    ];
    for (const [input, want] of ROWS) {
      const got = readIndexError(input);
      expect(got).toEqual(want);
      expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort());
    }
  });
});

describe("formatBytes", () => {
  it("in English and in Norwegian, in steps of 1000", () => {
    expect([512, 40_960, 4_800_000, 1_500_000_000].map((b) => formatBytes(b, "en"))).toEqual(["512 byte", "41 kB", "4.8 MB", "1.5 GB"]);
    expect([4_800_000, 1_500_000_000].map((b) => formatBytes(b, "nb"))).toEqual(["4,8 MB", "1,5 GB"]);
  });
});

describe("the Settings section", () => {
  let f: ReturnType<typeof fakeIndex>;
  beforeEach(() => {
    f = fakeIndex();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  async function mount() {
    renderInShell(<SettingsSection client={f.client} />);
    await flush();
  }
  const toggle = () => screen.getByRole("switch", { name: "Index my meetings" }) as HTMLButtonElement;
  const rebuild = () => screen.getByRole("button", { name: "Rebuild index" }) as HTMLButtonElement;
  const click = async (el: HTMLElement) => {
    await act(async () => { fireEvent.click(el); });
    await flush();
  };

  it("reads the view once and shows the switch on, where the index is kept and its size", async () => {
    await mount();
    expect(f.client.settings).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("group", { name: "Search index" })).toBeTruthy();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(`The index is kept in: ${INDEX_FOLDER}`)).toBeTruthy();
    expect(screen.getByText("Size: 4.8 MB")).toBeTruthy();
    expect(rebuild().disabled).toBe(false);
    expect(document.body.textContent).not.toMatch(/near_share|common_floor|0\.5|2000/);
  });

  it("a muted line says when the index was last updated, only while the switch is on and there is a time", async () => {
    await mount();
    expect(screen.getByText("Last updated 2026-11-24 14:05")).toBeTruthy();
    expect(indexTime(LAST_READ)).toBe("2026-11-24 14:05");
    await click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText(/Last updated/)).toBeNull();
    cleanup();
    f.answers.settings = () => settingsView({ last_read_at: null });
    await mount();
    expect(screen.queryByText(/Last updated/)).toBeNull();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it("while the switch is off no update line shows, even when a time came with the view", async () => {
    f.answers.settings = () => settingsView({ enabled: false, bytes: null });
    await mount();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText(/Last updated/)).toBeNull();
  });

  it("the index folder line has a break place after each slash, and the text is as before", async () => {
    await mount();
    const line = screen.getByText(`The index is kept in: ${INDEX_FOLDER}`);
    expect(line.querySelectorAll("wbr")).toHaveLength(INDEX_FOLDER.split("/").length - 1);
    expect(line.className).toContain("[overflow-wrap:anywhere]");
  });

  it("a size Arvid does not know shows a dash", async () => {
    f.answers.settings = () => settingsView({ bytes: null });
    await mount();
    expect(screen.getByText("Size: —")).toBeTruthy();
  });

  it("nothing shows before the view, or when it cannot be read", async () => {
    f.fail("settings", ERR.restarting);
    await mount();
    expect(screen.queryByRole("switch")).toBeNull();
    cleanup();
    f = fakeIndex();
    f.answers.settings = () => undefined;
    await mount();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("the switch sends the value it turns to, waits while that runs, and Rebuild index waits while indexing is off", async () => {
    await mount();
    const off = f.hold("setEnabled");
    await click(toggle());
    expect(f.client.setEnabled.mock.calls).toEqual([[false]]);
    expect(toggle().disabled).toBe(true);
    off.resolve(settingsView({ enabled: false, bytes: null }));
    await flush();
    expect(toggle().disabled).toBe(false);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(rebuild().disabled).toBe(true);
    expect(screen.getByText("Size: —")).toBeTruthy();
    await click(rebuild());
    expect(f.client.rebuild).not.toHaveBeenCalled();
    await click(toggle());
    expect(f.client.setEnabled.mock.calls).toEqual([[false], [true]]);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(rebuild().disabled).toBe(false);
  });

  it("Rebuild index asks the index once and says so; Open folder opens the index's folder", async () => {
    await mount();
    await click(rebuild());
    expect(f.client.rebuild).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Rebuilding the index…")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Open folder" }));
    expect(f.client.openIndexFolder).toHaveBeenCalledTimes(1);
  });

  it("a rebuild that cannot start says so", async () => {
    f.fail("rebuild", ERR.busy);
    await mount();
    await click(rebuild());
    expect(screen.getByText(REBUILD_FAILED)).toBeTruthy();
  });

  it("a file the switch could not delete: its line, the switch off, and Try again sends enabled: false again", async () => {
    await mount();
    f.fail("setEnabled", ERR.deleteFailed);
    await click(toggle());
    expect(screen.getByText(DELETE_FAILED)).toBeTruthy();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(rebuild().disabled).toBe(true);
    f.restore("setEnabled");
    await click(screen.getByRole("button", { name: "Try again" }));
    expect(f.client.setEnabled.mock.calls).toEqual([[false], [false]]);
    expect(screen.queryByText(DELETE_FAILED)).toBeNull();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("a change that could not be saved keeps the switch as it was and says so; Open folder that fails logs no path", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    await mount();
    f.fail("setEnabled", { code: -32603, message: "internal" });
    await click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(SAVE_FAILED)).toBeTruthy();
    f.fail("openIndexFolder", { code: -32603, message: "internal" });
    await click(screen.getByRole("button", { name: "Open folder" }));
    const logged = spies.flatMap((s) => s.mock.calls.flat()).map(String).join("\n");
    expect(logged).not.toContain("/Users/ann");
  });

  it("the main words in Norwegian", () => {
    const keys = ["meetings.settings.title", "meetings.settings.enabled", "meetings.settings.tryAgain", "meetings.settings.updated", "meetings.off.title", "meetings.off.open"] as const;
    expect(keys.map((k) => nb[k])).toEqual(["Søkeindeks", "Indekser møtene mine", "Prøv igjen", "Sist oppdatert {time}", "Indeksering er slått av", "Åpne Innstillinger"]);
  });
});
