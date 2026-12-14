// The order things happen in: what an earlier Arvid left in adding/ is gone before a save starts, saves go one after the
// other, and a file whose sound did not get through leaves its photos for the next event.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetVisionLatch } from "@/modules/capture/lib/visionApi";
import { EVENTS_DIR, CAPTURE_ROOT } from "@/modules/capture/storage";
import { FOLDER, World, input, photos, settled, until } from "../../../../helpers/addedWorld";

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn(async () => { throw new Error("the real http plugin was called"); }) }));

let w: World;
beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 7, 9, 0, 0) }); resetVisionLatch(); w = new World(); });
afterEach(() => { vi.useRealTimers(); expect(w.platform.refused).toEqual([]); });

describe("saving", () => {
  it("two files with the same name and time added together are both saved, one after the other", async () => {
    const both = await settled(Promise.all([w.files.add(input() as never), w.files.add(input() as never)]));
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    expect(new Set(both.map((r) => (r.ok ? r.folder : ""))).size).toBe(2);
  });

  it("what an earlier Arvid left in adding/ is removed before a save starts, and a save under way is not removed", async () => {
    const adding = `${CAPTURE_ROOT}/adding`;
    await w.docs.mkdir(`${adding}/old`);
    await w.docs.writeText(`${adding}/old/meeting.json`, "{}");
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const names = w.docs.names;
    w.docs.names = async (p: string) => { if (p === adding) await gate; return names(p); };
    let moveOn: () => void = () => {};
    const move = new Promise<void>((r) => { moveOn = r; });
    const rename = w.docs.rename;
    w.docs.rename = async (a: string, b: string) => { if (b.startsWith(`${EVENTS_DIR}/`)) await move; return rename(a, b); };
    w.files = w.open();
    const added = w.files.add(input() as never);
    await vi.advanceTimersByTimeAsync(1000);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    moveOn();
    const got = await settled(added);
    expect(got.ok).toBe(true);
    expect([...w.docs.dirs].filter((d) => d.startsWith(`${adding}/`))).toEqual([]);
    expect(w.docs.inMeeting("supplier-meeting_2026-11-12_130500")).toContain("audio_source.m4a");
    expect(EVENTS_DIR).toContain(CAPTURE_ROOT);
  });
});

describe("a sound that did not get through", () => {
  it("leaves the photos that were not described pending, for the next event", async () => {
    w.platform.faults.put = ["network"];
    w.platform.faults.describe = Array.from({ length: 5 }, () => "hang" as const);
    const folder = await w.add({ photos: photos(3) });
    await w.ended(folder);
    await until(() => false, "time passing", 0).catch(() => {});
    await vi.advanceTimersByTimeAsync(300_000);
    const visuals = w.docs.json(folder).visuals as Array<{ status: string }>;
    expect(visuals.map((v) => v.status)).toEqual(["pending", "pending", "pending"]);
  });
});

describe("a photo's count in the mark", () => {
  it("a photo is not sent when the mark can't say so first, and is written without a description", async () => {
    w.docs.refuse(/^text .*arvid-account\.json\.tmp/, 50, 1);   // the first mark is written; the later changes are not
    const folder = await w.add({ photos: photos(1) });
    expect(await w.ended(folder)).toMatchObject({ at: "stopped", why: "unsure" });
    expect(w.platform.count("describe")).toBe(0);
    expect((w.docs.json(folder).visuals as Array<{ status: string }>).map((v) => v.status)).toEqual(["failed"]);
  });
});

describe("more photos than the platform describes", () => {
  it("all are saved, at most 200 are counted in the create and sent, the rest are written without a description, and there is one create", async () => {
    const folder = await w.add({ photos: photos(201) });
    expect(await w.ended(folder)).toMatchObject({ at: "done" });
    const visuals = w.docs.json(folder).visuals as Array<{ status: string }>;
    expect(visuals).toHaveLength(201);
    expect((w.platform.creates[0].file as { photos: number }).photos).toBe(200);
    expect(w.platform.count("create")).toBe(1);
    expect(w.platform.count("describe")).toBe(200);
    expect(visuals.filter((v) => v.status === "described")).toHaveLength(200);
    expect(visuals.filter((v) => v.status === "failed")).toHaveLength(1);
  });
});

describe("what is never done", () => {
  it("nothing is written to the console, by a whole run or a refused one", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    await w.add({ photos: photos(1) });
    await w.ended();
    w = new World();
    w.platform.refuse = ["file_credits_payer"];
    await w.add();
    await w.ended();
    expect(spies.map((s) => s.mock.calls)).toEqual([[], [], [], [], []]);
    spies.forEach((s) => s.mockRestore());
  });

  it("the sound is never read to learn its size, in a first run or in Try again after a restart", async () => {
    let closed = false;
    w.platform.onStep = (step, when) => { if (!closed && step === "state" && when === "before") { closed = true; w.close(); } };
    await w.add();
    await until(() => closed, "the first question");
    w.files = w.open();
    w.platform.onStep = () => {};
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect(w.docs.ops.filter((o) => /^read .*audio_source\./.test(o))).toEqual([]);
  });

  it("a sound whose size can't be told stops the file before anything is created", async () => {
    for (const size of [async () => { throw "no_sound"; }, async () => 0]) {
      w = new World();
      w.size = size;
      await w.add();
      expect(await w.ended()).toEqual({ at: "stopped", why: "unsure", again: true });
      expect(w.platform.log).toEqual([]);
    }
  });

  it("an account answer that is not a server and a key ends as not connected, with nothing created", async () => {
    for (const answer of [null, "refused", {}, { server: "https://x.example" }, { server: "", key: "k" }, { server: 4, key: "k" }]) {
      w = new World();
      w.account = (async () => answer) as never;
      await w.add();
      expect(await w.ended(), JSON.stringify(answer)).toEqual({ at: "stopped", why: "not_connected", again: true });
      expect(w.platform.log).toEqual([]);
    }
  });

  it("a trouble in telling the folder is changed does not turn a saved file into a failed add", async () => {
    w.files = (await import("@/modules/capture/activity/direct/addFile/addedFiles")).createAddedFiles({
      docs: w.docs, stamp: async () => ({}), appVersion: () => "0.2.0", account: async () => { throw "x"; }, fetch: w.platform.fetch,
      soundSize: w.docs.soundSize, putSound: w.platform.put, encode: async (bytes: Uint8Array, mime: string) => ({ bytes, mime, reencoded: false }),
      store: { get: () => null, set: () => {} }, online: () => true, recording: () => false,
      changed: () => { throw new Error("the index is down"); }, onTrace: () => {},
    } as never);
    expect(await settled(w.files.add(input() as never))).toEqual({ ok: true, folder: FOLDER });
  });
});
