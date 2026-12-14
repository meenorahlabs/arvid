// Try again, and never paying twice. Arvid is closed at every step and opened again on the same disk and the same
// platform; the file is paid once and no photo twice. A new event is made only after the platform said that the old
// one failed or is not there.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetVisionLatch } from "@/modules/capture/lib/visionApi";
import { EVENTS_DIR } from "@/modules/capture/storage";
import { FOLDER, IMAGE, World, photos, settled, until } from "../../../../helpers/addedWorld";
import { SUMMARY, type Fault, type Step } from "../../../../helpers/fileWire";

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn(async () => { throw new Error("the real http plugin was called"); }) }));

let w: World;
beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 7, 9, 0, 0) }); resetVisionLatch(); w = new World(); });
afterEach(() => { vi.useRealTimers(); expect(w.platform.refused).toEqual([]); });
const NONE_YET = { at: "stopped", why: "none_yet", again: true };

/** Adds a file with two photos and closes Arvid the first time `step` comes to `when`; then opens it again. */
async function closedAt(step: Step, when: "before" | "after"): Promise<void> {
  let hit = false;
  w.platform.onStep = (s, at) => { if (!hit && s === step && at === when) { hit = true; w.close(); } };
  await w.add({ photos: photos(2) });
  await until(() => hit, `${step} ${when}`);
  await vi.advanceTimersByTimeAsync(1000);
  w.platform.onStep = () => {};
  w.files = w.open();
}

describe("Arvid closed while a file works", () => {
  const rows: Array<[Step, "before" | "after", number]> = [
    // While the sound was on its way: that event is ended, and one more is made. After that: the same event.
    ["put", "before", 2], ["put", "after", 2], ["go", "before", 1], ["go", "after", 1], ["state", "before", 1], ["state", "after", 1],
    ["text", "before", 1], ["text", "after", 1], ["summary", "after", 1],
  ];
  for (const [step, when, events] of rows) {
    it(`closed at "${step}" (${when}): the meeting is there, Try again finishes it, and it is paid once`, async () => {
      await closedAt(step, when);
      expect(w.docs.inMeeting(FOLDER)).toContain("audio_source.m4a");
      expect(w.files.list()).toEqual([]);
      expect(await settled(w.files.look(FOLDER))).toEqual(NONE_YET);
      expect(await w.again()).toEqual({ at: "done", summary: true });
      expect(w.docs.text(FOLDER, "transcript.txt")).toContain("[13:05:04] Kari sender avtalen i morgen.\n");
      expect(w.platform.events).toHaveLength(events);
      expect(w.platform.paidFor("file")).toHaveLength(1);
      const images = w.platform.described.map((d) => d.image);
      expect(new Set(images).size).toBe(images.length);
    });
  }

  it("closed while a photo was being described: it is not sent again, and the others are", async () => {
    await closedAt("describe", "after");
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect(w.platform.described.map((d) => d.image)).toEqual([IMAGE(1), IMAGE(2)]);
    expect(w.platform.paidFor("photo")).toHaveLength(2);
    expect(w.docs.text(FOLDER, "visual.txt")).toBe(`[13:05:00] photo_01.jpg: (no description — failed)\n[13:05:00] photo_02.jpg: Text of ${IMAGE(2)}\n`);
  });

  it("closed before the create's answer: the same create gives the same event", async () => {
    await closedAt("create", "after");
    expect(w.docs.inMeeting(FOLDER)).not.toContain("arvid-account.json");
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect([w.platform.creates.length, w.platform.events.length, w.platform.paidFor("file").length]).toEqual([2, 1, 1]);
    expect(w.platform.creates[1]).toEqual(w.platform.creates[0]);
  });

  it("opened again late without the event's id: what is left of its time counts, and with too little a new event is made", async () => {
    for (const [minutes, events, most] of [[20, 1, 1800], [55, 2, 3000]]) {
      w = new World();
      await closedAt("create", "after");
      await vi.advanceTimersByTimeAsync(minutes * 60_000);
      expect(await w.again(), String(minutes)).toEqual({ at: "done", summary: true });
      expect([w.platform.events.length, w.platform.paidFor("file").length, w.platform.limits.length], String(minutes)).toEqual([events, 1, 1]);
      expect(w.platform.limits[0]).toBeGreaterThan(most - 60);
      expect(w.platform.limits[0]).toBeLessThanOrEqual(most);
    }
  });

  it("opened again late with the sound up: the photos that are left end in time for go", async () => {
    w.platform.faults.describe = Array.from({ length: 50 }, () => "hang" as const);
    await w.add({ photos: photos(50) });
    await until(() => Boolean(w.mark()?.soundAt), "that the sound is up");
    w.close();
    await vi.advanceTimersByTimeAsync(45 * 60_000);
    w.files = w.open();
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect([w.platform.events.length, w.platform.paidFor("file").length]).toEqual([1, 1]);
  });

  it("closed after the transcript was written: the meeting is finished, and nothing is asked", async () => {
    await closedAt("saved", "before");
    expect(await settled(w.files.look(FOLDER))).toBeNull();
    expect(w.docs.text(FOLDER, "summary_no.txt")).toBe(SUMMARY);
  });
});

describe("a new event is made only after the platform's own word", () => {
  it("no answer, no new create", async () => {
    await closedAt("go", "after");
    for (const fault of ["network", 500, 503, 429, 401, "hang"] as Fault[]) {
      w.platform.faults.state = [fault];
      const end = await w.again();
      expect(end, String(fault)).toMatchObject({ at: "stopped", again: true });
      expect(w.platform.count("create"), String(fault)).toBe(1);
    }
    w.platform.faults = {};
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect(w.platform.paidFor("file")).toHaveLength(1);
  });

  it("an event that would not end is followed, not replaced", async () => {
    await closedAt("put", "after");
    w.platform.faults.end = ["network", "network", "network", "network", "network", "network"];
    w.files.tryAgain(FOLDER);
    await until(() => w.platform.count("state") >= 4, "that it is followed");
    expect(w.platform.count("create")).toBe(1);
    w.platform.expire();
    expect(await w.ended()).toMatchObject({ at: "stopped", again: true });
    expect(w.platform.count("create")).toBe(1);
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect([w.platform.count("create"), w.platform.paidFor("file").length]).toEqual([2, 1]);
  });

  it("after a failure, and for an event the platform does not know, a new create sends only the photos that have no answer", async () => {
    w.platform.outcome = "failed";
    await w.add({ photos: photos(2) });
    await w.ended();
    w.platform.outcome = "done";
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect(w.platform.creates.map((c) => (c.file as { photos: number }).photos)).toEqual([2, 0]);
    expect(w.platform.paidFor("photo")).toHaveLength(2);
    expect(w.docs.text(FOLDER, "visual.txt")).toContain(`photo_02.jpg: Text of ${IMAGE(2)}`);
    expect(w.mark()).toMatchObject({ eventId: w.platform.events[1].id });
    expect(w.platform.events[0].saved, "the failed file's copy is let go").toBe(true);

    w = new World();
    await closedAt("state", "before");
    w.platform.events = [];
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect(w.platform.count("create")).toBe(2);
  });

  it("a computer the account no longer knows pays nothing and keeps the mark of the old event", async () => {
    await closedAt("state", "after");
    const { eventId } = w.mark();
    w.platform.faults = { state: [404], create: [401] };   // the platform's answers to a key nobody knows
    expect(await w.again()).toEqual({ at: "stopped", why: "not_connected", again: true });
    expect(w.mark().eventId).toBe(eventId);
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect([w.platform.events.length, w.platform.paidFor("file").length]).toEqual([1, 1]);
  });

  it("a finished file whose text is gone is not made again", async () => {
    await closedAt("text", "before");
    w.platform.faults.text = Array.from({ length: 10 }, () => 404);
    expect(await w.again()).toEqual({ at: "stopped", why: "unsure", again: true });   // it was paid: never "you have not paid"
    expect([w.platform.count("create"), w.platform.paidFor("file").length]).toEqual([1, 1]);
  });

  it("a mark that can't be written stops the file before anything is sent, and the event is ended", async () => {
    w.docs.refuse(/arvid-account\.json/, 50);
    await w.add({ photos: photos(1) });
    expect(await w.ended()).toEqual({ at: "stopped", why: "failed", again: true });
    expect([w.platform.log, w.platform.holding()]).toEqual([["create", "end"], 0]);
  });

  it("a mark that can't be read is not taken for no mark", async () => {
    await closedAt("go", "after");
    const path = `${EVENTS_DIR}/${FOLDER}/arvid-account.json`;
    const good = w.docs.files.get(path)!;
    w.docs.files.set(path, new TextEncoder().encode("{\"arvidAcc"));
    expect(await w.again()).toEqual({ at: "stopped", why: "unsure", again: true });
    w.docs.files.set(path, good);
    w.docs.refuse(/^read .*arvid-account\.json/, 1);
    expect(await w.again()).toEqual({ at: "stopped", why: "unsure", again: true });
    expect(w.platform.count("create")).toBe(1);
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect(w.docs.ops.some((o) => /^text \S+\/arvid-account\.json$/.test(o)), "never written in place").toBe(false);
  });
});

describe("the button", () => {
  it("pressed twice is one run, and it waits for the one that works", async () => {
    w.platform.refuse = ["file_credits"];
    await w.add();
    await w.ended();
    await w.add({ name: "B" });
    w.files.tryAgain(FOLDER);
    w.files.tryAgain(FOLDER);
    expect(w.files.state(FOLDER)).toEqual({ at: "waiting" });
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(w.platform.events.map((e) => e.body.name)).toEqual(["B", "Supplier meeting"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.platform.count("create")).toBe(3);
  });

  it("can use the person's own credits, for that press only", async () => {
    w.platform.refuse = ["payer_unavailable"];
    await w.add();
    expect(await w.ended()).toEqual({ at: "stopped", why: "payer", payer: "Kari Nordmann", again: true });
    w.platform.outcome = "failed";
    await w.again(FOLDER, { ownCredits: true });
    await w.again();
    expect(w.platform.creates.map((c) => c.credits)).toEqual([undefined, "own", undefined]);
  });

  it("is offered only for an added recording without its transcript", async () => {
    const put = async (folder: string, files: Record<string, string>) => {
      await w.docs.mkdir(`${EVENTS_DIR}/${folder}`);
      for (const [n, t] of Object.entries(files)) await w.docs.writeText(`${EVENTS_DIR}/${folder}/${n}`, t);
    };
    const upload = JSON.stringify({ schemaVersion: 2, source: "file-upload" });
    await put("yes", { "meeting.json": upload, "audio_source.mp3": "x" });
    await put("finished", { "meeting.json": upload, "audio_source.mp3": "x", "transcript.txt": "x" });
    await put("live", { "meeting.json": "{\"schemaVersion\":2}", "audio_source.mp3": "x" });
    await put("no-sound", { "meeting.json": upload });
    await put("damaged", { "meeting.json": "{", "audio_source.mp3": "x" });
    expect(await settled(w.files.look("yes"))).toEqual(NONE_YET);
    for (const folder of ["finished", "live", "no-sound", "damaged", "not-there"]) expect(await settled(w.files.look(folder)), folder).toBeNull();
  });
});

describe("what Try again says when the platform or the disk answers oddly", () => {
  it("an event this account does not know, then a file it refuses: unsure, never \"not paid\"", async () => {
    for (const refuse of ["file_kind", "file_too_long", "file_too_large"]) {
      w = new World();
      await closedAt("state", "after");
      w.platform.faults.state = [404];
      w.platform.refuse = [refuse];
      expect(await w.again(), refuse).toEqual({ at: "stopped", why: "unsure", again: true });
    }
  });

  it("an event the platform says failed, then a refusal: told as it is, for nothing was paid", async () => {
    w.platform.outcome = "failed";
    await w.add();
    await w.ended();
    w.platform.refuse = ["language_not_offered"];
    expect(await w.again()).toEqual({ at: "stopped", why: "language", again: false });
  });

  it("a transcript that stays unreadable is still no reason for Try again", async () => {
    await w.add();
    await w.ended();
    w.files = w.open();
    w.docs.refuse(/^read \S+\/transcript\.txt$/, 100);
    let seen: unknown = "no answer";
    void w.files.look(FOLDER).then((s) => { seen = s; });
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).toBeNull();
  });
});
