// Arvid's own copy of an added sound file goes once the transcript is written, and not before: after a finished file, at
// every write of the end with Arvid closed there, with a clearing that fails or never answers, and for every way a file
// stops. A live meeting's own sound is never reached. Rust's rules are tested in added_sound_clear_tests.rs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetVisionLatch } from "@/modules/capture/lib/visionApi";
import { EVENTS_DIR } from "@/modules/capture/storage";
import { FOLDER, World, input, until } from "../../../../helpers/addedWorld";
import { CALLS } from "../../../../helpers/fileWire";

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn(async () => { throw new Error("the real http plugin was called"); }) }));

let w: World;
beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 7, 9, 0, 0) }); resetVisionLatch(); w = new World(); });
afterEach(() => { vi.useRealTimers(); expect(w.platform.refused).toEqual([]); });
const SOUND = "audio_source.m4a";
const hasSound = (folder = FOLDER) => w.docs.inMeeting(folder).includes(SOUND);
const restart = async () => { w.close(); w.files = w.open(); await vi.advanceTimersByTimeAsync(1000); };
const isWrite = (op: string) => /^(text|part|rename|remove|clear) /.test(op);

describe("a finished file", () => {
  it("loses its copy before the index and the sync are told, with a summary and without one", async () => {
    for (const summary of [true, false]) {
      w = new World();
      if (!summary) w.platform.summary = null;
      await w.add();
      expect(await w.ended()).toEqual({ at: "done", summary });
      expect(w.atChanged).toEqual([expect.arrayContaining([SOUND]), expect.not.arrayContaining([SOUND])]);
      expect(w.changed).toEqual([[FOLDER, false], [FOLDER, true]]);
      expect(w.docs.inMeeting(FOLDER)).toContain("meeting.json");
      expect(w.docs.json(FOLDER).soundFile).toBe("Memo 12.m4a");
      expect(w.mark()).toMatchObject({ goAt: expect.any(Number), soundGone: true, eventId: w.platform.events[0].id });
      expect(await w.files.sound(FOLDER)).toBe("Memo 12.m4a");
      await restart();
      expect(await w.files.look(FOLDER)).toBeNull();
      expect(await w.files.sound(FOLDER)).toBe("Memo 12.m4a");
    }
  });

  it("a clearing that fails or is refused changes nothing about done, sends nothing, and the next start clears", async () => {
    for (const fail of ["throws", "refused by the disk"]) {
      w = new World();
      w.clearing = async (alive) => {
        if (fail === "throws") throw new Error("refused");
        if (w.docs.ops.some((o) => o.startsWith("text ") && o.endsWith("transcript.txt.tmp")) && w.docs.ops.every((o) => !o.startsWith("clear "))) w.docs.refuse(/^clear /, 1);
        await w.docs.clearSounds(alive);
      };
      await w.add();
      expect(await w.ended()).toEqual({ at: "done", summary: true });
      const sent = w.platform.log.length;
      expect(hasSound()).toBe(true);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(w.platform.log.length).toBe(sent);
      w.clearing = (alive) => w.docs.clearSounds(alive);
      await restart();
      expect([hasSound(), w.mark().soundGone, w.platform.log.length]).toEqual([false, true, sent]);
    }
  });
});

describe("Arvid closed at every write from the text to the end", () => {
  async function closedAfter(n: number) {
    const x = new World();
    let armed = false, count = 0, closed = false;
    x.platform.onStep = (step, when) => { if (step === "text" && when === "after") armed = true; };
    x.docs.before = (op) => { if (armed && isWrite(op) && ++count === n) { closed = true; x.close(); } };
    await x.add();
    await until(() => closed || ["done", "stopped"].includes(x.files.state(FOLDER)?.at ?? ""), `write ${n}`);
    await vi.advanceTimersByTimeAsync(1000);
    return { x, writes: count };
  }

  it("has the copy or has not, by whether the transcript is there; the start clears it; nothing is sent by itself and nothing is made twice", async () => {
    const { writes } = await closedAfter(Infinity);
    expect(writes).toBeGreaterThan(5);
    for (let n = 1; n <= writes; n += 1) {
      const { x } = await closedAfter(n);
      w = x;
      x.docs.before = () => {};
      x.platform.onStep = () => {};
      const sent = x.platform.log.length;
      x.files = x.open();
      await vi.advanceTimersByTimeAsync(1000);
      expect(x.platform.log.length, `write ${n}`).toBe(sent);
      const finished = x.docs.text(FOLDER, "transcript.txt") !== undefined;
      expect(hasSound(), `write ${n}`).toBe(!finished);
      if (finished) expect(x.mark().soundGone, `write ${n}`).toBe(true);
      else expect(await x.again(), `write ${n}`).toEqual({ at: "done", summary: true });
      expect([hasSound(), x.platform.count("create"), x.platform.paidFor("file").length], `write ${n}`).toEqual([false, 1, 1]);
    }
  });
});

describe("a file that stopped keeps its copy", () => {
  const refusals = Object.keys({ ...CALLS.create.answers }).filter((n) => CALLS.create.answers[n].status !== 200 && CALLS.create.answers[n].status < 500);
  const endings = ["unreadable", "no_speech", "too_long", "credits", "failed"];
  const ways: Array<[string, () => void]> = [
    ...refusals.map((n): [string, () => void] => [`refused ${n}`, () => { w.platform.refuse = [n]; }]),
    ...["customer_suspended", "token_unknown", "language_not_offered", "payment_due"].map((n): [string, () => void] => [`refused ${n}`, () => { w.platform.refuse = [n]; }]),
    ...endings.map((n): [string, () => void] => [`ended ${n}`, () => { w.platform.outcome = n; }]),
    ["not connected", () => { w.account = async () => { throw "not connected"; }; }],
  ];

  it("also after a restart, and Try again then finishes it and the copy goes", async () => {
    expect(ways.length).toBeGreaterThan(14);
    for (const [name, make] of ways) {
      w = new World();
      make();
      await w.add();
      expect((await w.ended()).at, name).toBe("stopped");
      expect(hasSound(), name).toBe(true);
      await restart();
      expect(hasSound(), name).toBe(true);
      w.platform.refuse = [];
      w.platform.outcome = "done";
      w.account = async () => ({ server: "https://gw.example.test", key: "arvid_ck_key-marker" });
      expect(await w.again(), name).toEqual({ at: "done", summary: true });
      expect([hasSound(), w.mark().soundGone], name).toEqual([false, true]);
    }
  });
});

it("Try again on a file that is done does nothing", async () => {
  await w.add();
  await w.ended();
  const sent = w.platform.log.length;
  w.files.tryAgain(FOLDER);
  await vi.advanceTimersByTimeAsync(120_000);
  expect([w.files.state(FOLDER), w.platform.log.length]).toEqual([{ at: "done", summary: true }, sent]);
});

describe("the waits", () => {
  it("Add is not held up by a clearing that never answers, and the run waits 60 s for it and goes on", async () => {
    w.clearing = () => new Promise<void>(() => {});
    w.files = w.open();
    let added = false;
    void w.files.add(input() as never).then(() => { added = true; });
    await vi.advanceTimersByTimeAsync(5000);
    expect([added, w.platform.log]).toEqual([true, []]);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(w.platform.log).toEqual([]);
    await vi.advanceTimersByTimeAsync(6000);
    expect(w.platform.log.length).toBeGreaterThan(0);
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(hasSound()).toBe(true);
  });

  it("two files added while the start's clearing waits run one after the other, never both at once", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    w.clearing = async (alive) => { await gate; await w.docs.clearSounds(alive); };
    w.files = w.open();
    const a = await w.add();
    const b = await w.add({ name: "Second" });
    const seen: string[] = [];
    w.platform.onStep = (step, when) => { if (step === "create" && when === "before") seen.push(`${w.files.state(a)?.at}`); };
    await vi.advanceTimersByTimeAsync(30_000);
    expect([w.platform.log, w.files.state(a), w.files.state(b)]).toEqual([[], { at: "waiting" }, { at: "waiting" }]);
    release();
    await w.ended(b);
    expect(seen).toEqual(["working", "done"]);
    expect([hasSound(a), hasSound(b)]).toEqual([false, false]);
  });
});

describe("a live meeting's own sound is never reached", () => {
  const live = { schemaVersion: 2, name: "Call", startedAt: "2026-12-07T08:00:00Z", endedAt: "2026-12-07T08:30:00Z", durationSeconds: 1800, owner: { kind: "arvid-account", account: "t" }, madeWith: { transcript: { service: "arvid-platform" } } };
  const addedKeys = { source: "file-upload", addedAt: "2026-12-07T08:00:00Z", soundFile: "Call.mp3" };
  const folders: Record<string, [object, object | null]> = {
    "live-mark": [live, { arvidAccount: true, eventId: "m-1", savedAt: "x" }],
    "live-no-mark": [live, null],
    "live-with-goat": [live, { arvidAccount: true, eventId: "m-2", goAt: 5 }],
    "live-with-added-keys": [{ ...live, ...addedKeys }, { arvidAccount: true, eventId: "m-3", savedAt: "x" }],
  };
  const snapshot = (name: string) => Object.fromEntries(w.docs.inMeeting(name).map((f) => [f, w.docs.text(name, f)]));

  it("keeps every byte after a file is done and after a restart", async () => {
    for (const [name, [meeting, mark]] of Object.entries(folders)) {
      await w.docs.mkdir(`${EVENTS_DIR}/${name}`);
      const put = (file: string, text: string) => w.docs.writeText(`${EVENTS_DIR}/${name}/${file}`, text);
      await put("meeting.json", JSON.stringify(meeting));
      await put("transcript.txt", "[08:00:00] Hi.\n");
      await put("audio_source.mp3", "the live recording");
      if (mark) await put("arvid-account.json", JSON.stringify(mark));
    }
    const before = Object.fromEntries(Object.keys(folders).map((n) => [n, snapshot(n)]));
    await w.add();
    expect((await w.ended()).at).toBe("done");
    expect(Object.fromEntries(Object.keys(folders).map((n) => [n, snapshot(n)]))).toEqual(before);
    await restart();
    expect(Object.fromEntries(Object.keys(folders).map((n) => [n, snapshot(n)]))).toEqual(before);
    expect(hasSound()).toBe(false);
  });
});
