// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
}));
import { mkdir, writeTextFile } from "@tauri-apps/plugin-fs";
import { openTrace, openAppTrace, appTraceName } from "@/modules/capture/lib/trace";
import { eventFolderName } from "@arvid/core/lib/transcript";
import { LOGS_DIR } from "@/modules/capture/storage";

const mkdirM = vi.mocked(mkdir);
const wM = vi.mocked(writeTextFile);
beforeEach(() => { mkdirM.mockClear(); wM.mockClear(); });

const fixedNow = () => new Date("2026-06-26T10:10:00.000Z");
const parsed = () => wM.mock.calls.map(c => JSON.parse((c[1] as string).trim()));

describe("openTrace", () => {
  it("mkdirs logs/ and writes session_start to logs/<session>.jsonl in append mode", async () => {
    const tw = openTrace("meeting_2026-06-26_1010", fixedNow);
    await tw.ready;
    expect(mkdirM).toHaveBeenCalledWith(`${LOGS_DIR}`, expect.objectContaining({ baseDir: 1, recursive: true }));
    const [path, line, opts] = wM.mock.calls[0];
    expect(path).toBe(`${LOGS_DIR}/meeting_2026-06-26_1010.jsonl`);
    expect(opts).toMatchObject({ baseDir: 1, append: true });
    expect(line as string).toMatch(/\n$/);
    expect(JSON.parse((line as string).trim())).toEqual({
      t: "2026-06-26T10:10:00.000Z", type: "session_start", data: { sessionName: "meeting_2026-06-26_1010" },
    });
  });

  // close() fires when the NEXT session opens or the app unmounts — which can
  // be long after the meeting ended. The 2026-08-11 trace stamped `session_end`
  // 84 minutes late for exactly this reason. The closing line must not claim to
  // mark the session's end; `relay_state disconnected` already does.
  it("log() appends {t,type,data}; close() writes trace_closed, never session_end", async () => {
    const tw = openTrace("s", fixedNow);
    await tw.ready;
    wM.mockClear();
    await tw.log("system_audio", { event: "error", reason: "create-tap" });
    await tw.close();
    const lines = parsed();
    expect(lines[0]).toEqual({ t: "2026-06-26T10:10:00.000Z", type: "system_audio", data: { event: "error", reason: "create-tap" } });
    expect(lines[1]).toEqual({ t: "2026-06-26T10:10:00.000Z", type: "trace_closed" });
    expect(lines.map((l) => l.type)).not.toContain("session_end");
  });

  it("log() without data omits the data key", async () => {
    const tw = openTrace("s", fixedNow);
    await tw.ready;
    wM.mockClear();
    await tw.log("relay_state");
    expect(parsed()[0]).toEqual({ t: "2026-06-26T10:10:00.000Z", type: "relay_state" });
  });

  it("all writes target the one session file and end in a newline", async () => {
    const tw = openTrace("sess", fixedNow);
    await tw.log("a"); await tw.log("b"); await tw.close();
    for (const [path, line] of wM.mock.calls) {
      expect(path).toBe(`${LOGS_DIR}/sess.jsonl`);
      expect(line as string).toMatch(/\n$/);
    }
  });

  // ── The dropped-first-line defect (MEE-122 finding 1) ─────────────────────
  // openTrace used to be async, so App.tsx's traceRef stayed null through the
  // commit that moves the session into "connecting" — and that line, the most
  // diagnostic one there is, was dropped from every session ever recorded.

  it("returns the writer synchronously, so a caller can log in the same tick", () => {
    const tw = openTrace("s", fixedNow);
    expect(tw).not.toBeInstanceOf(Promise);
    expect(typeof tw.log).toBe("function");
    expect(typeof tw.close).toBe("function");
  });

  it("queues a log() issued before mkdir resolves instead of dropping it", async () => {
    let release!: () => void;
    mkdirM.mockImplementationOnce(
      () => new Promise<void>((r) => { release = () => r(); }),
    );
    const tw = openTrace("s", fixedNow);
    // Same tick as open, while mkdir is still pending. This is the exact shape
    // of the relay_state "connecting" line that was being lost.
    const written = tw.log("relay_state", { state: "connecting" });
    // Drain the microtask queue before asserting. Without this the assertion is
    // vacuous — promise callbacks defer by a microtask regardless, so a writer
    // that merely fire-and-forgets the mkdir would also "not have been called"
    // at this instant, and the race would pass the test. Verified by mutation.
    await new Promise((r) => setTimeout(r, 0));
    expect(wM).not.toHaveBeenCalled();
    release();
    await written;
    expect(parsed()).toEqual([
      { t: "2026-06-26T10:10:00.000Z", type: "session_start", data: { sessionName: "s" } },
      { t: "2026-06-26T10:10:00.000Z", type: "relay_state", data: { state: "connecting" } },
    ]);
  });

  it("still writes subsequent lines when mkdir rejects", async () => {
    mkdirM.mockRejectedValueOnce(new Error("EACCES"));
    const tw = openTrace("s", fixedNow);
    await tw.log("relay_state", { state: "connecting" });
    expect(parsed()).toEqual([
      { t: "2026-06-26T10:10:00.000Z", type: "session_start", data: { sessionName: "s" } },
      { t: "2026-06-26T10:10:00.000Z", type: "relay_state", data: { state: "connecting" } },
    ]);
  });

  // ── Heartbeat + dropped-write accounting (MEE-122 findings 3 and 4) ───────
  // A gap in the file is otherwise unattributable: idle, frozen, killed, and
  // dead-writer all look identical. And swallowed writes leave no record, so a
  // full disk reads exactly like a quiet meeting.

  it("emits a heartbeat with elapsed seconds while the session is open", async () => {
    vi.useFakeTimers();
    let clock = new Date("2026-06-26T10:10:00.000Z").getTime();
    const tickingNow = () => new Date(clock);
    const tw = openTrace("s", tickingNow, 1000);
    await tw.ready;
    wM.mockClear();
    clock += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(parsed()[0]).toEqual({
      t: "2026-06-26T10:10:01.000Z", type: "heartbeat", data: { upSeconds: 1 },
    });
    await tw.close();
    vi.useRealTimers();
  });

  it("stops the heartbeat once closed", async () => {
    vi.useFakeTimers();
    const tw = openTrace("s", fixedNow, 1000);
    await tw.ready;
    await tw.close();
    wM.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(wM).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("counts swallowed write failures and reports them on the next heartbeat", async () => {
    vi.useFakeTimers();
    let clock = new Date("2026-06-26T10:10:00.000Z").getTime();
    const tickingNow = () => new Date(clock);
    const tw = openTrace("s", tickingNow, 1000);
    await tw.ready;
    wM.mockRejectedValueOnce(new Error("ENOSPC"));
    await tw.log("relay_state", { state: "live" });
    wM.mockClear();
    clock += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(parsed()[0]).toEqual({
      t: "2026-06-26T10:10:01.000Z", type: "heartbeat",
      data: { upSeconds: 1, droppedLines: 1 },
    });
    await tw.close();
    vi.useRealTimers();
  });

  // The writer deliberately outlives the meeting — post-meeting sync still
  // writes here — so without an explicit stop an idle app appends a heartbeat
  // every minute forever. Observed on 0.0.40: ticks kept coming at 60/120/180
  // after the session had ended.
  it("stopHeartbeat() halts the ticks but leaves the writer usable", async () => {
    vi.useFakeTimers();
    const tw = openTrace("s", fixedNow, 1000);
    await tw.ready;
    tw.stopHeartbeat();
    wM.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(wM).not.toHaveBeenCalled();
    // Event-driven writes must still land — sync happens after the meeting.
    await tw.log("sync_folder_done", { result: "synced" });
    expect(parsed().map((l) => l.type)).toEqual(["sync_folder_done"]);
    await tw.close();
    vi.useRealTimers();
  });

  it("stopHeartbeat() is idempotent and safe after close()", async () => {
    vi.useFakeTimers();
    const tw = openTrace("s", fixedNow, 1000);
    await tw.ready;
    tw.stopHeartbeat();
    await tw.close();
    tw.stopHeartbeat();
    wM.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(wM).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  // A meeting shorter than one heartbeat interval never ticks, so the closing
  // line is the only place a swallowed write can still be reported.
  it("close() reports droppedLines when writes were lost", async () => {
    const tw = openTrace("s", fixedNow);
    await tw.ready;
    wM.mockRejectedValueOnce(new Error("ENOSPC"));
    await tw.log("relay_state", { state: "live" });
    wM.mockClear();
    await tw.close();
    expect(parsed()[0]).toEqual({
      t: "2026-06-26T10:10:00.000Z", type: "trace_closed", data: { droppedLines: 1 },
    });
  });

  it("omits droppedLines entirely when nothing was lost", async () => {
    vi.useFakeTimers();
    const tw = openTrace("s", fixedNow, 1000);
    await tw.ready;
    wM.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(parsed()[0].data).not.toHaveProperty("droppedLines");
    await tw.close();
    vi.useRealTimers();
  });
});

// ── The app-level trace (MEE-224) ────────────────────────────────────────────
// The session writer opens at Start, but the launch sweep fires 3 s after
// MOUNT — so its `sync_disabled` line, the one that explains an outage, was
// written into nothing. This writer exists from mount for exactly that.
describe("openAppTrace", () => {
  // Pinned to one zone so the local-vs-UTC claim is actually TESTED: at 00:30
  // local in Europe/Oslo the UTC date is still the day before, so a
  // UTC-based appTraceName names the wrong file here. (A mid-morning launch
  // had the same date in both, and a UTC mutation survived.) Node re-reads
  // TZ on assignment; the ISO guard below proves it took effect. The Date is
  // built inside each test, after the zone is set — its epoch depends on it.
  const savedTz = process.env.TZ;
  beforeAll(() => { process.env.TZ = "Europe/Oslo"; });
  afterAll(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });
  const launch = () => new Date(2026, 8, 8, 0, 30, 15);
  const atLaunch = () => launch();

  it("names the file app_<LOCAL date> — the launch date the operator knows, not the UTC one", () => {
    expect(launch().toISOString()).toBe("2026-09-07T22:30:15.000Z");   // the zone took effect
    expect(appTraceName(launch())).toBe("app_2026-09-08");
    // A session file always carries the six-digit time suffix — even one
    // whose slug happens to be "app" — so the app file can never be mistaken
    // for a meeting's, nor overwrite one.
    expect(eventFolderName("app", launch())).toBe("app_2026-09-08_003015");
  });

  it("opens logs/app_<date>.jsonl and writes session_start there", async () => {
    const tw = openAppTrace(atLaunch);
    await tw.ready;
    const [path, line] = wM.mock.calls[0];
    expect(path).toBe(`${LOGS_DIR}/app_2026-09-08.jsonl`);
    expect(JSON.parse((line as string).trim())).toMatchObject({ type: "session_start", data: { sessionName: "app_2026-09-08" } });
  });

  // The heartbeat timestamps a death DURING a meeting. A writer that lives for
  // the whole app run would tick once a minute for days — the flood the
  // session writer's stopHeartbeat() exists to end.
  it("never heartbeats, however long the app stays open", async () => {
    vi.useFakeTimers();
    const tw = openAppTrace(atLaunch);
    await tw.ready;
    wM.mockClear();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(wM).not.toHaveBeenCalled();
    // ...while event-driven lines — the point of the writer — still land.
    await tw.log("sync_disabled", { status: 503 });
    expect(parsed().map((l) => l.type)).toEqual(["sync_disabled"]);
    await tw.close();
    vi.useRealTimers();
  });
});
