// MEE-146: the Upload tab files audio as a MEETING. These tests pin the three
// load-bearing behaviours: meeting.json (not import.json) with the deliberate
// `source: "file-upload"` key, notes.txt written tmp-then-rename and never
// empty, and the exact file names the sync whitelist keys on.
import { describe, it, expect, vi } from "vitest";
import {
  uploadTitle, formatUploadDate, parseUploadDate, writeUploadMeetingFiles,
  type UploadMeetingIo,
} from "@/modules/capture/lib/uploadMeeting";
import { CAPTURE_ROOT, RECORDED_BY } from "@/modules/capture/storage";

function fakeIo() {
  const writes: Array<[string, string]> = [];
  const renames: Array<[string, string]> = [];
  const io: UploadMeetingIo = {
    writeTextFileAt: vi.fn(async (p: string, c: string) => { writes.push([p, c]); }),
    renameAt: vi.fn(async (a: string, b: string) => { renames.push([a, b]); }),
  };
  return { io, writes, renames };
}

const details = {
  title: "Sales sync with Globex",
  participants: "Kari Nordmann",
  topic: "IPN grant",
  startedAt: "2026-08-17T13:38:00.000Z",
  notes: "Acme and Globex discussed the rammeaftale.",
};
const now = new Date(2026, 7, 18, 10, 0, 0);

describe("uploadTitle", () => {
  it("the typed value wins when the user typed one", () => {
    expect(uploadTitle("Sales sync", "recording_042")).toBe("Sales sync");
  });
  it("falls back to the file base name when blank or whitespace", () => {
    expect(uploadTitle("", "recording_042")).toBe("recording_042");
    expect(uploadTitle("   ", "recording_042")).toBe("recording_042");
  });
});

describe("formatUploadDate / parseUploadDate", () => {
  it("round-trips a local timestamp to the minute", () => {
    const ms = new Date(2026, 7, 17, 15, 38, 45).getTime();
    const text = formatUploadDate(ms);
    expect(text).toBe("2026-08-17 15:38");
    expect(parseUploadDate(text, 0)).toBe(new Date(2026, 7, 17, 15, 38).toISOString());
  });
  it("accepts a bare date (local midnight)", () => {
    expect(parseUploadDate("2026-08-17", 0)).toBe(new Date(2026, 7, 17).toISOString());
  });
  it("falls back to the file mtime on garbage or a cleared field", () => {
    const fallback = new Date(2026, 7, 17, 15, 38, 45).getTime();
    expect(parseUploadDate("last tuesday", fallback)).toBe(new Date(fallback).toISOString());
    expect(parseUploadDate("", fallback)).toBe(new Date(fallback).toISOString());
  });
});

describe("writeUploadMeetingFiles", () => {
  it("writes meeting.json — and never import.json — into the folder", async () => {
    const { io, writes } = fakeIo();
    await writeUploadMeetingFiles("root/f", details, "recording_042", now, io);
    const paths = writes.map(([p]) => p);
    expect(paths).toContain("root/f/meeting.json");
    expect(paths.some(p => p.endsWith("import.json"))).toBe(false);
  });

  it("meeting.json carries source: \"file-upload\", the typed title, participants, topic, and startedAt", async () => {
    const { io, writes } = fakeIo();
    await writeUploadMeetingFiles("root/f", details, "recording_042", now, io);
    const body = JSON.parse(writes.find(([p]) => p === "root/f/meeting.json")![1]);
    expect(body).toMatchObject({
      schemaVersion: 2,
      name: "Sales sync with Globex",
      participants: "Kari Nordmann",
      topic: "IPN grant",
      startedAt: "2026-08-17T13:38:00.000Z",
      source: "file-upload",
    });
  });

  it("meeting.json carries the build's mark", async () => {
    const { io, writes } = fakeIo();
    await writeUploadMeetingFiles("root/f", { title: "Door hinges", startedAt: "2026-11-20T10:15:00.000Z" }, "recording_042", now, io);
    const body = JSON.parse(writes.find(([p]) => p === "root/f/meeting.json")![1]);
    expect(body.recordedBy).toBe(RECORDED_BY);
    // closed build (root arvid-capture): no mark; open build: mark
    expect("recordedBy" in body).toBe(CAPTURE_ROOT !== "arvid-capture");
  });

  it("a blank title falls back to the file base name in meeting.json", async () => {
    const { io, writes } = fakeIo();
    await writeUploadMeetingFiles("root/f", { ...details, title: "  " }, "recording_042", now, io);
    const body = JSON.parse(writes.find(([p]) => p === "root/f/meeting.json")![1]);
    expect(body.name).toBe("recording_042");
  });

  it("writes notes tmp-then-rename onto exactly notes.txt — the sync whitelist's key", async () => {
    const { io, writes, renames } = fakeIo();
    await writeUploadMeetingFiles("root/f", details, "recording_042", now, io);
    const notesWrite = writes.find(([p]) => p === "root/f/notes.txt.tmp");
    expect(notesWrite).toBeDefined();
    // serializeNotes format: "[HH:MM:SS] text\n" — readable by everything downstream.
    expect(notesWrite![1]).toBe("[10:00:00] Acme and Globex discussed the rammeaftale.\n");
    expect(renames).toEqual([["root/f/notes.txt.tmp", "root/f/notes.txt"]]);
    // No direct (non-tmp) write may ever target notes.txt.
    expect(writes.some(([p]) => p === "root/f/notes.txt")).toBe(false);
  });

  it("never-empty guard: blank or whitespace notes write no notes file at all", async () => {
    for (const notes of ["", "   \n  ", undefined]) {
      const { io, writes, renames } = fakeIo();
      await writeUploadMeetingFiles("root/f", { ...details, notes }, "recording_042", now, io);
      expect(writes.map(([p]) => p)).toEqual(["root/f/meeting.json"]);
      expect(renames).toEqual([]);
    }
  });
});
