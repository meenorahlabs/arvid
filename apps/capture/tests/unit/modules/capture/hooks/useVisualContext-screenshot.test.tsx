// @vitest-environment jsdom
// A screenshot through the hook (Rulings 9, 10, 11 and 14): addImage takes the
// kind beside the source, the describer is told the kind, the entry keeps the
// reading's line breaks and visual.txt writes them as " ¶ ". The file is
// photo_NN.png, numbered with the photos. A photo's describe input and entry
// are exactly today's, and the meeting's end refuses a screenshot as it
// refuses a photo.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));
import { writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { useVisualContext, type UseVisualContextOpts } from "@/modules/capture/hooks/useVisualContext";
import type { DescribeImage, VisualSource } from "@/modules/capture/lib/visualContext";

const writeFileM = vi.mocked(writeFile);
const writeTextM = vi.mocked(writeTextFile);
const ROOT = "arvid-capture/events";
const started = new Date(2026, 8, 8, 10, 30, 0);
const FOLDER = `${ROOT}/capture_2026-09-08_103000`;
const TARGET = `${FOLDER}/visual.txt`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff]);
const READING = "A spreadsheet of Q3 prices by product.\nProduct | Q3 | Q4\nBasic | 420 | 450";

const opts = (over: Partial<UseVisualContextOpts> = {}): UseVisualContextOpts => ({
  sessionName: "capture", startedAt: started, live: true, rootDir: ROOT, ...over,
});
async function settle(ms = 600) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
const lastBody = () => {
  const w = writeTextM.mock.calls.filter(([p]) => p === `${TARGET}.tmp`);
  return w.length ? String(w.at(-1)![1]) : null;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 8, 8, 10, 31, 4));
  writeFileM.mockClear();
  writeTextM.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe("a screenshot through useVisualContext", () => {
  it("lands as photo_NN.png numbered with the photos, marked screen + screenshot, and the describer is told the kind", async () => {
    const describe = vi.fn<DescribeImage>(async () => ({ text: READING }));
    const { result } = renderHook(() => useVisualContext(opts({ describe })));
    act(() => { result.current.addImage(JPG, "image/jpeg", "camera"); });
    act(() => { result.current.addImage(PNG, "image/png", "screen", "screenshot"); });
    await settle();
    expect(result.current.entries.map((e) => e.file)).toEqual(["photo_01.jpg", "photo_02.png"]);
    expect(result.current.entries[1]).toMatchObject({ source: "screen", kind: "screenshot", status: "described", text: READING });
    expect(describe.mock.calls[1][0]).toEqual({ bytes: PNG, mime: "image/png", takenAt: expect.any(Date), kind: "screenshot" });
    expect(writeFileM.mock.calls.map(([p]) => String(p))).toEqual([`${FOLDER}/photo_01.jpg.tmp`, `${FOLDER}/photo_02.png.tmp`]);
    expect(Array.from(writeFileM.mock.calls[1][1] as Uint8Array)).toEqual(Array.from(PNG));
  });

  for (const source of ["camera", "file", "paste"] as VisualSource[]) {
    it(`a photo (${source}): the describe input is exactly today's three keys, and the entry has no kind`, async () => {
      const describe = vi.fn<DescribeImage>(async () => ({ text: "A whiteboard." }));
      const { result } = renderHook(() => useVisualContext(opts({ describe })));
      act(() => { result.current.addImage(PNG, "image/png", source); });
      await settle();
      expect(Object.keys(describe.mock.calls[0][0]).sort()).toEqual(["bytes", "mime", "takenAt"]);
      expect("kind" in result.current.entries[0]).toBe(false);
      expect(result.current.entries[0].source).toBe(source);
    });
  }

  it("the entry keeps the reading's line breaks (each line trimmed, no blank lines); visual.txt writes them as ' ¶ '", async () => {
    const describe: DescribeImage = async () => ({ text: "  A slide. \r\n\r\nTitle | Owner\n" });
    const { result } = renderHook(() => useVisualContext(opts({ describe })));
    act(() => { result.current.addImage(PNG, "image/png", "screen", "screenshot"); });
    await settle();
    expect(result.current.entries[0].text).toBe("A slide.\nTitle | Owner");
    expect(lastBody()).toBe("[10:31:04] photo_01.png: A slide. ¶ Title | Owner\n");
  });

  it("a photo's description with line breaks is collapsed on the entry, as today", async () => {
    const describe: DescribeImage = async () => ({ text: "A whiteboard.\nThree boxes." });
    const { result } = renderHook(() => useVisualContext(opts({ describe })));
    act(() => { result.current.addImage(PNG, "image/png", "paste"); });
    await settle();
    expect(result.current.entries[0].text).toBe("A whiteboard. Three boxes.");
    expect(lastBody()).toBe("[10:31:04] photo_01.png: A whiteboard. Three boxes.\n");
  });

  it("a reading of blank lines only is a failed screenshot, as an empty description is a failed photo", async () => {
    const describe: DescribeImage = async () => ({ text: " \n\r\n " });
    const { result } = renderHook(() => useVisualContext(opts({ describe })));
    act(() => { result.current.addImage(PNG, "image/png", "screen", "screenshot"); });
    await settle();
    expect(result.current.entries[0]).toMatchObject({ status: "failed", failure: "failed", kind: "screenshot" });
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (no description — failed)\n");
  });

  it("after the meeting a screenshot is refused like a photo: false, no number used, nothing written", async () => {
    const describe = vi.fn<DescribeImage>(async () => ({ text: READING }));
    const { result } = renderHook(() => useVisualContext(opts({ describe, live: false })));
    let out: string | false = "x";
    act(() => { out = result.current.addImage(PNG, "image/png", "screen", "screenshot"); });
    await settle();
    expect(out).toBe(false);
    expect(result.current.entries).toEqual([]);
    expect(describe).not.toHaveBeenCalled();
    expect(writeFileM).not.toHaveBeenCalled();
  });
});
