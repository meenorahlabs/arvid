// @vitest-environment jsdom
// The metadata writer and the meeting file's turn (lib/meetingFile): the folder is held from the pin until the
// stop-flush's (or the unmount flush's) write has settled, and only for the folder it held; the live writes stay on
// their own chain; `amend` writes inside the meeting's turn with a rename made since applied (a cleared name writes
// no name at all).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
}));
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { eventFolderName } from "@arvid/core/lib/transcript";
import { useMeetingMetadataSave } from "@/modules/capture/hooks/useMeetingMetadataSave";
import { inTurn, isHeld, renamedTo, setRenamed, setVisibility } from "@/lib/meetingFile";

const wM = vi.mocked(writeTextFile);
beforeEach(() => { wM.mockReset(); wM.mockImplementation(async () => {}); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const started = new Date(2026, 5, 29, 12, 1);
const ROOT = "arvid-capture/events";
const idOf = (session: string) => eventFolderName(session, started);
const finalize = () => ({ endedAt: "2026-07-08T13:00:00.000Z" });
const described = [{ file: "photo_01.png", takenAt: "2026-07-08T12:59:00.000Z", source: "paste" as const, status: "described" as const, model: "m" }];

/** The next write waits until the returned function is called. */
function holdNextWrite() {
  let go!: () => void;
  wM.mockImplementationOnce(() => new Promise<void>((r) => { go = r; }));
  return () => go();
}

describe("the hold", () => {
  it("is taken at the pin and lifted only after the stop-flush's write has settled", async () => {
    const id = idOf("HoldStop");
    const { rerender } = renderHook(({ on }) => useMeetingMetadataSave({ topic: "z" }, "HoldStop", started, on, ROOT, finalize), { initialProps: { on: false } });
    expect(isHeld(id)).toBe(false);
    rerender({ on: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(id)).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(isHeld(id)).toBe(true);
    const settle = holdNextWrite();
    rerender({ on: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(id)).toBe(true);            // the stop-flush is still in flight
    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(id)).toBe(false);
  });

  it("is lifted after a stop-flush that fails too", async () => {
    const id = idOf("HoldFail");
    const { rerender } = renderHook(({ on }) => useMeetingMetadataSave({ topic: "z" }, "HoldFail", started, on, ROOT), { initialProps: { on: true } });
    await vi.advanceTimersByTimeAsync(0);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    wM.mockImplementationOnce(async () => { throw new Error("disk full"); });
    rerender({ on: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(id)).toBe(false);
  });

  it("is lifted after the unmount flush's write has settled", async () => {
    const id = idOf("HoldUnmount");
    const { unmount } = renderHook(() => useMeetingMetadataSave({ topic: "z" }, "HoldUnmount", started, true, ROOT));
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(id)).toBe(true);
    const settle = holdNextWrite();
    unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(id)).toBe(true);
    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(id)).toBe(false);
  });

  it("moves to the new folder when another one is pinned, and lifts the old one", async () => {
    const { rerender } = renderHook(({ s }) => useMeetingMetadataSave({ topic: "z" }, s, started, true, ROOT), { initialProps: { s: "HoldOne" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(idOf("HoldOne"))).toBe(true);
    rerender({ s: "HoldTwo" });
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(idOf("HoldOne"))).toBe(false);
    expect(isHeld(idOf("HoldTwo"))).toBe(true);
  });

  it("a late release of one stop does not lift the hold a new pin of the same folder took", async () => {
    const id = idOf("HoldAgain");
    const { rerender } = renderHook(({ on }) => useMeetingMetadataSave({ topic: "z" }, "HoldAgain", started, on, ROOT), { initialProps: { on: true } });
    await vi.advanceTimersByTimeAsync(0);
    const settle = holdNextWrite();
    rerender({ on: false });
    await vi.advanceTimersByTimeAsync(0);
    rerender({ on: true });                   // pinned again before the stop-flush settled
    await vi.advanceTimersByTimeAsync(0);
    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(isHeld(id)).toBe(true);
  });

  it("the live writes do not wait for a turn", async () => {
    const id = idOf("HoldChain");
    renderHook(() => useMeetingMetadataSave({ topic: "z" }, "HoldChain", started, true, ROOT));
    let open!: () => void;
    void inTurn(id, () => new Promise<void>((r) => { open = r; }));
    await vi.advanceTimersByTimeAsync(0);
    expect(wM).toHaveBeenCalledTimes(1);      // the write at the pin went through at once
    open();
  });
});

describe("amend and a rename made afterwards", () => {
  async function ended(session: string, meta: Record<string, unknown>) {
    const r = renderHook(({ on }) => useMeetingMetadataSave(meta as never, session, started, on, ROOT, finalize), { initialProps: { on: true } });
    await vi.advanceTimersByTimeAsync(0);
    r.rerender({ on: false });
    await vi.advanceTimersByTimeAsync(0);
    return r.result.current;
  }

  it("keeps the new name and brings its own patch", async () => {
    const save = await ended("AmendName", { name: "Old", topic: "z" });
    setRenamed(idOf("AmendName"), "Renamed");
    await save.amend({ visuals: described });
    const body = JSON.parse(wM.mock.calls.at(-1)![1] as string);
    expect(body).toMatchObject({ name: "Renamed", topic: "z", visuals: described, endedAt: "2026-07-08T13:00:00.000Z" });
  });

  it("writes no name after a cleared rename", async () => {
    const save = await ended("AmendClear", { name: "Old", topic: "z" });
    setRenamed(idOf("AmendClear"), "");
    await save.amend({ visuals: described });
    const body = JSON.parse(wM.mock.calls.at(-1)![1] as string);
    expect(body).not.toHaveProperty("name");
    expect(body).toMatchObject({ topic: "z", visuals: described });
  });

  it("without a rename keeps the name it wrote", async () => {
    const save = await ended("AmendNone", { name: "Old" });
    expect(renamedTo(idOf("AmendNone"))).toBeUndefined();
    await save.amend({ visuals: described });
    expect(JSON.parse(wM.mock.calls.at(-1)![1] as string)).toMatchObject({ name: "Old" });
  });

  it("takes the rename at write time, after the job that was ahead of it", async () => {
    const id = idOf("AmendTurn");
    const save = await ended("AmendTurn", { name: "Old" });
    const calls = wM.mock.calls.length;
    let open!: () => void;
    void inTurn(id, () => new Promise<void>((r) => { open = r; }));
    const done = save.amend({ visuals: described });
    await vi.advanceTimersByTimeAsync(0);
    expect(wM.mock.calls.length).toBe(calls);          // waits for its turn
    setRenamed(id, "Renamed while it waited");
    open();
    await vi.advanceTimersByTimeAsync(0);
    await done;
    expect(JSON.parse(wM.mock.calls.at(-1)![1] as string)).toMatchObject({ name: "Renamed while it waited" });
  });

  it("a patch that changes nothing writes nothing, a rename made before it or not", async () => {
    const save = await ended("AmendSame", { name: "Old", visuals: described });
    const calls = wM.mock.calls.length;
    await save.amend({ visuals: described });
    setRenamed(idOf("AmendSame"), "Renamed");
    await save.amend({ visuals: described });
    expect(wM.mock.calls.length).toBe(calls);
  });

  it("keeps a visibility set afterwards over an older body, at write time, after the job that was ahead of it", async () => {
    const id = idOf("AmendVisibility");
    const save = await ended("AmendVisibility", { name: "Old", visibility: "team" });
    expect(JSON.parse(wM.mock.calls.at(-1)![1] as string)).toMatchObject({ visibility: "team" });
    let open!: () => void;
    void inTurn(id, () => new Promise<void>((r) => { open = r; }));
    const done = save.amend({ visuals: described });
    await vi.advanceTimersByTimeAsync(0);
    setVisibility(id, "private");
    open();
    await vi.advanceTimersByTimeAsync(0);
    await done;
    expect(JSON.parse(wM.mock.calls.at(-1)![1] as string)).toMatchObject({ name: "Old", visibility: "private", visuals: described });
  });
});
