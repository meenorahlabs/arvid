// @vitest-environment jsdom
// The hook behind the open seam: the same triggers as the closed meeting sync (a launch sweep, the end of the
// meeting, a trailing pass), but every upload is Rust's (`storage_sync_*`), and whether it runs comes from
// `storage_sync_status`. This file runs in both suites.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  status: { configured: true, signedIn: true, latched: null as string | null, account: "acmearvidmeetings", container: "meetings" },
  calls: [] as { cmd: string; args: unknown }[],
  results: [] as { status: string; uploaded: number; failed: number; code: string | null }[],
  hold: null as null | Promise<void>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    h.calls.push({ cmd, args });
    if (cmd === "storage_sync_status") return h.status;
    if (h.hold) await h.hold;
    return h.results.shift() ?? { status: "synced", uploaded: 1, failed: 0, code: null };
  }),
}));
import { useStorageSync } from "@/modules/capture/hooks/useStorageSync";

const names = () => h.calls.map((c) => c.cmd);
const uploads = () => h.calls.filter((c) => c.cmd !== "storage_sync_status");
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

type Props = { folderName: string | null; meetingOver: boolean; summariesCount: number; assistsCount?: number; enabled: boolean; beforeSync?: () => Promise<void>; onTrace?: (k: string, d: Record<string, unknown>) => void };
const base: Props = { folderName: "kari_2026-11-20_100000", meetingOver: false, summariesCount: 0, enabled: false };
const mount = (over: Partial<Props> = {}) =>
  renderHook((p: Props) => useStorageSync({ baseUrl: "", token: "", rootDir: "events", ...p }), { initialProps: { ...base, ...over } });

beforeEach(() => {
  vi.useFakeTimers();
  h.calls = []; h.results = []; h.hold = null;
  h.status = { configured: true, signedIn: true, latched: null, account: "acmearvidmeetings", container: "meetings" };
});
afterEach(() => { vi.useRealTimers(); });

describe("useStorageSync", () => {
  it("the_launch_sweep_waits_3s", async () => {
    mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(2999); });
    expect(uploads()).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(uploads()).toEqual([{ cmd: "storage_sync_sweep", args: { exclude: "kari_2026-11-20_100000" } }]);
  });

  it("meeting_over_settles_before_sync_then_syncs_the_folder", async () => {
    let release!: () => void;
    const order: string[] = [];
    const beforeSync = vi.fn(() => new Promise<void>((r) => { release = () => { order.push("settled"); r(); }; }));
    const { rerender, result } = mount({ beforeSync });
    rerender({ ...base, beforeSync, meetingOver: true });
    await settle();
    expect(beforeSync).toHaveBeenCalledTimes(1);
    expect(uploads()).toEqual([]);
    expect(result.current.status).toBe("syncing");
    release();
    await settle();
    expect(order).toEqual(["settled"]);
    expect(uploads()).toEqual([{ cmd: "storage_sync_folder", args: { folder: "kari_2026-11-20_100000" } }]);
    expect(result.current.status).toBe("synced");
  });

  it("a_failing_settle_does_not_block_the_sync", async () => {
    const beforeSync = vi.fn(async () => { throw new Error("x"); });
    const { rerender } = mount({ beforeSync });
    rerender({ ...base, beforeSync, meetingOver: true });
    await settle();
    expect(names()).toContain("storage_sync_folder");
  });

  it("a_late_summary_runs_a_trailing_pass", async () => {
    const { rerender } = mount();
    rerender({ ...base, meetingOver: true });
    await settle();
    expect(uploads()).toHaveLength(1);
    rerender({ ...base, meetingOver: true, summariesCount: 1 });
    await settle();
    expect(uploads().map((c) => c.cmd)).toEqual(["storage_sync_folder", "storage_sync_folder"]);
  });

  it("an_assist_count_change_does_not_run_a_pass", async () => {
    const { rerender } = mount();
    rerender({ ...base, meetingOver: true });
    await settle();
    rerender({ ...base, meetingOver: true, assistsCount: 1 });
    await settle();
    expect(uploads()).toHaveLength(1);
  });

  it("a_burst_queues_one_pass", async () => {
    let release!: () => void;
    h.hold = new Promise<void>((r) => { release = r; });
    const { rerender } = mount();
    rerender({ ...base, meetingOver: true });
    await settle();
    for (const n of [1, 2, 3]) { rerender({ ...base, meetingOver: true, summariesCount: n }); await settle(); }
    expect(uploads()).toHaveLength(1); // one pass at a time
    h.hold = null;
    release();
    await settle(); await settle();
    expect(uploads()).toHaveLength(2); // the whole burst became one more
    await settle();
    expect(uploads()).toHaveLength(2);
  });

  it("the_passed_enabled_false_is_ignored", async () => {
    const { rerender } = mount({ enabled: false });
    rerender({ ...base, enabled: false, meetingOver: true });
    await settle();
    expect(names()).toContain("storage_sync_folder");
  });

  it("not_configured_means_no_calls_and_stays_idle", async () => {
    h.status = { configured: false, signedIn: true, latched: null, account: null, container: null } as typeof h.status;
    const { rerender, result } = mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    rerender({ ...base, meetingOver: true });
    await settle();
    act(() => { result.current.syncFolderNow("kari_2026-11-20_100000", "meeting"); });
    await settle();
    expect(uploads()).toEqual([]);
    expect(result.current.status).toBe("idle");
  });

  it("signed_out_and_latched_run_nothing", async () => {
    h.status.signedIn = false;
    const a = mount();
    a.rerender({ ...base, meetingOver: true });
    await settle();
    expect(uploads()).toEqual([]);
    expect(a.result.current.status).toBe("idle");
    h.status = { ...h.status, signedIn: true, latched: "AuthorizationPermissionMismatch" };
    const b = mount();
    b.rerender({ ...base, meetingOver: true });
    await settle();
    expect(uploads()).toEqual([]);
    expect(b.result.current.status).toBe("off");
  });

  it("status_is_syncing_while_a_pass_runs", async () => {
    let release!: () => void;
    h.hold = new Promise<void>((r) => { release = r; });
    const { rerender, result } = mount();
    rerender({ ...base, meetingOver: true });
    await settle();
    expect(result.current.status).toBe("syncing");
    h.hold = null;
    release();
    await settle();
    expect(result.current.status).toBe("synced");
  });

  it("a_partial_result_shows_partial_and_traces_the_code", async () => {
    h.results.push({ status: "partial", uploaded: 1, failed: 1, code: "ServerBusy" });
    const onTrace = vi.fn();
    const { rerender, result } = mount({ onTrace });
    rerender({ ...base, onTrace, meetingOver: true });
    await settle();
    expect(result.current.status).toBe("partial");
    expect(onTrace).toHaveBeenCalledWith("storage_sync", { status: "partial", code: "ServerBusy" });
  });

  it("an_off_result_shows_off", async () => {
    h.results.push({ status: "off", uploaded: 0, failed: 0, code: "AuthorizationPermissionMismatch" });
    const { rerender, result } = mount();
    rerender({ ...base, meetingOver: true });
    await settle();
    expect(result.current.status).toBe("off");
  });

  it("library_and_upload_tab_syncs_call_the_folder_command_without_touching_the_chip", async () => {
    const { result } = mount();
    act(() => { result.current.syncLibraryFolder("import_1"); result.current.syncFolderNow("kari_2026-11-20_110000", "meeting"); });
    await settle();
    expect(uploads()).toEqual([
      { cmd: "storage_sync_folder", args: { folder: "import_1" } },
      { cmd: "storage_sync_folder", args: { folder: "kari_2026-11-20_110000" } },
    ]);
    expect(result.current.status).toBe("idle");
  });

  it("a_meeting_end_runs_the_whole_sweep_while_the_team_state_holds_a_refusal", async () => {
    Object.assign(h.status, { retry: true });
    const { rerender } = mount();
    rerender({ ...base, meetingOver: true });
    await settle();
    expect(uploads()).toEqual([{ cmd: "storage_sync_sweep", args: { exclude: null } }]);
    rerender({ ...base, meetingOver: true, summariesCount: 1 });
    await settle();
    expect(uploads().map((c) => c.cmd)).toEqual(["storage_sync_sweep", "storage_sync_folder"]);
    Object.assign(h.status, { retry: false });
    const b = mount();
    b.rerender({ ...base, meetingOver: true });
    await settle();
    expect(uploads().map((c) => c.cmd)).toEqual(["storage_sync_sweep", "storage_sync_folder", "storage_sync_folder"]);
  });

  it("tells the team fetch once its launch sweep has settled, and also when sync is not ready", async () => {
    let release!: () => void;
    h.hold = new Promise<void>((r) => { release = r; });
    const afterLaunchSweep = vi.fn();
    renderHook(() => useStorageSync({ baseUrl: "", token: "", rootDir: "events", ...base, afterLaunchSweep }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(uploads()).toEqual([{ cmd: "storage_sync_sweep", args: { exclude: "kari_2026-11-20_100000" } }]);
    expect(afterLaunchSweep).not.toHaveBeenCalled();
    release();
    await settle();
    expect(afterLaunchSweep).toHaveBeenCalledTimes(1);
    h.status = { ...h.status, configured: false };
    const notReady = vi.fn();
    renderHook(() => useStorageSync({ baseUrl: "", token: "", rootDir: "events", ...base, afterLaunchSweep: notReady }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(notReady).toHaveBeenCalledTimes(1);
  });

  it("the_hook_never_names_the_closed_marker", () => {
    const text = readFileSync(resolve(process.cwd(), "src/modules/capture/hooks/useStorageSync.ts"), "utf8");
    expect(text).not.toContain("sync" + ".json");
    expect(text).not.toMatch(/@arvid\/core\/(hooks\/useMeetingSync|lib\/sync-api)/);
  });
});
