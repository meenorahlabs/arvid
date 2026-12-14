// An added sound file on an Arvid account, from Add to the finished meeting, against the one fake of the wire. Photos,
// refusals, limits, the line of waiting files, and that a live meeting's own state is never touched.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inTurn } from "@/lib/meetingFile";
import * as balance from "@/modules/capture/activity/direct/accountBalance";
import * as live from "@/modules/capture/activity/direct/accountMeeting";
import * as tap from "@/modules/capture/activity/direct/createTap";
import { makeDescribeImage, resetVisionLatch, visionDisabled } from "@/modules/capture/lib/visionApi";
import { EVENTS_DIR } from "@/modules/capture/storage";
import { FOLDER, IMAGE, START, World, input, photos, settled, until } from "../../../../helpers/addedWorld";
import { ADDRESS_MARKER, CALLS, KEY, MODEL_MARKER, ROUTER, SERVER, SUMMARY, type Step } from "../../../../helpers/fileWire";

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn(async () => { throw new Error("the real http plugin was called"); }) }));

let w: World;
beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 7, 9, 0, 0) }); resetVisionLatch(); w = new World(); });
afterEach(() => { vi.useRealTimers(); expect(w.platform.refused).toEqual([]); });
const statuses = () => (w.docs.json(FOLDER).visuals as Array<{ status: string }>).map((v) => v.status);

describe("the whole way", () => {
  it("gives the meeting what a live meeting has, and says saved last", async () => {
    expect(await w.add({ photos: photos(2) })).toBe(FOLDER);
    expect(w.changed).toEqual([[FOLDER, false]]);
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(w.docs.text(FOLDER, "transcript.txt")).toBe(
      `# Meeting: Supplier meeting\n# Participants: Kari Nordmann, Ola; Kari Nordmann\nPer\n# Topic: Prices\n${"-".repeat(40)}\n[13:05:00] Vi begynner med budsjettet.\n[13:05:04] Kari sender avtalen i morgen.\n`);
    expect(w.docs.text(FOLDER, "summary_no.txt")).toBe(SUMMARY);
    expect(w.docs.text(FOLDER, "visual.txt")).toBe(`[13:05:00] photo_01.jpg: Text of ${IMAGE(1)}\n[13:05:00] photo_02.jpg: Text of ${IMAGE(2)}\n`);
    const platform = { service: "arvid-platform", profile: 4 };
    expect(w.docs.json(FOLDER)).toMatchObject({
      owner: { kind: "arvid-account", account: "t_fjordlys", person: "17" }, madeWith: { transcript: platform, summary: platform, pictures: platform },
      durationSeconds: 2880, source: "file-upload", languages: ["no"],
    });
    expect(statuses()).toEqual(["described", "described"]);
    expect(w.mark()).toMatchObject({ arvidAccount: true, eventId: w.platform.events[0].id, savedAt: expect.any(String) });
    expect(w.platform.log.slice(-3)).toEqual(["text", "summary", "saved"]);
    expect(w.changed).toEqual([[FOLDER, false], [FOLDER, true]]);
    expect(w.docs.inMeeting(FOLDER).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(w.platform.paidFor("file")).toHaveLength(1);
  });

  it("sends the create and go in the wire's form: no people and no topic in the create", async () => {
    await w.add({ photos: photos(1) });
    await w.ended();
    expect(w.platform.creates).toEqual([{
      name: "Supplier meeting", mode: "relay", source_lang: "no", target_languages: [], pipeline: "meeting",
      file: { kind: "m4a", bytes: 4, seconds: 2880, photos: 1 },
    }]);
    expect(w.platform.gos).toEqual([{ names: ["Kari Nordmann", "Ola", "Per"], topic: "Prices" }]);
    expect(w.platform.described[0].context).toEqual({ transcriptTail: [], name: "Supplier meeting", topic: "Prices" });
  });

  it("the transcript is there before saved is sent, and it is the last file to appear", async () => {
    const seen: boolean[] = [];
    w.platform.onStep = (step, when) => { if (step === "saved" && when === "before") seen.push(w.docs.text(FOLDER, "transcript.txt") !== undefined); };
    await w.add();
    await w.ended();
    expect(seen).toEqual([true]);
    const at = (part: string) => w.docs.ops.findLastIndex((o) => o.startsWith("rename") && o.endsWith(part));
    expect(w.docs.ops.findLastIndex((o) => o.includes("summary_no.txt"))).toBeLessThan(at("/transcript.txt"));
    expect(w.docs.ops.findLastIndex((o) => o.startsWith("rename") && o.endsWith("/meeting.json"))).toBeLessThan(at("/transcript.txt"));
  });

  it("a length nobody could read is the last line's end, and is left out when there is none", async () => {
    await w.add({ seconds: null });
    await w.ended();
    expect(w.platform.events[0].body.file.seconds).toBeNull();
    expect(w.docs.json(FOLDER)).toMatchObject({ durationSeconds: 2880, endedAt: new Date(START.getTime() + 2_880_000).toISOString() });
    w = new World();
    w.platform.rows = [{ text: "Hei.", start_ms: 0 }];
    await w.add({ seconds: null });
    await w.ended();
    expect(w.docs.json(FOLDER)).not.toHaveProperty("durationSeconds");
  });

  it("the summary is fetched and saved under the code the create's answer gave, also after a restart", async () => {
    let closed = false;
    w.platform.onStep = (step) => { if (step === "state" && !closed) { closed = true; w.close(); } };
    await w.add({ language: "nb" });
    await until(() => closed, "the first question");
    w.files = w.open();
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect(w.docs.text(FOLDER, "summary_no.txt")).toBe(SUMMARY);
    expect(w.docs.json(FOLDER)).toMatchObject({ languages: ["nb"], madeWith: { summary: { profile: 4 } } });
  });

  it("keys the platform may leave out of an answer are not needed", async () => {
    w.platform.bare = true;
    await w.add({ photos: photos(1) });
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(w.docs.json(FOLDER).owner).toEqual({ kind: "arvid-account", account: "t_fjordlys" });
    expect(statuses()).toEqual(["described"]);
  });

  it("a meeting without a summary is done without one; odd lines are left out and a line stays one line", async () => {
    w.platform.summary = null;
    w.platform.rows = ["not json", { text: "no time" }, { text: " ", start_ms: 5 }, { text: "minus", start_ms: -1 }, { text: "One\n line ", start_ms: 1999 }];
    await w.add({ name: "A", participants: "", topic: "" });
    expect(await w.ended("a_2026-11-12_130500")).toEqual({ at: "done", summary: false });
    expect(w.docs.text("a_2026-11-12_130500", "transcript.txt")).toBe(`# Meeting: A\n${"-".repeat(40)}\n[13:05:01] One line\n`);
    expect((w.docs.json("a_2026-11-12_130500").madeWith as object)).toEqual({ transcript: { service: "arvid-platform", profile: 4 } });
    expect(w.platform.gos).toEqual([{}]);
  });

  it("a text without one usable line is a failure, and saved is not sent", async () => {
    w.platform.rows = [{ text: "no time" }];
    await w.add();
    expect(await w.ended()).toEqual({ at: "stopped", why: "unsure", again: true });
    expect(w.docs.text(FOLDER, "transcript.txt")).toBeUndefined();
    expect(w.platform.count("saved")).toBe(0);
  });

  it("a summary that can't be read yet is not lost: nothing is written, and Try again gets both", async () => {
    w.platform.faults.summary = [503, "network", 500, 503, "hang"];
    await w.add();
    expect(await w.ended()).toEqual({ at: "stopped", why: "unreachable", again: true });
    expect([w.docs.text(FOLDER, "transcript.txt"), w.platform.count("saved")]).toEqual([undefined, 0]);
    expect(await w.again()).toEqual({ at: "done", summary: true });
    expect([w.platform.count("create"), w.platform.paidFor("file").length]).toEqual([1, 1]);
  });

  it("a name changed while it works stays, and so does a key Arvid does not know", async () => {
    let changed = false;
    w.platform.onStep = async (step) => {
      if (step !== "state" || changed) return;
      changed = true;
      await inTurn(FOLDER, async () => {
        const path = `${EVENTS_DIR}/${FOLDER}/meeting.json`;
        await w.docs.writeText(path, JSON.stringify({ ...w.docs.json(FOLDER), name: "New name", later: { a: 1 } }));
      });
    };
    await w.add();
    await w.ended();
    expect(w.docs.json(FOLDER)).toMatchObject({ name: "New name", later: { a: 1 }, madeWith: { transcript: { profile: 4 } } });
  });
});

describe("the question before the page", () => {
  it("is the whole answer, or not offered", async () => {
    expect(await settled(w.files.offer())).toEqual({ offered: true, minute: 7, photo: 10, maxMinutes: 120, kinds: ["m4a", "mp3", "wav", "flac", "ogg", "opus", "3gp"], maxBytes: 1_500_000_000 });
    const good = w.platform.offer as object;
    const { photo: _free, ...noPhotoPrice } = good as { photo: number };
    w.platform.offer = noPhotoPrice;
    expect(await settled(w.files.offer())).toMatchObject({ offered: true, minute: 7, photo: 0 });
    for (const odd of [{ offered: false }, { offered: true }, { ...good, minute: 0 }, { ...good, minute: "7" }, { ...good, kinds: [] }, { ...good, offered: "true" }, null, []]) {
      w.platform.offer = odd;
      expect(await settled(w.files.offer()), JSON.stringify(odd)).toEqual({ offered: false });
    }
  });

  it("once known it stays without internet, also after a restart, until the platform says otherwise", async () => {
    expect(w.files.known()).toEqual({ offered: false });
    for (const fault of [500, "network", "hang"] as const) {
      w.platform.faults.offer = [fault];
      expect(await settled(w.files.offer()), String(fault)).toEqual({ offered: false });
    }
    await settled(w.files.offer());
    w.files = w.open();
    expect(w.files.known()).toMatchObject({ offered: true, minute: 7 });
    for (const fault of [500, "network", "hang"] as const) {
      w.platform.faults.offer = [fault];
      expect(await settled(w.files.offer()), String(fault)).toMatchObject({ offered: true, minute: 7 });
    }
    w.platform.faults.offer = [404];
    expect(await settled(w.files.offer())).toEqual({ offered: false });
    expect(w.open().known()).toEqual({ offered: false });
    await settled(w.files.offer());
    w.account = async () => { throw "This computer is not connected to the Arvid account. Press Connect in Settings"; };
    expect(await settled(w.files.offer())).toEqual({ offered: false });
    w.kept = "{damaged";
    expect(w.open().known()).toEqual({ offered: false });
  });
});

describe("what stops a file", () => {
  it("a refused create leaves the saved meeting, sends nothing and leaves no mark", async () => {
    const refusals = { ...ROUTER, ...CALLS.create.answers };
    const want: Record<string, object> = {
      file_credits: { why: "credits", needs: 396, has: 120, again: true }, file_credits_payer: { why: "credits", needs: 396, payer: "Kari Nordmann", again: true },
      payment_due: { why: "payment_due", again: true }, payer_unavailable: { why: "payer", payer: "Kari Nordmann", again: true }, file_busy: { why: "busy", again: true },
      file_kind: { why: "kind", again: false }, file_too_long: { why: "too_long", again: false }, file_too_large: { why: "too_large", again: false },
      files_not_offered: { why: "not_offered", again: true }, customer_suspended: { why: "paused", again: true }, language_not_offered: { why: "language", again: false },
      token_unknown: { why: "not_connected", again: true }, no_server_yet: { why: "unreachable", again: true }, not_ready: { why: "unreachable", again: true },
      unavailable: { why: "unreachable", again: true }, bad_file: { why: "failed", again: true }, bad_request: { why: "failed", again: true },
    };
    expect(Object.keys(want).sort(), "every refusal of the wire").toEqual(Object.keys(refusals).filter((n) => refusals[n].status !== 200).sort());
    for (const [name, state] of Object.entries(want)) {
      w = new World();
      const times = refusals[name].status >= 500 ? 3 : 1;
      w.platform.refuse = Array.from({ length: times }, () => name);
      await w.add({ photos: photos(1) });
      expect(await w.ended(), name).toEqual({ at: "stopped", ...state });
      expect(w.platform.log, name).toEqual(Array.from({ length: times }, () => "create"));
      expect(w.docs.inMeeting(FOLDER), name).toEqual(["audio_source.m4a", "meeting.json", "photo_01.jpg", "visual.txt"]);
    }
  });

  it("the platform's own endings are told apart", async () => {
    const want: Record<string, object> = {
      unreadable: { why: "unreadable", again: false }, no_speech: { why: "no_speech", again: false }, too_long: { why: "too_long", again: false },
      credits: { why: "credits", needs: 336, has: 120, again: true }, credits_payer: { why: "credits", needs: 336, payer: "Kari Nordmann", again: true },
      failed: { why: "failed", again: true }, "a new word": { why: "failed", again: true },
    };
    const endings = Object.entries(CALLS.state.answers).filter(([, a]) => (a.body as { state?: string }).state === "failed").map(([name]) => name);
    expect(Object.keys(want).sort(), "every ending of the wire").toEqual([...endings, "a new word"].sort());
    for (const [name, state] of Object.entries(want)) {
      w = new World();
      w.platform.outcome = endings.includes(name) ? name : { state: "failed", reason: name };
      await w.add();
      expect(await w.ended(), name).toEqual({ at: "stopped", ...state });
      expect(w.docs.text(FOLDER, "transcript.txt"), name).toBeUndefined();
    }
  });

  it("a computer that is not connected says so, and the meeting is saved", async () => {
    w.account = async () => { throw "This computer is not connected to the Arvid account. Press Connect in Settings"; };
    await w.add();
    expect(await w.ended()).toEqual({ at: "stopped", why: "not_connected", again: true });
    expect([w.platform.log, w.docs.inMeeting(FOLDER)]).toEqual([[], ["audio_source.m4a", "meeting.json"]]);
  });

  it("a step that never answers ends, and no second event is made", async () => {
    for (const step of ["create", "put", "go", "state", "text", "saved"] as Step[]) {
      w = new World();
      w.platform.faults[step] = Array.from({ length: 2000 }, () => "hang" as const);
      await w.add();
      const end = await w.ended(FOLDER, 3 * 3_600_000);
      expect(end, step).toEqual(step === "saved" ? { at: "done", summary: true } : { at: "stopped", why: "unreachable", again: true });
      expect(w.platform.events.length, step).toBe(step === "create" ? 0 : 1);
    }
  });

  it("without internet it says so, and Try again finishes it when there is internet", async () => {
    w.online = false;
    w.platform.faults.create = ["network", "network", "network"];
    await w.add();
    expect(await w.ended()).toEqual({ at: "stopped", why: "offline", again: true });
    w.online = true;
    expect(await w.again()).toEqual({ at: "done", summary: true });
  });

  it("says how much of the sound is sent, and that it is being written as soon as the sound is up", async () => {
    const seen: string[] = [];
    w.files.subscribe(() => { const s = w.files.state(FOLDER); if (s?.at === "working") seen.push(`${s.step} ${s.sent}`); });
    await w.add({ photos: photos(2) });
    await w.ended();
    expect(seen).toContain("sending 0");
    expect(seen).toContain("sending 40");
    expect(seen.at(-1)).toBe("writing 100");
  });

  it("a five-hour file's text is written whole", async () => {
    w.platform.measured = 18_000;
    w.platform.rows = Array.from({ length: 9000 }, (_, i) => ({ id: i + 1, ts: 1, start_ms: i * 2000, end_ms: i * 2000 + 1900, text: `Line ${i} ${"word ".repeat(30)}` }));
    await w.add({ seconds: 18_000 });
    await w.ended();
    const lines = w.docs.text(FOLDER, "transcript.txt")!.split("\n").filter((l) => l.startsWith("["));
    expect(lines).toHaveLength(9000);
    expect(lines.at(-1)).toMatch(/^\[18:04:58\] Line 8999 /);
  });

  it("the sound file's own name is known for an added recording only", async () => {
    await w.add();
    expect(await settled(w.files.sound(FOLDER))).toBe("Memo 12.m4a");
    expect(await settled(w.files.sound("not-there"))).toBeNull();
  });

  it("the name is there when the sound is gone", async () => {
    const dir = `${EVENTS_DIR}/cleared`;
    await w.docs.mkdir(dir);
    await w.docs.writeText(`${dir}/meeting.json`, JSON.stringify({ schemaVersion: 2, source: "file-upload", soundFile: "Memo 12.m4a" }));
    await w.docs.writeText(`${dir}/transcript.txt`, "[13:05:00] Hei.\n");
    expect(await settled(w.files.sound("cleared"))).toBe("Memo 12.m4a");
    expect(await settled(w.files.look("cleared"))).toBeNull();
  });

  it("the name comes from meeting.json only: a file on the disk is never looked for", async () => {
    const dir = `${EVENTS_DIR}/old-import`;
    await w.docs.mkdir(dir);
    await w.docs.writeText(`${dir}/meeting.json`, JSON.stringify({ schemaVersion: 2, source: "file-upload" }));
    await w.docs.writeText(`${dir}/audio_source.m4a`, "x");
    expect(await settled(w.files.sound("old-import"))).toBeNull();
    await w.docs.writeText(`${dir}/meeting.json`, JSON.stringify({ schemaVersion: 2, source: "file-upload", soundFile: "Old.mp3" }));
    expect(await settled(w.files.sound("old-import"))).toBe("Old.mp3");
    await w.docs.writeText(`${dir}/meeting.json`, JSON.stringify({ schemaVersion: 2, soundFile: "Old.mp3" }));
    expect(await settled(w.files.sound("old-import"))).toBeNull();
  });

  it("a create without an answer is sent again as it was, and is one event", async () => {
    w.platform.faults.create = ["lost", 503];
    await w.add();
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect([w.platform.creates.length, w.platform.events.length, w.platform.paidFor("file").length]).toEqual([2, 1, 1]);
    expect(w.platform.creates[1]).toEqual(w.platform.creates[0]);
    w = new World();
    w.platform.faults.create = [503, "network", 502, 503];
    await w.add();
    expect(await w.ended()).toEqual({ at: "stopped", why: "unreachable", again: true });
    expect(w.platform.count("create")).toBe(3);
  });

  it("a server that does not know files made a live meeting: it is ended, and nothing is sent to it; so is an answer without the time for go", async () => {
    for (const odd of [{ old: true }, { goS: undefined }]) {
      w = new World();
      Object.assign(w.platform, odd);
      await w.add({ photos: photos(1) });
      expect(await w.ended()).toEqual({ at: "stopped", why: "failed", again: true });
      expect([w.platform.log, w.platform.holding()]).toEqual([["create", "end"], 0]);
      expect(w.docs.inMeeting(FOLDER)).not.toContain("arvid-account.json");
    }
  });

  it("a sound the storage does not have at go stops the file and frees its place", async () => {
    w.platform.onStep = (step, when) => { if (step === "go" && when === "before") w.platform.events[0].put = false; };
    await w.add();
    expect(await w.ended()).toEqual({ at: "stopped", why: "failed", again: true });
    expect(w.platform.holding()).toBe(0);
  });

  it("a short break while it is written is not a failure", async () => {
    w.platform.faults.state = ["network", 503, 500, "network"];
    w.platform.faults.go = ["network", 503];
    w.platform.faults.text = [503, "network"];
    await w.add();
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect([w.platform.count("create"), w.platform.paidFor("file").length]).toEqual([1, 1]);
  });

  it("a sound that did not get through ends the event at once, so it holds no credits", async () => {
    for (const [fault, why] of [["network", "unreachable"], [503, "unreachable"], [403, "failed"]] as const) {
      w = new World();
      w.platform.faults.put = [fault];
      await w.add();
      expect(await w.ended(), String(fault)).toEqual({ at: "stopped", why, again: true });
      expect([w.platform.holding(), w.platform.count("go")], String(fault)).toEqual([0, 0]);
    }
  });
});

describe("photos", () => {
  it("go one after the other in their order, beside the sound, and all have ended before go", async () => {
    let open = 0;
    let most = 0;
    let soundStillGoing = false;
    let letSoundGo: () => void = () => {};
    const sound = new Promise<void>((r) => { letSoundGo = r; });
    w.platform.onStep = async (step, when) => {
      if (step === "put" && when === "before") { soundStillGoing = true; await sound; soundStillGoing = false; }
      if (step !== "describe") return;
      open += when === "before" ? 1 : -1;
      most = Math.max(most, open);
      if (when === "after" && w.platform.described.length === 3) { expect(soundStillGoing).toBe(true); letSoundGo(); }
    };
    await w.add({ photos: photos(3) });
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(most).toBe(1);
    expect(w.platform.described.map((d) => d.image)).toEqual([IMAGE(1), IMAGE(2), IMAGE(3)]);
    expect(w.platform.log.lastIndexOf("describe")).toBeLessThan(w.platform.log.indexOf("go"));
  });

  it("a photo that fails is kept without a description and never stops the sound", async () => {
    w.platform.faults.describe = [502];
    await w.add({ photos: photos(2) });
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(w.docs.text(FOLDER, "visual.txt")).toBe(`[13:05:00] photo_01.jpg: (no description — failed)\n[13:05:00] photo_02.jpg: Text of ${IMAGE(2)}\n`);
    expect(statuses()).toEqual(["failed", "described"]);
    expect(w.docs.text(FOLDER, "meeting.json")).not.toContain(MODEL_MARKER);
  });

  it("a photo that never answers is left after its time, and go is sent", async () => {
    w.platform.faults.describe = ["hang"];
    await w.add({ photos: photos(2) });
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(statuses()).toEqual(["failed", "described"]);
    w = new World();
    w.platform.faults.describe = Array.from({ length: 50 }, () => "hang" as const);
    await w.add({ photos: photos(50) });
    await until(() => w.platform.count("go") > 0, "go within the platform's hour", 59 * 60_000);
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(new Set(statuses())).toEqual(new Set(["failed"]));
  });

  it("the time for the sound and the photos is what the create's answer gives, less 10 and less 5 minutes", async () => {
    for (const goS of [3600, 1800]) {
      w = new World();
      w.platform.goS = goS;
      w.platform.faults.describe = Array.from({ length: 50 }, () => "hang" as const);
      let went = 0;
      w.platform.onStep = async (step, when) => {
        if (when === "before" && step === "put") await new Promise((r) => setTimeout(r, (goS - 700) * 1000));   // up shortly before its limit
        if (when === "before" && step === "go") went = (Date.now() - w.platform.events[0].at) / 1000;
      };
      await w.add({ photos: photos(50) });
      expect(await w.ended(), String(goS)).toEqual({ at: "done", summary: true });
      expect(w.platform.limits).toEqual([goS - 600]);
      expect(went).toBeGreaterThan(goS - 310);
      expect(went).toBeLessThan(goS - 290);
    }
  });
});

describe("several files", () => {
  const B = "b_2026-11-12_130500";
  it("are written one at a time in the order added, also when the one before stopped", async () => {
    w.platform.outcome = "failed";
    await w.add();
    await w.add({ name: "B" });
    expect(w.files.state(B)).toEqual({ at: "waiting" });
    expect(w.files.list().map((f) => [f.folder, f.name])).toEqual([[FOLDER, "Supplier meeting"], [B, "B"]]);
    await w.ended();
    w.platform.outcome = "done";
    expect(await w.ended(B)).toEqual({ at: "done", summary: true });
    expect(w.platform.events.map((e) => e.body.name)).toEqual(["Supplier meeting", "B"]);
  });

  it("the list is the same object until something changes, and every change is told", async () => {
    const seen: string[] = [];
    const stop = w.files.subscribe(() => { seen.push(w.files.state(FOLDER)?.at ?? "none"); });
    expect(w.files.list()).toBe(w.files.list());
    await w.add();
    await w.ended();
    expect(seen).toContain("working");
    expect(seen.at(-1)).toBe("done");
    stop();
    const told = seen.length;
    await w.add({ name: "B" });
    expect(seen).toHaveLength(told);
  });

  it("a file that can't be saved is not in the list and nothing is sent", async () => {
    w.docs.refuse(/^part /, 50);
    expect(await settled(w.files.add(input() as never))).toEqual({ ok: false, why: "not_saved" });
    expect([w.files.list(), w.platform.log, w.changed]).toEqual([[], [], []]);
  });
});

describe("beside a live meeting", () => {
  const describeLive = (status: number) => makeDescribeImage({
    baseUrl: SERVER, token: "live", lang: "no", context: () => ({ history: [] }), encode: async (bytes, mime) => ({ bytes, mime, reencoded: false }),
    fetchImpl: (async () => new Response(JSON.stringify({ description: "live photo" }), { status })) as typeof fetch,
  })({ bytes: new Uint8Array([1]), mime: "image/jpeg", takenAt: START });

  it("a live meeting's own state is untouched by a file, its photos included", async () => {
    live.beginAccountMeeting({ server: "https://live.example.test", key: "live-key" });
    live.setAccountEvent("m-live", "live-access");
    balance.readCreateAnswer({ id: "m-live", hours: { balance_min: 60 }, photos: { left: 9 } }, 0);
    tap.armOwnCredits();
    const before = [live.getSnapshot(), balance.getBalance()];
    w.platform.faults.describe = [503];
    await w.add({ photos: photos(3) });
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(w.platform.count("describe")).toBe(1);   // the platform said "not now" for all of them
    expect(live.getSnapshot()).toBe(before[0]);
    expect(balance.getBalance()).toBe(before[1]);
    expect(tap.ownCreditsHeld()).toBe(true);
    expect(w.platform.creates[0]).not.toHaveProperty("credits");
    expect(visionDisabled()).toBe(false);
    expect(await describeLive(200)).toEqual({ text: "live photo" });
    tap.forgetOwnCredits();
    live.beginCloudMeeting();
  });

  it("a live meeting whose photos are switched off does not switch off a file's", async () => {
    await expect(describeLive(503)).rejects.toThrow();
    expect(visionDisabled()).toBe(true);
    await w.add({ photos: photos(1) });
    await w.ended();
    expect(statuses()).toEqual(["described"]);
    expect(visionDisabled()).toBe(true);
  });
});

describe("what is written down about it", () => {
  it("no name, address or key is in a trace, and no address or key in the meeting", async () => {
    const marks = { name: "Namemark", participants: "Personmark Person", topic: "Topicmark", notes: "Notemark", sound: new File([new Uint8Array([1])], "Filemark.m4a") };
    for (const faults of [{}, { put: ["network"] }, { create: ["network"] }, { state: [404] }, { describe: [500] }] as Array<Partial<Record<Step, never[]>>>) {
      w = new World();
      w.platform.faults = faults;
      const folder = await w.add({ ...marks, photos: photos(1) });
      await w.ended(folder);
      const traced = JSON.stringify(w.traces);
      expect(w.traces.length).toBeGreaterThan(0);
      for (const secret of ["amemark", "ersonmark", "opicmark", "otemark", "ilemark", ADDRESS_MARKER, KEY, "example.test"]) expect(traced, secret).not.toContain(secret);
      for (const name of w.docs.inMeeting(folder)) {
        for (const secret of [ADDRESS_MARKER, KEY, "example.test", MODEL_MARKER]) expect(w.docs.text(folder, name), `${name} ${secret}`).not.toContain(secret);
      }
    }
  });
});
