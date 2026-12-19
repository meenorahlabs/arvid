// The meeting folder's format description (oss/public/docs/meeting-folder.md) is kept in step with the serializer: every
// key meeting.json can hold is named in it, with the four keys' kinds and services, the rule for schemaVersion and the
// files of a folder. A key added to the serializer without a line in the description turns this red.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { metadataToJson, type MeetingMetadata } from "@/lib/meeting-metadata";
import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { visualsProvenance, type VisualEntry } from "@/modules/capture/lib/visualContext";

// The doc is oss/public/docs/meeting-folder.md in the full repository and docs/meeting-folder.md in the open copy.
const DOC_PATHS = ["../../../../../oss/public/docs/meeting-folder.md", "../../../../../docs/meeting-folder.md"].map((p) =>
  fileURLToPath(new URL(p, import.meta.url)),
);
const DOC_PATH = DOC_PATHS.find((p) => fs.existsSync(p));
if (!DOC_PATH) throw new Error(`meeting-folder.md not found in ${DOC_PATHS.join(" or ")}`);
const DOC = fs.readFileSync(DOC_PATH, "utf8");
const named = (word: string) => DOC.includes(`\`${word}\``);

const EVERY_KEY: MeetingMetadata = {
  name: "n", participants: "p", topic: "t", references: "r", startedAt: "2026-12-05T09:00:00.000Z", dual: true,
  yourLang: "no", theirLang: "en", endedAt: "2026-12-05T10:00:00.000Z", durationSeconds: 3600, micMutedSeconds: 0,
  eventId: "m-1", micDevice: "Mic", appVersion: "0.1.7", personId: "kari", source: "file-upload",
  visuals: [{ file: "photo_01.png", takenAt: "2026-12-05T09:10:00.000Z", source: "paste", status: "described" }],
  calendarEvent: { provider: "google", id: "e1", title: "T", start: "2026-12-05T09:00:00Z", end: "2026-12-05T10:00:00Z", conference: null, link: null, organizer: null },
  recordedBy: "arvid-open",
  owner: { kind: "arvid-account", account: "a-fjordlys", person: "17" },
  deviceId: "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a",
  visibility: "private",
  madeWith: { transcript: { service: "arvid-platform", profile: 4 } },
  addedAt: "2026-12-07T08:00:00.000Z", languages: ["no"], soundFile: "Memo 12.m4a",
} as MeetingMetadata;

describe("the meeting folder's format description", () => {
  it("names every key meeting.json can hold", () => {
    const keys = Object.keys(JSON.parse(metadataToJson(EVERY_KEY)) as object);
    expect(keys).toHaveLength(27);
    expect(keys.filter((k) => !named(k))).toEqual([]);
  });

  it("names the owner kinds and fields, the services and outputs, and both visibilities", () => {
    const words = [
      "google", "microsoft", "arvid-account", "kind", "id", "email", "company", "account", "person",
      "transcript", "summary", "pictures", "service", "profile", "model", "arvid-platform", "google-vertex", "azure",
      "private", "team", "device-id.json",
    ];
    expect(words.filter((w) => !named(w))).toEqual([]);
  });

  it("names every key and value a picture's record can hold, a screenshot's included", () => {
    const at = new Date("2026-12-05T09:10:00.000Z");
    const records = visualsProvenance([
      { id: "a", file: "photo_01.png", takenAt: at, source: "screen", kind: "screenshot", status: "described", text: "T", model: "m" },
      { id: "b", file: "photo_02.jpg", takenAt: at, source: "camera", status: "failed", failure: "unavailable" },
    ] as VisualEntry[]);
    const words = records.flatMap((r) => [...Object.keys(r), r.source, r.status, ...(r.kind ? [r.kind] : []), ...(r.failure ? [r.failure] : [])]);
    expect([...new Set(words)].filter((w) => !named(w))).toEqual([]);
    expect(records.some((r) => "model" in r)).toBe(false);
  });

  it("says what a language code looks like, and every language of the list is written that way", () => {
    expect(DOC).toContain("The language codes, here and in the file names, are two small letters, such as `en`; Norwegian is `no`.");
    expect(APP_LANGUAGES.map((l) => l.code).filter((code) => !/^[a-z]{2}$/.test(code))).toEqual([]);
  });

  it("gives the reader rule for schemaVersion and the files of a folder", () => {
    for (const phrase of ["A whole number above 2", "newer Arvid", "ignore every key they do not know"]) expect(DOC, phrase).toContain(phrase);
    const files = ["meeting.json", "transcript.txt", "notes.txt", "visual.txt", "assist.txt", "assistant-notes.txt", "arvid-account.json", "storage-sync.json", "audio_source.<ext>"];
    expect(files.filter((f) => !named(f))).toEqual([]);
  });

  it("says in the storage-sync.json line who sent a shared meeting and where", () => {
    const line = DOC.split("\n").filter((l) => l.startsWith("- `storage-sync.json`: "));
    expect(line).toHaveLength(1);
    for (const word of ["by", "email", "name", "where", "account", "container", "sentUnder"]) {
      expect(line[0], word).toContain(`\`${word}\``);
    }
  });

  it("names the assistant notes file in one line, which leaves schemaVersion at 2", () => {
    const line = DOC.split("\n").filter((l) => l.startsWith("- `assistant-notes.txt`: "));
    expect(line).toEqual([
      "- `assistant-notes.txt`: short notes an AI assistant (such as Claude or Codex) saved at the person's request through Arvid's plugin. Each starts with a line `HH:MM · <assistant> · <heading>` (with the day first, `YYYY-MM-DD HH:MM`, when it was saved in a meeting that was not running, and without the assistant when its program gave no name); entries are apart by one blank line. Arvid itself never writes it, and it stays on this computer.",
    ]);
    const files = DOC.split("## meeting.json")[0];
    expect(files.indexOf("- `assistant-notes.txt`")).toBeGreaterThan(files.indexOf("- `assist.txt`"));
    expect(DOC).toContain("always written, and always `2` today");
    expect(DOC).not.toContain("running-meeting.json");
  });
});
