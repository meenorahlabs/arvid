// @vitest-environment jsdom
// The whole chain for a photo refused at a photo limit, with the real parts:
// the describer each build's seam exports (pipelineSeam.ts → lib/visionApi;
// pipelineSeam.open.ts → activity/direct/accountDescribe), the hook and the
// photo list. Only the network (a fake fetch) and the disk (plugin-fs) are
// stand-ins. The team server's `429 {"error":"rate limited"}` stays exactly
// today's; the meeting server's answers put the sentence on screen while
// visual.txt and the meeting.json projection stay today's failed photo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, screen } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { _resetVisionStateForTests, makeDescribeImage as fullDescriber, visionDisabled } from "@/modules/capture/lib/visionApi";
import { makeDescribeImage as openDescriber, resetVisionLatch } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { useVisualContext } from "@/modules/capture/hooks/useVisualContext";
import { visualsProvenance, type DescribeImage, type VisualEntry } from "@/modules/capture/lib/visualContext";
import { VisualsSection } from "@/modules/capture/views/visuals";
import { renderInShell } from "../../../helpers/renderInShell";

const ROOT = "arvid-capture/events";
const STARTED = new Date(2026, 8, 8, 10, 30, 0);
const TARGET = `${ROOT}/capture_2026-09-08_103000/visual.txt`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const HOUR = { error: "photos used this hour", reason: "hour_used", limit: 40, retryAfterS: 1500 };
const MEETING = { error: "photos used this hour", reason: "hour_used", limit: 40 };
const TRIAL = { error: "trial photos used", reason: "trial_used", limit: 20 };

const answering = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const wireDeps = (fetchImpl: ReturnType<typeof vi.fn>, onTrace: ReturnType<typeof vi.fn>) => ({
  baseUrl: "https://gw.example.test", token: "tok-test", lang: "en",
  context: () => ({ history: [] }),
  fetchImpl: fetchImpl as unknown as typeof fetch,
  encode: async (bytes: Uint8Array, mime: string) => ({ bytes, mime, reencoded: false }),
  onTrace,
});
const lastBody = () => {
  const w = vi.mocked(writeTextFile).mock.calls.filter(([p]) => p === `${TARGET}.tmp`);
  return w.length ? String(w.at(-1)![1]) : null;
};

/** Photos into a live meeting, through describer → hook; the debounce and the write chain settled after each. */
async function photos(describe: DescribeImage, onTrace: ReturnType<typeof vi.fn>, count = 1) {
  const hook = renderHook(() => useVisualContext({ sessionName: "capture", startedAt: STARTED, live: true, rootDir: ROOT, describe, onTrace }));
  for (let n = 0; n < count; n++) {
    act(() => { hook.result.current.addImage(PNG, "image/png", "paste"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  }
  return hook.result.current.entries;
}
/** What the photo list shows in each photo's status span. */
function linesOnScreen(entries: VisualEntry[]): string[] {
  renderInShell(<VisualsSection onCamera={vi.fn()} entries={entries} enabled onImage={() => true} />);
  return screen.getAllByRole("listitem").map((li) => li.lastElementChild!.textContent ?? "");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 8, 8, 10, 31, 4));
  vi.mocked(writeTextFile).mockClear();
  _resetVisionStateForTests();
  beginCloudMeeting();
  resetVisionLatch();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("photo limits through the full build's describer (pipelineSeam.ts)", () => {
  it("the team server's 429 'rate limited': today's entry, today's trace line, no latch, the next photo sent", async () => {
    const fetchImpl = answering(429, { error: "rate limited" });
    const onTrace = vi.fn();
    const entries = await photos(fullDescriber(wireDeps(fetchImpl, onTrace)), onTrace, 2);
    expect(Object.keys(entries[0]).sort()).toEqual(["failure", "file", "id", "source", "status", "takenAt"]);
    expect(entries[0]).toMatchObject({ status: "failed", failure: "failed" });
    expect(linesOnScreen(entries)).toEqual(["No description — failed", "No description — failed"]);
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (no description — failed)\n[10:31:04] photo_02.png: (no description — failed)\n");
    expect(onTrace.mock.calls.filter(([t]) => t === "vision").map(([, d]) => d)[0]).toEqual({
      at: "error", takenAt: entries[0].takenAt.toISOString(), bytes: PNG.byteLength, reason: "http", status: 429, error: "rate limited",
      wireBytes: PNG.byteLength, reencoded: false, tail: 0,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(visionDisabled()).toBe(false);
  });

  it("the hour's 429: the sentence on screen; visual.txt and meeting.json as a failed photo; nothing from the body in the trace; the next photo sent", async () => {
    const fetchImpl = answering(429, HOUR);
    const onTrace = vi.fn();
    const entries = await photos(fullDescriber(wireDeps(fetchImpl, onTrace)), onTrace, 2);
    expect(linesOnScreen(entries)).toEqual([
      "You've used this hour's photos. More in 25 minutes.",
      "You've used this hour's photos. More in 25 minutes.",
    ]);
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (not added — photo limit reached)\n[10:31:04] photo_02.png: (not added — photo limit reached)\n");
    expect(visualsProvenance(entries)).toEqual(entries.map((e) => (
      { file: e.file, takenAt: e.takenAt.toISOString(), source: "paste", status: "failed", failure: "failed" })));
    const traced = JSON.stringify(onTrace.mock.calls);
    expect(traced).toContain('"limitReason":"hour_used"');
    for (const word of ["1500", "retryAfterS", '"limit"', "minutes", "photoLimit"]) expect(traced).not.toContain(word);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(visionDisabled()).toBe(false);
  });

  it("the hour's 429 without seconds: 'You've used this meeting's photos.'", async () => {
    const onTrace = vi.fn();
    const entries = await photos(fullDescriber(wireDeps(answering(429, MEETING), onTrace)), onTrace);
    expect(linesOnScreen(entries)).toEqual(["You've used this meeting's photos."]);
  });
});

describe("photo limits through the open build's describer (pipelineSeam.open.ts, account mode)", () => {
  it("the trial's 429 from the account's route: 'You've used the trial's 20 photos.', recorded as a failed photo", async () => {
    beginAccountMeeting({ server: "https://gw.example.test", key: "arvid_ck_test" });
    setAccountEvent("m-0123456789abcdef0123456789abcdef", "acc-test");
    const fetchImpl = answering(429, TRIAL);
    const onTrace = vi.fn();
    const describe = openDescriber({ ...wireDeps(fetchImpl, onTrace), invoke: vi.fn() as never });
    const entries = await photos(describe, onTrace);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("https://gw.example.test/api/events/m-0123456789abcdef0123456789abcdef/describe");
    expect(linesOnScreen(entries)).toEqual(["You've used the trial's 20 photos."]);
    expect(lastBody()).toBe("[10:31:04] photo_01.png: (not added — photo limit reached)\n");
    expect(visualsProvenance(entries)).toEqual([
      { file: "photo_01.png", takenAt: entries[0].takenAt.toISOString(), source: "paste", status: "failed", failure: "failed" },
    ]);
  });
});
