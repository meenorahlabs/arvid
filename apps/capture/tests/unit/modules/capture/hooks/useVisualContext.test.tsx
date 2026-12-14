// @vitest-environment jsdom
// useVisualContext (MEE-214 slice 1): the IO owner for photos added during a
// live meeting. A photo's bytes land as photo_NN.<ext> in the event folder;
// its record is one line in visual.txt (the notes.txt line shape, capture-
// stamped), rewritten whole — tmp + rename, never-empty, content-keyed
// debounce, the useNotesSave shape — as descriptions arrive through the
// INJECTED `describe`. `settle()` is what beforeSync awaits: in-flight
// descriptions, capped, then a flush.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));
import { mkdir, writeFile, writeTextFile, rename } from "@tauri-apps/plugin-fs";
import { useVisualContext, type UseVisualContextOpts } from "@/modules/capture/hooks/useVisualContext";
import { SETTLE_CAP_MS, type DescribeImage, type VisualEntry } from "@/modules/capture/lib/visualContext";

const mkdirM = vi.mocked(mkdir);
const writeFileM = vi.mocked(writeFile);
const writeTextM = vi.mocked(writeTextFile);
const renameM = vi.mocked(rename);

const ROOT = "arvid-capture/events";
const started = new Date(2026, 8, 8, 10, 30, 0);
const FOLDER = `${ROOT}/capture_2026-09-08_103000`;
const TARGET = `${FOLDER}/visual.txt`;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff]);

const opts = (over: Partial<UseVisualContextOpts> = {}): UseVisualContextOpts => ({
  sessionName: "capture", startedAt: started, live: true, rootDir: ROOT, ...over,
});

/** Let the debounce fire and the awaited write chain settle. */
async function settle(ms = 600) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
/** The body of the LAST visual.txt.tmp write. */
const lastBody = () => {
  const w = writeTextM.mock.calls.filter(([p]) => p === `${TARGET}.tmp`);
  return w.length ? String(w.at(-1)![1]) : null;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 8, 8, 10, 31, 4));
  mkdirM.mockClear(); writeFileM.mockClear(); writeTextM.mockClear(); renameM.mockClear();
  mkdirM.mockImplementation(async () => {});
  writeFileM.mockImplementation(async () => {});
  writeTextM.mockImplementation(async () => {});
  renameM.mockImplementation(async () => {});
});
afterEach(() => { vi.useRealTimers(); });

describe("useVisualContext — the photo and its line", () => {
  it("1. writes the bytes to <folder>/photo_01.png, and the pending line to visual.txt.tmp -> rename", async () => {
    // A describer that never answers, so the entry is genuinely in flight.
    const describeFn: DescribeImage = vi.fn(() => new Promise(() => {}));
    const { result } = renderHook(() => useVisualContext(opts({ describe: describeFn })));
    let accepted: string | false = false;
    act(() => { accepted = result.current.addImage(PNG, "image/png", "paste"); });
    // The id IS the new entry's: the camera watches that photo's status by it.
    expect(accepted).toBe(result.current.entries[0].id);
    expect(result.current.entries).toHaveLength(1);
    expect(result.current.entries[0]).toMatchObject({ file: "photo_01.png", source: "paste", status: "pending" });
    await settle();

    expect(mkdirM).toHaveBeenCalledTimes(1);
    expect(writeFileM).toHaveBeenCalledTimes(1);
    // tmp + rename, like visual.txt below: a crash mid-write leaves
    // photo_01.png.tmp — a name no sync whitelist admits — never a truncated
    // photo_01.png that the next launch's sweep would upload, create-only,
    // for good.
    expect(writeFileM.mock.calls[0][0]).toBe(`${FOLDER}/photo_01.png.tmp`);
    expect(writeFileM.mock.calls[0][1]).toBe(PNG);
    expect(writeFileM.mock.calls[0][2]).not.toMatchObject({ append: true });
    expect(renameM.mock.calls[0]).toEqual([`${FOLDER}/photo_01.png.tmp`, `${FOLDER}/photo_01.png`, expect.anything()]);
    expect(renameM.mock.invocationCallOrder[0]).toBeGreaterThan(writeFileM.mock.invocationCallOrder[0]);
    // The record: notes.txt shape, capture-stamped, marked pending — never
    // straight onto the target, never appended.
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (description pending)\n");
    expect(writeTextM.mock.calls.some(([p]) => p === TARGET)).toBe(false);
    expect(renameM.mock.calls.at(-1)).toEqual([`${TARGET}.tmp`, TARGET, expect.anything()]);
  });

  it("2. a description that lands rewrites the line with the text and records the model — stamp stays the CAPTURE moment", async () => {
    let resolveDescribe!: (v: { text: string; model?: string }) => void;
    const describeFn: DescribeImage = vi.fn(() => new Promise((res) => { resolveDescribe = res; }));
    const onTrace = vi.fn();
    const { result } = renderHook(() => useVisualContext(opts({ describe: describeFn, onTrace })));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    const handed = describeFn.mock.calls[0][0];
    expect(handed.bytes).toBe(PNG);
    expect(handed.mime).toBe("image/png");
    // The describer gets the VERY Date the record is stamped with — identity,
    // not equality: the call is synchronous with the capture, so a fresh
    // `new Date()` at the call site would be the same instant and an equality
    // check could never tell the two apart.
    expect(handed.takenAt).toBe(result.current.entries[0].takenAt);
    await settle();
    expect(lastBody()).toContain("(description pending)");

    // The description arrives a minute later; the line keeps the capture stamp.
    vi.setSystemTime(new Date(2026, 8, 8, 10, 32, 30));
    await act(async () => { resolveDescribe({ text: "A bench.\nAn O-ring out of its groove.", model: "vision-test" }); });
    await settle();

    expect(result.current.entries[0]).toMatchObject({ status: "described", text: "A bench. An O-ring out of its groove.", model: "vision-test" });
    expect(lastBody()).toBe("[10:31:04] photo_01.png: A bench. An O-ring out of its groove.\n");
    // Traced as classification only — never the text.
    const described = onTrace.mock.calls.find(([t, d]) => t === "visual" && (d as { at: string }).at === "described");
    expect(described).toBeTruthy();
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("O-ring");
  });

  it("3. a rejected describe marks the line failed; the photo is still on disk and nothing throws", async () => {
    const describeFn: DescribeImage = vi.fn(async () => { throw new Error("502 from the gateway"); });
    const onTrace = vi.fn();
    const { result } = renderHook(() => useVisualContext(opts({ describe: describeFn, onTrace })));
    act(() => { result.current.addImage(JPG, "image/jpeg", "file"); });
    await settle();

    expect(writeFileM.mock.calls[0][0]).toBe(`${FOLDER}/photo_01.jpg.tmp`);
    expect(result.current.entries[0]).toMatchObject({ status: "failed", failure: "failed" });
    expect(lastBody()).toBe("[10:31:04] photo_01.jpg: (no description — failed)\n");
    expect(onTrace).toHaveBeenCalledWith("visual", expect.objectContaining({ at: "failed", file: "photo_01.jpg" }));
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("502");
  });

  it("4. empty text from the describer counts as failed, not as a blank description", async () => {
    const describeFn: DescribeImage = vi.fn(async () => ({ text: "  \n " }));
    const { result } = renderHook(() => useVisualContext(opts({ describe: describeFn })));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await settle();
    expect(result.current.entries[0]).toMatchObject({ status: "failed", failure: "failed" });
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (no description — failed)\n");
  });

  it("5. no describer injected: fail CLOSED — the line says unavailable, nothing is in flight, settle is immediate", async () => {
    const { result } = renderHook(() => useVisualContext(opts()));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    expect(result.current.entries[0]).toMatchObject({ status: "failed", failure: "unavailable" });
    let settled = false;
    await act(async () => {
      const p = result.current.settle().then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      await p;
    });
    expect(settled).toBe(true);
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (no description — unavailable)\n");
  });

  it("6. numbers sequentially across extensions, in capture order", async () => {
    const { result } = renderHook(() => useVisualContext(opts()));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    vi.setSystemTime(new Date(2026, 8, 8, 10, 47, 22));
    act(() => { result.current.addImage(JPG, "image/jpeg", "file"); });
    await settle();
    expect(writeFileM.mock.calls.map(([p]) => p)).toEqual([`${FOLDER}/photo_01.png.tmp`, `${FOLDER}/photo_02.jpg.tmp`]);
    expect(renameM.mock.calls.filter(([, to]) => to !== TARGET).map(([from, to]) => [from, to])).toEqual([
      [`${FOLDER}/photo_01.png.tmp`, `${FOLDER}/photo_01.png`],
      [`${FOLDER}/photo_02.jpg.tmp`, `${FOLDER}/photo_02.jpg`],
    ]);
    expect(lastBody()).toBe(
      "[10:31:04] photo_01.png: (no description — unavailable)\n" +
      "[10:47:22] photo_02.jpg: (no description — unavailable)\n",
    );
  });

  it("7. refuses when not live, when no folder is pinned, and for an unsupported mime — without consuming a number", async () => {
    const { result, rerender } = renderHook((p: UseVisualContextOpts) => useVisualContext(p), { initialProps: opts({ live: false }) });
    expect(result.current.addImage(PNG, "image/png", "paste")).toBe(false);
    rerender(opts({ startedAt: null, live: true }));
    expect(result.current.addImage(PNG, "image/png", "paste")).toBe(false);
    rerender(opts());
    expect(result.current.addImage(PNG, "image/gif", "paste")).toBe(false);
    await settle();
    expect(writeFileM).not.toHaveBeenCalled();
    expect(writeTextM).not.toHaveBeenCalled();
    expect(result.current.entries).toHaveLength(0);
    // The first ACCEPTED photo is still photo_01.
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await settle();
    expect(writeFileM.mock.calls[0][0]).toBe(`${FOLDER}/photo_01.png.tmp`);
  });

  it("8. never-empty: with no entries nothing is ever written, and the next meeting starts at photo_01 again", async () => {
    const { result, rerender } = renderHook((p: UseVisualContextOpts) => useVisualContext(p), { initialProps: opts() });
    await settle();
    expect(writeTextM).not.toHaveBeenCalled();
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await settle();
    expect(result.current.entries).toHaveLength(1);

    // Meeting 2 (Start again): a new folder, a clean list, numbering restarts.
    writeFileM.mockClear(); writeTextM.mockClear();
    const started2 = new Date(2026, 8, 8, 11, 0, 0);
    rerender(opts({ startedAt: started2 }));
    expect(result.current.entries).toHaveLength(0);
    await settle();
    expect(writeTextM).not.toHaveBeenCalled();   // no "" written over anything
    act(() => { result.current.addImage(JPG, "image/jpeg", "file"); });
    await settle();
    expect(writeFileM.mock.calls[0][0]).toBe(`${ROOT}/capture_2026-09-08_110000/photo_01.jpg.tmp`);
  });

  it("9. a failed photo write is traced once and the record still gets its description", async () => {
    writeFileM.mockImplementation(async () => { throw new Error("EACCES /Users/x/secret"); });
    const describeFn: DescribeImage = vi.fn(async () => ({ text: "Still described." }));
    const onTrace = vi.fn();
    const { result } = renderHook(() => useVisualContext(opts({ describe: describeFn, onTrace })));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await settle();
    expect(result.current.entries.map((e) => e.status)).toEqual(["described", "described"]);
    expect(lastBody()).toContain("photo_01.png: Still described.");
    const photoErrors = onTrace.mock.calls.filter(([t, d]) =>
      t === "save" && (d as { what: string }).what === "photo");
    expect(photoErrors).toHaveLength(1);   // latched: the first failure only
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("secret");
    expect(renameM.mock.calls.filter(([, to]) => to !== TARGET)).toEqual([]);   // a failed write is never renamed into place
  });

  it("9b. a failed photo RENAME is the photo's failure — traced once — and the record still gets its description", async () => {
    renameM.mockImplementation(async (_from, to) => {
      if (!String(to).endsWith("/visual.txt")) throw new Error("EBUSY /Users/x/secret");
    });
    const describeFn: DescribeImage = vi.fn(async () => ({ text: "Still described." }));
    const onTrace = vi.fn();
    const { result } = renderHook(() => useVisualContext(opts({ describe: describeFn, onTrace })));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await settle();
    expect(result.current.entries.map((e) => e.status)).toEqual(["described", "described"]);
    expect(lastBody()).toContain("photo_01.png: Still described.");
    expect(writeFileM).toHaveBeenCalledTimes(2);   // both .tmp writes happened; both renames failed
    const photoErrors = onTrace.mock.calls.filter(([t, d]) =>
      t === "save" && (d as { what: string }).what === "photo");
    expect(photoErrors).toHaveLength(1);
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("secret");
  });

  it("13. a failed visual.txt write is traced once, never throws, and a flush of the SAME body retries once the disk recovers", async () => {
    writeTextM.mockImplementation(async () => { throw new Error("ENOSPC /Users/x/secret"); });
    const onTrace = vi.fn();
    const { result } = renderHook(() => useVisualContext(opts({ onTrace })));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await settle();
    expect(renameM.mock.calls.filter(([, to]) => to === TARGET)).toEqual([]);   // died before visual.txt's rename
    act(() => { result.current.addImage(JPG, "image/jpeg", "file"); });   // a second body, still failing
    await settle();
    const visualErrors = onTrace.mock.calls.filter(([t, d]) =>
      t === "save" && (d as { what: string }).what === "visual");
    expect(visualErrors).toHaveLength(1);   // latched: the first failure only
    expect(JSON.stringify(onTrace.mock.calls)).not.toContain("secret");

    // The disk recovers. Nothing has changed since the last attempt, so this
    // retry exists only because a failure releases the in-flight marker —
    // otherwise the content-keyed skip would treat the body as already queued.
    writeTextM.mockImplementation(async () => {});
    await act(async () => { await result.current.settle(); });
    expect(lastBody()).toBe(
      "[10:31:04] photo_01.png: (no description — unavailable)\n" +
      "[10:31:04] photo_02.jpg: (no description — unavailable)\n",
    );
    expect(renameM.mock.calls.filter(([, to]) => to === TARGET)).toHaveLength(1);
  });

  it("14. flushes on unmount, so a change still inside the debounce is not lost", async () => {
    const { result, unmount } = renderHook(() => useVisualContext(opts()));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });   // inside the debounce
    expect(writeTextM).not.toHaveBeenCalled();
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (no description — unavailable)\n");
  });
});

describe("useVisualContext — settle (what beforeSync awaits)", () => {
  it("10. waits for an in-flight describe, and the file written at settle carries the landed text, not the stale pending line", async () => {
    let resolveDescribe!: (v: { text: string }) => void;
    const describeFn: DescribeImage = vi.fn(() => new Promise((res) => { resolveDescribe = res; }));
    const { result } = renderHook(() => useVisualContext(opts({ describe: describeFn })));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });

    let settled = false;
    let landed: VisualEntry[] | null = null;
    let p!: Promise<void>;
    await act(async () => {
      p = result.current.settle().then((entries) => { settled = true; landed = entries; });
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(settled).toBe(false);   // held by the describe

    await act(async () => {
      resolveDescribe({ text: "Landed.", model: "vision-test" });
      await vi.advanceTimersByTimeAsync(0);
      await p;
    });
    expect(settled).toBe(true);
    expect(lastBody()).toBe("[10:31:04] photo_01.png: Landed.\n");
    expect(renameM.mock.calls.at(-1)![1]).toBe(TARGET);
    // settle RESOLVES WITH the settled entries — the ref's truth, what the
    // Activity amends meeting.json from before the folder is planned
    // (render state may not have caught up inside the same async turn).
    expect(landed).toEqual([expect.objectContaining({ file: "photo_01.png", status: "described", text: "Landed.", model: "vision-test" })]);
  });

  it("11. is bounded: a describe that never returns releases settle at SETTLE_CAP_MS with the pending line on disk", async () => {
    const describeFn: DescribeImage = vi.fn(() => new Promise(() => {}));   // hangs forever
    const { result } = renderHook(() => useVisualContext(opts({ describe: describeFn })));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });

    let settled = false;
    let landed: VisualEntry[] | null = null;
    let p!: Promise<void>;
    await act(async () => {
      p = result.current.settle().then((entries) => { settled = true; landed = entries; });
      await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS - 1);
    });
    expect(settled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await p;
    });
    expect(settled).toBe(true);
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (description pending)\n");
    expect(landed).toEqual([expect.objectContaining({ status: "pending" })]);   // honest: still pending
  });

  it("12. the live true->false edge flushes the pending debounce (the no-sync path: beforeSync never runs there)", async () => {
    const { rerender, result } = renderHook((p: UseVisualContextOpts) => useVisualContext(p), { initialProps: opts() });
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });   // inside the debounce
    expect(writeTextM).not.toHaveBeenCalled();
    rerender(opts({ live: false }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (no description — unavailable)\n");
  });
});
