// @vitest-environment jsdom
// The larger view's pictures come from the meeting folder through the hook that
// wrote them (main has the files; the panel never reads one). Only a name of
// the meeting's own images is read, from the pinned folder; anything else, no
// folder, or a failed read answers null.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async () => new Uint8Array([7, 7, 7])),
}));
import { readFile } from "@tauri-apps/plugin-fs";
import { useVisualContext, type UseVisualContextOpts } from "@/modules/capture/hooks/useVisualContext";

const readFileM = vi.mocked(readFile);
const ROOT = "arvid-capture/events";
const started = new Date(2026, 8, 8, 10, 30, 0);
const FOLDER = `${ROOT}/capture_2026-09-08_103000`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const opts = (over: Partial<UseVisualContextOpts> = {}): UseVisualContextOpts => ({ sessionName: "capture", startedAt: started, live: true, rootDir: ROOT, ...over });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 8, 8, 10, 31, 4)); readFileM.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe("readImage", () => {
  it("reads an image of this meeting from its folder by its file name", async () => {
    const { result } = renderHook(() => useVisualContext(opts()));
    act(() => { result.current.addImage(PNG, "image/png", "screen", "screenshot"); });
    let bytes: Uint8Array | null = null;
    await act(async () => { bytes = await result.current.readImage("photo_01.png"); });
    expect(readFileM.mock.calls).toEqual([[`${FOLDER}/photo_01.png`, { baseDir: 1 }]]);
    expect(Array.from(bytes!)).toEqual([7, 7, 7]);
  });

  it("never reads a name that is not one of the meeting's images", async () => {
    const { result } = renderHook(() => useVisualContext(opts()));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    for (const name of ["photo_02.png", "../visual.txt", "/etc/hosts", "photo_01.png/../../x", ""]) {
      let out: Uint8Array | null = new Uint8Array();
      await act(async () => { out = await result.current.readImage(name); });
      expect(out, name).toBeNull();
    }
    expect(readFileM).not.toHaveBeenCalled();
  });

  it("a read that fails answers null", async () => {
    readFileM.mockRejectedValueOnce(new Error("gone"));
    const { result } = renderHook(() => useVisualContext(opts()));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    let out: Uint8Array | null = new Uint8Array();
    await act(async () => { out = await result.current.readImage("photo_01.png"); });
    expect(out).toBeNull();
  });

  it("with no meeting folder pinned: null, nothing read", async () => {
    const { result } = renderHook(() => useVisualContext(opts({ startedAt: null })));
    let out: Uint8Array | null = new Uint8Array();
    await act(async () => { out = await result.current.readImage("photo_01.png"); });
    expect(out).toBeNull();
    expect(readFileM).not.toHaveBeenCalled();
  });
});
