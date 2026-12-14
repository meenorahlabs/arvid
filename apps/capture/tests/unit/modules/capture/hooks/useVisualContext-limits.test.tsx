// @vitest-environment jsdom
// A photo refused at a photo limit: the hook keeps the describer's typed
// limit on the entry (`photoLimit`), read once when the photo is refused,
// and records the photo exactly as any failed one — visual.txt's line, the
// meeting.json projection and the hook's own trace lines are today's.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { useVisualContext } from "@/modules/capture/hooks/useVisualContext";
import { visualsProvenance, type DescribeImage, type PhotoLimit } from "@/modules/capture/lib/visualContext";
import { VisionError } from "@/modules/capture/lib/visionApi";

const ROOT = "arvid-capture/events";
const STARTED = new Date(2026, 8, 8, 10, 30, 0);
const TARGET = `${ROOT}/capture_2026-09-08_103000/visual.txt`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const refusing = (rejection: unknown): DescribeImage => vi.fn(async () => { throw rejection; });
const hourError = () => new VisionError("http", { status: 429, error: "photos used this hour", photoLimit: { kind: "hour", minutes: 25 } });
/** The body of the LAST visual.txt.tmp write. */
const lastBody = () => {
  const w = vi.mocked(writeTextFile).mock.calls.filter(([p]) => p === `${TARGET}.tmp`);
  return w.length ? String(w.at(-1)![1]) : null;
};

/** One photo into a live meeting whose describer rejects; the debounce and the write chain settled. */
async function onePhoto(describe: DescribeImage) {
  const onTrace = vi.fn();
  const { result } = renderHook(() => useVisualContext({ sessionName: "capture", startedAt: STARTED, live: true, rootDir: ROOT, describe, onTrace }));
  act(() => { result.current.addImage(PNG, "image/png", "paste"); });
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  return { result, onTrace };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 8, 8, 10, 31, 4));
  vi.mocked(writeTextFile).mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe("useVisualContext — a photo refused at a photo limit", () => {
  const LIMITS: PhotoLimit[] = [{ kind: "hour", minutes: 25 }, { kind: "meeting" }, { kind: "trial", limit: 20 }];
  for (const photoLimit of LIMITS) {
    it(`keeps photoLimit ${JSON.stringify(photoLimit)} on the failed entry`, async () => {
      const { result } = await onePhoto(refusing(new VisionError("http", { status: 429, photoLimit })));
      expect(result.current.entries).toHaveLength(1);
      expect(result.current.entries[0]).toMatchObject({ file: "photo_01.png", status: "failed", failure: "failed", photoLimit });
    });
  }

  it("visual.txt's line, the meeting.json projection and the hook's trace lines are today's failed photo's", async () => {
    const { result, onTrace } = await onePhoto(refusing(hourError()));
    const [entry] = result.current.entries;
    expect(entry.photoLimit).toEqual({ kind: "hour", minutes: 25 });
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (not added — photo limit reached)\n");
    expect(visualsProvenance(result.current.entries)).toEqual([
      { file: "photo_01.png", takenAt: entry.takenAt.toISOString(), source: "paste", status: "failed", failure: "failed" },
    ]);
    expect(onTrace.mock.calls.filter(([t]) => t === "visual").map(([, d]) => d)).toEqual([
      { at: "added", file: "photo_01.png", source: "paste", bytes: PNG.byteLength },
      { at: "failed", file: "photo_01.png", reason: "error" },
    ]);
  });

  it("is read once, when the photo is refused: half an hour later the entry still says 25 minutes", async () => {
    const { result } = await onePhoto(refusing(hourError()));
    await act(async () => { await vi.advanceTimersByTimeAsync(30 * 60 * 1000); });
    expect(result.current.entries[0].photoLimit).toEqual({ kind: "hour", minutes: 25 });
  });

  it("a rejection without a photoLimit — an Error, the team server's 429, a string, undefined, an unknown kind — is today's entry, with no photoLimit key", async () => {
    const REJECTIONS: unknown[] = [
      new Error("502 from the gateway"),
      new VisionError("http", { status: 429, error: "rate limited" }),
      "boom",
      undefined,
      Object.assign(new Error("describe: refused"), { photoLimit: { kind: "minute", minutes: 2 } }),
    ];
    for (const rejection of REJECTIONS) {
      vi.mocked(writeTextFile).mockClear();
      vi.setSystemTime(new Date(2026, 8, 8, 10, 31, 4));
      const { result } = await onePhoto(refusing(rejection));
      expect(result.current.entries).toHaveLength(1);
      expect(Object.keys(result.current.entries[0]).sort()).toEqual(["failure", "file", "id", "source", "status", "takenAt"]);
      expect(result.current.entries[0]).toMatchObject({ status: "failed", failure: "failed" });
      expect(lastBody()).toBe("[10:31:04] photo_01.png: (no description — failed)\n");
    }
  });
});
