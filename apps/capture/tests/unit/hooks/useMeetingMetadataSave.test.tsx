// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
}));
import { mkdir, writeTextFile } from "@tauri-apps/plugin-fs";
import { useMeetingMetadataSave } from "@/modules/capture/hooks/useMeetingMetadataSave";

const wM = vi.mocked(writeTextFile);
const mkM = vi.mocked(mkdir);
beforeEach(() => { wM.mockClear(); mkM.mockClear(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const started = new Date(2026, 5, 29, 12, 1);

it("writes meeting.json (overwrite) after the debounce window", async () => {
  renderHook(() =>
    useMeetingMetadataSave({ name: "x", topic: "t" }, "Mtg", started, true, "arvid-capture/events"));
  await vi.advanceTimersByTimeAsync(0);        // written once at once, when the folder is pinned
  expect(wM).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600);
  expect(wM).toHaveBeenCalledTimes(1);         // the debounce of that same commit writes nothing identical
  expect(mkM).toHaveBeenCalledWith("arvid-capture/events/mtg_2026-06-29_120100",
    expect.objectContaining({ baseDir: 1, recursive: true }));
  const [path, body, opts] = wM.mock.calls.at(-1)!;
  expect(path).toBe("arvid-capture/events/mtg_2026-06-29_120100/meeting.json");
  expect(opts).toMatchObject({ baseDir: 1 });
  expect(opts).not.toHaveProperty("append");   // overwrite, not append
  expect(JSON.parse(body as string)).toMatchObject({ name: "x", topic: "t" });
});

it("debounces: rapid changes collapse to a single write", async () => {
  const { rerender } = renderHook(
    ({ m }) => useMeetingMetadataSave(m, "Mtg", started, true, "arvid-capture/events"),
    { initialProps: { m: { topic: "a" } as any } });
  rerender({ m: { topic: "ab" } });
  rerender({ m: { topic: "abc" } });
  await vi.advanceTimersByTimeAsync(600);
  // the write at the pin, then ONE debounced write for the three edits
  expect(wM).toHaveBeenCalledTimes(2);
  expect(JSON.parse(wM.mock.calls[0][1] as string)).toMatchObject({ topic: "a" });
  expect(JSON.parse(wM.mock.calls[1][1] as string)).toMatchObject({ topic: "abc" });
});

it("writes during a render storm — debounce keyed on content, not object identity", async () => {
  // App re-renders on every SSE frame with a NEW meta object of identical
  // content. With content-keyed debounce the first timer survives and fires at
  // ~500ms (mid-storm); with identity-keyed debounce it would reset every
  // render and never fire while renders keep arriving.
  const { rerender } = renderHook(
    ({ m }) => useMeetingMetadataSave(m, "Mtg", started, true, "arvid-capture/events"),
    { initialProps: { m: { topic: "fixed" } as any } });
  for (let i = 0; i < 10; i++) { rerender({ m: { topic: "fixed" } }); await vi.advanceTimersByTimeAsync(100); }
  expect(wM).toHaveBeenCalled();   // 0 calls here would mean the C2 bug is present
  expect(JSON.parse(wM.mock.calls.at(-1)![1] as string)).toMatchObject({ topic: "fixed" });
});

it("flushes the pending write when the session stops (enabled -> false)", async () => {
  const { rerender } = renderHook(
    ({ on }) => useMeetingMetadataSave({ topic: "z" }, "Mtg", started, on, "arvid-capture/events"),
    { initialProps: { on: true } });
  rerender({ on: false });                      // stop before the timer fires
  await vi.advanceTimersByTimeAsync(0);
  expect(wM).toHaveBeenCalledTimes(2);          // the write at the pin, then the stop-flush
  expect(JSON.parse(wM.mock.calls[1][1] as string)).toMatchObject({ topic: "z" });
});

it("writes at once when enabled turns true (the pin), with the current metadata, before any timer", async () => {
  const { rerender } = renderHook(
    ({ on }) => useMeetingMetadataSave({ name: "Typed" } as any, "Mtg", started, on, "arvid-capture/events"),
    { initialProps: { on: false } });
  await vi.advanceTimersByTimeAsync(600);
  expect(wM).not.toHaveBeenCalled();            // not enabled: nothing
  rerender({ on: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(wM).toHaveBeenCalledTimes(1);
  expect(JSON.parse(wM.mock.calls[0][1] as string)).toMatchObject({ name: "Typed" });
});

it("does nothing when not started", async () => {
  renderHook(() => useMeetingMetadataSave({ topic: "z" }, "Mtg", null, true, "arvid-capture/events"));
  await vi.advanceTimersByTimeAsync(600);
  expect(wM).not.toHaveBeenCalled();
});

it("after stop, a later empty-meta change + unmount does NOT overwrite the finished meeting.json", async () => {
  // The post-meeting reset: App clears `details` to default after a meeting
  // ends. Once stopped (enabled false), no write may reach the old folder —
  // not the stray debounce, not the unmount flush (folderRef nulled on stop).
  const folder = "arvid-capture/events/mtg_2026-06-29_120100/meeting.json";
  const { rerender, unmount } = renderHook(
    ({ m, on }) => useMeetingMetadataSave(m, "Mtg", started, on, "arvid-capture/events"),
    { initialProps: { m: { name: "Real", participants: "Erik" } as any, on: true } });
  await vi.advanceTimersByTimeAsync(600);                 // real values written
  expect(JSON.parse(wM.mock.calls.at(-1)![1] as string)).toMatchObject({ name: "Real", participants: "Erik" });

  rerender({ m: { name: "Real", participants: "Erik" }, on: false }); // stop → final flush + unpin
  await vi.advanceTimersByTimeAsync(0);
  const callsAfterStop = wM.mock.calls.length;

  // App now resets details to default (empty-ish) while stopped.
  rerender({ m: { name: "capture" } as any, on: false });
  await vi.advanceTimersByTimeAsync(600);                 // debounce must not fire (enabled false)
  unmount();                                              // unmount flush must not target the folder
  await vi.advanceTimersByTimeAsync(0);

  // No write after stop, and nothing wrote the reset/empty value to the folder.
  expect(wM.mock.calls.length).toBe(callsAfterStop);
  for (const [path, body] of wM.mock.calls) {
    expect(path).toBe(folder);
    expect(JSON.parse(body as string)).toMatchObject({ name: "Real" });   // never the reset value
  }
});

it("stop-flush merges the finalize() patch into the final meeting.json", async () => {
  const finalize = () => ({ endedAt: "2026-07-08T13:00:00.000Z", durationSeconds: 3540 });
  const { rerender } = renderHook(
    ({ on }) => useMeetingMetadataSave({ topic: "z" }, "Mtg", started, on, "arvid-capture/events", finalize),
    { initialProps: { on: true } });
  rerender({ on: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(wM).toHaveBeenCalledTimes(2);
  expect(JSON.parse(wM.mock.calls[1][1] as string)).toMatchObject(
    { topic: "z", endedAt: "2026-07-08T13:00:00.000Z", durationSeconds: 3540 });
});

it("debounced mid-meeting writes never call finalize nor include its fields", async () => {
  const finalize = vi.fn(() => ({ endedAt: "MUST-NOT-APPEAR" }));
  renderHook(() =>
    useMeetingMetadataSave({ topic: "z" }, "Mtg", started, true, "arvid-capture/events", finalize));
  await vi.advanceTimersByTimeAsync(600);
  expect(finalize).not.toHaveBeenCalled();
  expect(JSON.parse(wM.mock.calls.at(-1)![1] as string)).not.toHaveProperty("endedAt");
});

it("the unmount flush does not call finalize (an app quit mid-meeting is not a clean end)", async () => {
  const finalize = vi.fn(() => ({ endedAt: "MUST-NOT-APPEAR" }));
  const { unmount } = renderHook(() =>
    useMeetingMetadataSave({ topic: "z" }, "Mtg", started, true, "arvid-capture/events", finalize));
  unmount();
  await vi.advanceTimersByTimeAsync(0);
  expect(finalize).not.toHaveBeenCalled();
  expect(JSON.parse(wM.mock.calls.at(-1)![1] as string)).not.toHaveProperty("endedAt");
});

describe("write-failure trace (MEE-124)", () => {
  // Restore via afterEach, NOT a last line in a test body: neither vitest
  // config here sets `restoreMocks`, so a failure earlier in a test would
  // skip a trailing restore line and leave the rejection poisoning every
  // later test in the file (MEE-124 review, minor 8). Runs unconditionally
  // after every test in this describe, pass or fail; harmless for tests that
  // never touch the rejection.
  afterEach(() => { wM.mockResolvedValue(undefined); });

  it("traces a save error, classification only — no exception text, no path", async () => {
    wM.mockRejectedValueOnce(new Error("EACCES: permission denied, open '/Users/kari/Documents/x'"));
    const onTrace = vi.fn();
    renderHook(() => useMeetingMetadataSave(
      { topic: "z" }, "Mtg", started, true, "arvid-capture/events", undefined, onTrace));
    await vi.advanceTimersByTimeAsync(600);

    expect(onTrace).toHaveBeenCalledWith(
      "save",
      expect.objectContaining({ what: "meeting_json", at: "error", stage: "write" }),
    );
    const call = onTrace.mock.calls.find((c) => c[0] === "save");
    expect(JSON.stringify(call![1])).not.toMatch(/\//);
  });

  it("latches: many failed edits produce exactly one save-error line", async () => {
    wM.mockRejectedValue(new Error("disk full"));
    const onTrace = vi.fn();
    const { rerender } = renderHook(
      ({ m }) => useMeetingMetadataSave(
        m, "Mtg", started, true, "arvid-capture/events", undefined, onTrace),
      { initialProps: { m: { topic: "a" } as any } });
    await vi.advanceTimersByTimeAsync(600);
    for (let i = 0; i < 10; i++) {
      rerender({ m: { topic: `edit-${i}` } });
      await vi.advanceTimersByTimeAsync(600);
    }

    const errors = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error",
    );
    expect(errors).toHaveLength(1);
  });

  it("does not trace on a successful write", async () => {
    const onTrace = vi.fn();
    renderHook(() => useMeetingMetadataSave(
      { topic: "z" }, "Mtg", started, true, "arvid-capture/events", undefined, onTrace));
    await vi.advanceTimersByTimeAsync(600);
    expect(onTrace).not.toHaveBeenCalled();
  });

  // MEE-124 review, finding 3: the `writeErrorsRef.current = 0` reset in the
  // per-session effect (keyed on startedAt) is what re-arms the latch for a
  // new session. Deleting it leaves all other tests green — nothing else
  // exercises a SECOND session's write failure.
  it("resets the latch on a new session (new startedAt), so a second session's write error also traces", async () => {
    wM.mockRejectedValue(new Error("disk full"));
    const onTrace = vi.fn();
    const started2 = new Date(2026, 5, 30, 9, 0);
    const { rerender } = renderHook(
      ({ m, at }) => useMeetingMetadataSave(
        m, "Mtg", at, true, "arvid-capture/events", undefined, onTrace),
      { initialProps: { m: { topic: "a" } as any, at: started as Date | null } });
    await vi.advanceTimersByTimeAsync(600);

    const errorsSession1 = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error");
    expect(errorsSession1).toHaveLength(1);

    // A new session: a new startedAt re-runs the per-session reset effect.
    rerender({ m: { topic: "b" }, at: started2 });
    await vi.advanceTimersByTimeAsync(600);

    const errorsAfterNewSession = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error");
    expect(errorsAfterNewSession).toHaveLength(2);
  });
});

describe("amend — a patch to the file already written (MEE-214 slice 2)", () => {
  // A photo described while the meeting ends: the stop-flush honestly says
  // `pending` and unpins the folder, and nothing else can ever reach the
  // file. The Activity's beforeSync settles the describe and amends the
  // file BEFORE the folder is planned (the marker is presence-keyed; the
  // bucket is create-only). The patch lands on the stop-flush's own write,
  // keeps its finalize fields, and writes nothing when nothing changed.
  const finalize = () => ({ endedAt: "2026-07-08T13:00:00.000Z", durationSeconds: 3540 });
  const took = "2026-07-08T12:59:00.000Z";
  const pending = [{ file: "photo_01.png", takenAt: took, source: "paste" as const, status: "pending" as const }];
  const described = [{ file: "photo_01.png", takenAt: took, source: "paste" as const, status: "described" as const, model: "vision-test" }];

  it("after the stop-flush: rewrites meeting.json at the same path with the patch applied and the finalize fields kept — queued behind the stop-flush write, never before it", async () => {
    let releaseStop!: () => void;
    const { result, rerender } = renderHook(
      ({ on }) => useMeetingMetadataSave({ topic: "z", visuals: pending }, "Mtg", started, on, "arvid-capture/events", finalize),
      { initialProps: { on: true } });
    await vi.advanceTimersByTimeAsync(0);  // the write at the pin has landed
    wM.mockImplementationOnce(() => new Promise((res) => { releaseStop = () => res(); }));
    rerender({ on: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(wM).toHaveBeenCalledTimes(2);   // the stop-flush, still in flight
    let settled = false;
    const p = result.current.amend({ visuals: described }).then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);           // held behind the stop-flush
    expect(wM).toHaveBeenCalledTimes(2);
    releaseStop();
    await vi.advanceTimersByTimeAsync(0);
    await p;
    expect(wM).toHaveBeenCalledTimes(3);
    expect(wM.mock.calls[2][0]).toBe(wM.mock.calls[1][0]);
    expect(JSON.parse(wM.mock.calls[1][1] as string).visuals).toEqual(pending);
    expect(JSON.parse(wM.mock.calls[2][1] as string)).toMatchObject({
      topic: "z", endedAt: "2026-07-08T13:00:00.000Z", durationSeconds: 3540, visuals: described,
    });
  });

  it("a patch that changes nothing writes nothing, and before any write there is nothing to amend", async () => {
    const { result, rerender } = renderHook(
      ({ on }) => useMeetingMetadataSave({ topic: "z", visuals: described }, "Mtg", started, on, "arvid-capture/events", finalize),
      { initialProps: { on: false } });
    await result.current.amend({ visuals: described });   // nothing written yet
    expect(wM).not.toHaveBeenCalled();
    rerender({ on: true });                               // the write at the pin
    await vi.advanceTimersByTimeAsync(0);
    rerender({ on: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(wM).toHaveBeenCalledTimes(2);
    await result.current.amend({ visuals: described });   // identical content
    expect(wM).toHaveBeenCalledTimes(2);
  });

  it("a second amend builds on the first; a failed amend write never rejects and is traced once, classification only", async () => {
    const onTrace = vi.fn();
    const { result, rerender } = renderHook(
      ({ on }) => useMeetingMetadataSave({ topic: "z", visuals: pending }, "Mtg", started, on, "arvid-capture/events", finalize, onTrace),
      { initialProps: { on: true } });
    rerender({ on: false });
    await vi.advanceTimersByTimeAsync(0);
    await result.current.amend({ visuals: described });
    await result.current.amend({ micDevice: "Yeti" });
    expect(wM).toHaveBeenCalledTimes(4);
    expect(JSON.parse(wM.mock.calls[3][1] as string)).toMatchObject({ visuals: described, micDevice: "Yeti", endedAt: "2026-07-08T13:00:00.000Z" });
    expect(onTrace.mock.calls.filter(([t, d]) => t === "save" && (d as { at: string }).at === "amend")).toHaveLength(2);

    wM.mockImplementation(async () => { throw new Error("ENOSPC /Users/x/secret"); });
    await expect(result.current.amend({ micDevice: "Other" })).resolves.toBeUndefined();
    const errors = onTrace.mock.calls.filter(([t, d]) => t === "save" && (d as { at: string }).at === "error");
    expect(errors).toEqual([["save", { what: "meeting_json", at: "error", stage: "write" }]]);
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("secret");
  });
});
