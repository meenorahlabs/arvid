// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useVoiceFilesRemoval, ROLLUP_FALLBACK_MS, PENDING_MAX_MS, type VoiceFilesRemovalOpts } from "@/modules/capture/hooks/useVoiceFilesRemoval";
import type { Outcome } from "@/modules/capture/lib/removeVoiceFiles";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };

interface Rig {
  removed: string[];
  traces: Array<[string, unknown]>;
  appTraces: Array<[string, unknown]>;
  writerDone: Array<() => void>;
  outcome: Outcome;
}

function rig(writers = 1): Rig & { opts: (o: Partial<VoiceFilesRemovalOpts>) => VoiceFilesRemovalOpts } {
  const r: Rig = { removed: [], traces: [], appTraces: [], writerDone: [], outcome: { at: "removed", count: 2, failed: 0 } };
  const ps = Array.from({ length: writers }, () => new Promise<void>((res) => { r.writerDone.push(res); }));
  return Object.assign(r, {
    opts: (o: Partial<VoiceFilesRemovalOpts>): VoiceFilesRemovalOpts => ({
      meetingOver: true, state: "disconnected", folderName: "m1", rollupDone: false,
      writers: () => ps,
      trace: (t, d) => { r.traces.push([t, d]); },
      appTrace: (t, d) => { r.appTraces.push([t, d]); },
      remove: async (folder, w) => { await Promise.all(w.map((x) => x())); r.removed.push(folder); return r.outcome; },
      sweep: async () => 0,
      ...o,
    }),
  });
}

describe("useVoiceFilesRemoval", () => {
  it("Stop path: removes once the rollup is done and the writer has closed, and traces one line", async () => {
    const r = rig();
    const { result, rerender } = renderHook((p: Partial<VoiceFilesRemovalOpts>) => useVoiceFilesRemoval(r.opts(p)), { initialProps: {} });
    await flush();
    expect(result.current.pending).toBe(true);
    expect(r.removed).toEqual([]);
    rerender({ rollupDone: true });
    await flush();
    expect(r.removed).toEqual([]); // the writer has not closed yet
    r.writerDone[0]();
    await flush();
    expect(r.removed).toEqual(["m1"]);
    expect(r.traces).toEqual([["voice_files", { at: "removed", count: 2, failed: 0 }]]);
    expect(result.current.pending).toBe(false);
  });

  it("dual capture: waits for both sound writers", async () => {
    const r = rig(2);
    const { rerender } = renderHook((p: Partial<VoiceFilesRemovalOpts>) => useVoiceFilesRemoval(r.opts(p)), { initialProps: {} });
    rerender({ rollupDone: true });
    r.writerDone[0]();
    await flush();
    expect(r.removed).toEqual([]);
    r.writerDone[1]();
    await flush();
    expect(r.removed).toEqual(["m1"]);
  });

  it("auto-end with the relay still up: nothing happens until it is down", async () => {
    const r = rig();
    const { rerender, result } = renderHook((p: Partial<VoiceFilesRemovalOpts>) => useVoiceFilesRemoval(r.opts(p)), { initialProps: { state: "live", rollupDone: true } as Partial<VoiceFilesRemovalOpts> });
    r.writerDone[0]();
    await flush();
    expect(r.removed).toEqual([]);
    expect(result.current.pending).toBe(false);
    rerender({ state: "disconnected", rollupDone: true });
    await flush();
    expect(r.removed).toEqual(["m1"]);
  });

  it("Start before the rollup: the old meeting's folder is still removed, once", async () => {
    const r = rig();
    const { rerender } = renderHook((p: Partial<VoiceFilesRemovalOpts>) => useVoiceFilesRemoval(r.opts(p)), { initialProps: {} });
    await flush();
    r.writerDone[0]();
    rerender({ meetingOver: false, state: "connecting", folderName: "m2", rollupDone: false });
    await flush();
    expect(r.removed).toEqual(["m1"]);
    rerender({ meetingOver: false, state: "live", folderName: "m2", rollupDone: false });
    await flush();
    expect(r.removed).toEqual(["m1"]);
  });

  it("a line that lands after Start has moved on goes to the app trace, not the new meeting's", async () => {
    const r = rig();
    const { rerender } = renderHook((p: Partial<VoiceFilesRemovalOpts>) => useVoiceFilesRemoval(r.opts(p)), { initialProps: {} });
    rerender({ meetingOver: false, state: "connecting", folderName: "m2" });
    r.writerDone[0]();
    await flush();
    expect(r.traces).toEqual([]);
    expect(r.appTraces).toEqual([["voice_files", { at: "removed", count: 2, failed: 0 }]]);
  });

  it("Clear before the rollup: the folder is still removed", async () => {
    const r = rig();
    const { rerender } = renderHook((p: Partial<VoiceFilesRemovalOpts>) => useVoiceFilesRemoval(r.opts(p)), { initialProps: {} });
    r.writerDone[0]();
    rerender({ meetingOver: false, state: "disconnected", folderName: null, rollupDone: false });
    await flush();
    expect(r.removed).toEqual(["m1"]);
  });

  it("no end frame: the rollup's own fallback time fires the job", async () => {
    const r = rig();
    renderHook(() => useVoiceFilesRemoval(r.opts({})));
    r.writerDone[0]();
    await flush();
    expect(r.removed).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(ROLLUP_FALLBACK_MS); });
    expect(r.removed).toEqual(["m1"]);
  });

  it("the quit wait (pending) lasts from the relay going down until the job has settled", async () => {
    const r = rig();
    const { result, rerender } = renderHook((p: Partial<VoiceFilesRemovalOpts>) => useVoiceFilesRemoval(r.opts(p)), { initialProps: { state: "live", meetingOver: false } as Partial<VoiceFilesRemovalOpts> });
    expect(result.current.pending).toBe(false);
    rerender({ state: "disconnected", meetingOver: true });
    await flush();
    expect(result.current.pending).toBe(true);
    rerender({ state: "disconnected", meetingOver: true, rollupDone: true });
    r.writerDone[0]();
    await flush();
    expect(result.current.pending).toBe(false);
  });

  it("a kept outcome is traced with its reason, and the same meeting is not handled twice", async () => {
    const r = rig();
    r.outcome = { at: "kept", why: "keepSound" };
    const { rerender } = renderHook((p: Partial<VoiceFilesRemovalOpts>) => useVoiceFilesRemoval(r.opts(p)), { initialProps: { rollupDone: true } as Partial<VoiceFilesRemovalOpts> });
    r.writerDone[0]();
    await flush();
    rerender({ rollupDone: true, trace: (t, d) => { r.traces.push([t, d]); } });
    await flush();
    expect(r.traces).toEqual([["voice_files", { at: "kept", why: "keepSound" }]]);
    expect(r.removed).toEqual(["m1"]);
  });

  it("a removal that hangs never keeps the quit wait past the overall limit", async () => {
    const r = rig();
    const { result } = renderHook(() => useVoiceFilesRemoval(r.opts({ rollupDone: true, remove: () => new Promise<Outcome>(() => {}) })));
    await flush();
    expect(result.current.pending).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_MAX_MS - 1); });
    expect(result.current.pending).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(2); });
    expect(result.current.pending).toBe(false);
  });

  it("a meeting that never went live (not over) is never touched", async () => {
    const r = rig();
    renderHook(() => useVoiceFilesRemoval(r.opts({ meetingOver: false })));
    await act(async () => { await vi.advanceTimersByTimeAsync(ROLLUP_FALLBACK_MS * 2); });
    expect(r.removed).toEqual([]);
  });

  it("the launch sweep runs once after a short delay and traces a count at the app level", async () => {
    const r = rig();
    const sweep = vi.fn(async () => 3);
    renderHook(() => useVoiceFilesRemoval(r.opts({ meetingOver: false, sweep })));
    expect(sweep).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(r.appTraces).toEqual([["voice_files", { at: "sweep", removed: 3 }]]);
  });
});
