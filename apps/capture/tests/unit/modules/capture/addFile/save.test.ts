// Add saves the meeting first: the sound copied in small parts, the photos, the notes and the details, built outside
// events/ and moved in with one rename, so a meeting is whole or not there.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as plugin from "@tauri-apps/plugin-fs";
import { metadataToJson } from "@/lib/meeting-metadata";
import { cleanAdding, saveAddedMeeting } from "@/modules/capture/activity/direct/addFile/save";
import { CAPTURE_ROOT, EVENTS_DIR, RECORDED_BY } from "@/modules/capture/storage";
import { MemoryDocs } from "../../../../helpers/memoryDocs";

vi.mock("@tauri-apps/plugin-fs", () => ({ BaseDirectory: { Document: 7 }, remove: vi.fn(async () => {}) }));

const MIB = 1024 * 1024;
const START = new Date(2026, 10, 12, 13, 5, 0);
const ADDED = new Date(2026, 11, 7, 9, 0, 0);
const FOLDER = "supplier-meeting_2026-11-12_130500";
const pictures = [
  { bytes: new Uint8Array([1, 1]), mime: "image/jpeg", source: "file", takenAt: new Date(2026, 10, 12, 13, 14, 30) },
  { bytes: new Uint8Array([2, 2, 2]), mime: "image/png", source: "paste", takenAt: null },
];
const input = (over: object = {}) => ({
  sound: new File([new Uint8Array([5, 6, 7, 8])], "Memo 12.M4A"), name: "Supplier meeting", startedAt: START, seconds: 2880.4,
  participants: "Kari Nordmann, Ola", topic: "Prices", references: "", language: "no", notes: "Ask about May\n\nTwo lines here\n",
  photos: pictures, ...over,
});
const stamp = async () => ({ deviceId: "dev-1", owner: { kind: "arvid-account" }, madeWith: { transcript: { service: "arvid-platform" } } });

let docs: MemoryDocs;
const save = async (over: object = {}) => {
  let out: unknown;
  void saveAddedMeeting(input(over) as never, { docs, stamp, appVersion: "0.2.0" } as never).then((r) => { out = r; });
  for (let i = 0; i < 200 && out === undefined; i += 1) await vi.advanceTimersByTimeAsync(100);
  if (out === undefined) throw new Error("the save never ended");
  return out;
};
beforeEach(() => { vi.useFakeTimers({ now: ADDED }); docs = new MemoryDocs(); });
afterEach(() => { vi.useRealTimers(); });

describe("an added sound file on disk", () => {
  it("is a whole meeting on the meeting's own day, with the recording as it was", async () => {
    expect(await save()).toEqual({ ok: true, folder: FOLDER });
    expect(docs.inMeeting(FOLDER)).toEqual(["audio_source.m4a", "meeting.json", "notes.txt", "photo_01.jpg", "photo_02.png", "visual.txt"]);
    expect([...docs.files.get(`${EVENTS_DIR}/${FOLDER}/audio_source.m4a`)!]).toEqual([5, 6, 7, 8]);
    expect([...docs.files.get(`${EVENTS_DIR}/${FOLDER}/photo_02.png`)!]).toEqual([2, 2, 2]);
    expect(docs.text(FOLDER, "notes.txt")).toBe("[13:05:00] Ask about May\n\nTwo lines here\n");
    expect(docs.text(FOLDER, "visual.txt")).toBe("[13:14:30] photo_01.jpg: (description pending)\n[13:05:00] photo_02.png: (description pending)\n");
    expect(docs.json(FOLDER)).toEqual({
      schemaVersion: 2, name: "Supplier meeting", participants: "Kari Nordmann, Ola", topic: "Prices",
      startedAt: START.toISOString(), endedAt: new Date(START.getTime() + 2_880_000).toISOString(), durationSeconds: 2880,
      appVersion: "0.2.0", source: "file-upload", addedAt: expect.stringMatching(/^2026-12-07T/), languages: ["no"], soundFile: "Memo 12.M4A",
      visuals: [
        { file: "photo_01.jpg", takenAt: new Date(2026, 10, 12, 13, 14, 30).toISOString(), source: "file", status: "pending" },
        { file: "photo_02.png", takenAt: START.toISOString(), source: "paste", status: "pending" },
      ],
      ...(RECORDED_BY ? { recordedBy: RECORDED_BY } : {}),
      owner: { kind: "arvid-account" }, deviceId: "dev-1", visibility: "private",
    });
    expect(docs.leftovers()).toEqual([]);
  });

  it("leaves out what is not there: a length, notes, photos, a name", async () => {
    expect(await save({ seconds: null, notes: " \n ", photos: [], name: "  ", participants: "", topic: "" })).toEqual({ ok: true, folder: "memo-12_2026-11-12_130500" });
    expect(docs.inMeeting("memo-12_2026-11-12_130500")).toEqual(["audio_source.m4a", "meeting.json"]);
    const json = docs.json("memo-12_2026-11-12_130500");
    expect(json.name).toBe("Memo 12");
    for (const key of ["endedAt", "durationSeconds", "visuals", "participants", "topic", "madeWith"]) expect(json, key).not.toHaveProperty(key);
  });

  it("copies in small parts and never reads the whole file", async () => {
    const size = 9 * MIB + 5;
    const asked: number[] = [];
    const sound = {
      name: "long.wav", size, arrayBuffer: () => { throw new Error("read whole"); },
      slice: (a: number, b: number) => {
        const n = Math.min(b, size) - a;
        asked.push(n);
        return { size: n, arrayBuffer: async () => new Uint8Array(n).fill(a / MIB + 1).buffer };
      },
    };
    const copied: number[] = [];
    expect(await save({ sound, onCopied: (n: number) => copied.push(n) })).toMatchObject({ ok: true });
    expect(Math.max(...asked)).toBeLessThanOrEqual(4 * MIB);
    expect(docs.files.get(`${EVENTS_DIR}/${FOLDER}/audio_source.wav`)!.length).toBe(size);
    expect(copied.at(-1)).toBe(size);
    expect([...copied].sort((a, b) => a - b)).toEqual(copied);
  });

  it("a copy that stops half-way leaves no meeting and no half file", async () => {
    for (const op of [/^part .*audio_source/, /^part .*photo_02/, /^text .*notes/, /^text .*meeting\.json/, /^mkdir/]) {
      docs = new MemoryDocs();
      docs.refuse(op, 50);
      expect(await save(), String(op)).toEqual({ ok: false, why: "not_saved" });
      expect([...docs.files.keys()], String(op)).toEqual([]);
    }
  });

  it("nothing is under events/ before the one rename", async () => {
    await save();
    const inEvents = docs.ops.filter((o) => /^(part|text|rename) /.test(o) && o.includes(`${EVENTS_DIR}/${FOLDER}`));
    expect(inEvents).toEqual([`rename ${CAPTURE_ROOT}/adding/${FOLDER} ${EVENTS_DIR}/${FOLDER}`]);
  });

  it("a sound file that can't be read to its end says so and leaves nothing", async () => {
    const part = (n: number) => ({ size: n, arrayBuffer: async () => new Uint8Array(n).buffer });
    const broken = { name: "a.mp3", size: 5 * MIB, slice: (a: number) => (a > 0 ? { size: 1, arrayBuffer: async () => { throw new Error("gone"); } } : part(4 * MIB)) };
    const shorter = { name: "a.mp3", size: 100, slice: () => part(40) };
    for (const sound of [broken, shorter]) {
      docs = new MemoryDocs();
      expect(await save({ sound })).toEqual({ ok: false, why: "sound_unreadable" });
      expect([...docs.files.keys()]).toEqual([]);
    }
  });

  it("two files with the same name and time are two meetings", async () => {
    await save();
    expect(await save({ sound: new File([new Uint8Array([9])], "x.mp3") })).toEqual({ ok: true, folder: "supplier-meeting-2_2026-11-12_130500" });
    expect(await save()).toEqual({ ok: true, folder: "supplier-meeting-3_2026-11-12_130500" });
    expect([...docs.files.get(`${EVENTS_DIR}/${FOLDER}/audio_source.m4a`)!]).toEqual([5, 6, 7, 8]);
  });

  it("a very long name gives a folder name that fits, and the whole name in the details", async () => {
    const name = "Long name ".repeat(29).trim();
    const got = (await save({ name })) as { folder: string };
    expect(got.folder.length).toBeLessThanOrEqual(80 + "_2026-11-12_130500".length);
    expect(docs.json(got.folder).name).toBe(name);
  });

  it("a folder that is held for a moment is moved anyway; one that stays held is taken away again", async () => {
    docs.refuse(/^rename \S+ \S+\/events\//, 4);
    expect(await save()).toEqual({ ok: true, folder: FOLDER });
    docs = new MemoryDocs();
    docs.refuse(/^rename \S+ \S+\/events\//, 5);
    expect(await save()).toEqual({ ok: false, why: "not_saved" });
    expect([...docs.files.keys()]).toEqual([]);
  });

  it("what an earlier Arvid left half copied is removed, and no meeting is touched", async () => {
    await save();
    await docs.mkdir(`${CAPTURE_ROOT}/adding/old_2026-11-01_100000`);
    await docs.writePart(`${CAPTURE_ROOT}/adding/old_2026-11-01_100000/audio_source.wav`, new Uint8Array(3), true);
    await cleanAdding(docs as never);
    expect(docs.leftovers()).toEqual([]);
    expect(docs.inMeeting(FOLDER)).toContain("meeting.json");
    await cleanAdding(new MemoryDocs() as never);   // no such folder yet: nothing to do, and no error
  });
});

describe("what the window may remove", () => {
  it("is a folder directly under adding/ and nothing else", async () => {
    const { tauriDocs } = await import("@/modules/capture/activity/direct/addFile/docs");
    for (const path of [`${CAPTURE_ROOT}/adding`, `${CAPTURE_ROOT}/adding/a/b`, `${CAPTURE_ROOT}/adding/..`, `${CAPTURE_ROOT}/events/a`, `other/adding/a`, `${CAPTURE_ROOT}/adding/`]) {
      await expect(tauriDocs.remove(path), path).rejects.toThrow();
    }
    expect(plugin.remove).not.toHaveBeenCalled();
    await tauriDocs.remove(`${CAPTURE_ROOT}/adding/a`);
    expect(plugin.remove).toHaveBeenCalledWith(`${CAPTURE_ROOT}/adding/a`, { baseDir: 7, recursive: true });
  });
});

describe("the details of an added file", () => {
  it("leave out a language list that is not a list of texts, and a sound file name that is not a text", () => {
    for (const languages of [[], [""], [1], "no", null]) {
      const json = JSON.parse(metadataToJson({ languages, soundFile: "" } as never)) as object;
      expect(json, JSON.stringify(languages)).not.toHaveProperty("languages");
      expect(json).not.toHaveProperty("soundFile");
    }
  });
});
