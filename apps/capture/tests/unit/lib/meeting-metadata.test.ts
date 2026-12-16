import { describe, expect, it } from "vitest";
import { metadataToHeader, metadataToJson, MEETING_SCHEMA_VERSION, type MeetingMetadata } from "@/lib/meeting-metadata";

describe("metadataToHeader", () => {
  it("renders only non-empty user fields, ending with a separator", () => {
    const h = metadataToHeader({ name: "Patent sync", participants: "Ann, Ola", topic: "LED claims" });
    expect(h).toBe(
      "# Meeting: Patent sync\n# Participants: Ann, Ola\n# Topic: LED claims\n" +
        "-".repeat(40) + "\n",
    );
  });

  it("flattens references newlines to ', '", () => {
    const h = metadataToHeader({ references: "erik@acme.com\nacme.com/x" });
    expect(h).toContain("# References: erik@acme.com, acme.com/x");
  });

  it("returns '' when there is nothing to show (blank or auto-only)", () => {
    expect(metadataToHeader({})).toBe("");
    expect(metadataToHeader({ name: "   ", topic: "" })).toBe("");
    expect(metadataToHeader({
      startedAt: "2026-06-29T12:00:00.000Z", dual: true,
      endedAt: "2026-06-29T13:00:00.000Z", durationSeconds: 3600,
      eventId: "ev_1", micDevice: "Mic", appVersion: "0.0.24", personId: "kari",
    })).toBe("");
  });
});

describe("metadataToJson", () => {
  it("recordedBy is written only when set", () => {
    expect(JSON.parse(metadataToJson({ name: "Hinge review", recordedBy: "arvid-open" })).recordedBy).toBe("arvid-open");
    expect("recordedBy" in JSON.parse(metadataToJson({ name: "Hinge review" }))).toBe(false);
  });
  it("an unmarked meeting.json is byte-identical to before", () => {
    const meta: MeetingMetadata = {
      name: "Hinge review", participants: "Kari, Ola", topic: "Door hinges", references: "acme.example/spec",
      startedAt: "2026-11-20T10:15:00.000Z", dual: false, yourLang: "no", theirLang: "en",
      endedAt: "2026-11-20T10:45:00.000Z", durationSeconds: 1800, micMutedSeconds: 12,
      eventId: "ev_example", micDevice: "Example Mic", appVersion: "1.2.3", personId: "kari",
    };
    const expected = [
      "{",
      `  "schemaVersion": ${MEETING_SCHEMA_VERSION},`,
      '  "name": "Hinge review",',
      '  "participants": "Kari, Ola",',
      '  "topic": "Door hinges",',
      '  "references": "acme.example/spec",',
      '  "startedAt": "2026-11-20T10:15:00.000Z",',
      '  "dual": false,',
      '  "yourLang": "no",',
      '  "theirLang": "en",',
      '  "endedAt": "2026-11-20T10:45:00.000Z",',
      '  "durationSeconds": 1800,',
      '  "micMutedSeconds": 12,',
      '  "eventId": "ev_example",',
      '  "micDevice": "Example Mic",',
      '  "appVersion": "1.2.3",',
      '  "personId": "kari"',
      "}",
      "",
    ].join("\n");
    expect(metadataToJson(meta)).toBe(expected);
  });
  it("carries the calendar event record as-is when present, and omits it otherwise", () => {
    const calendarEvent = { provider: "google", id: "e1", title: "T", start: "2026-10-01T08:00:00Z", end: "2026-10-01T08:30:00Z", conference: null, link: null, organizer: null };
    expect(JSON.parse(metadataToJson({ calendarEvent })).calendarEvent).toEqual(calendarEvent);
    expect("calendarEvent" in JSON.parse(metadataToJson({ name: "x" }))).toBe(false);
    expect(metadataToHeader({ calendarEvent }), "never in the transcript header").toBe("");
  });
  it("emits schemaVersion first; omits empty user fields; keeps present auto fields; trailing newline", () => {
    const meta: MeetingMetadata = {
      name: "Patent sync", participants: "", topic: "LED claims", references: "  ",
      startedAt: "2026-06-29T12:00:00.000Z", dual: true, yourLang: "no", theirLang: "en",
    };
    expect(metadataToJson(meta)).toBe(
      JSON.stringify(
        { schemaVersion: MEETING_SCHEMA_VERSION, name: "Patent sync", topic: "LED claims", startedAt: "2026-06-29T12:00:00.000Z", dual: true, yourLang: "no", theirLang: "en" },
        null, 2,
      ) + "\n",
    );
  });

  it("an empty meta still carries the schema version", () => {
    expect(JSON.parse(metadataToJson({}))).toEqual({ schemaVersion: 2 });
  });

  it("carries visuals[] when non-empty (MEE-214 provenance) and omits it when absent or empty", () => {
    const visuals = [
      { file: "photo_01.png", takenAt: "2026-09-08T08:31:04.000Z", source: "paste" as const, status: "described" as const, model: "m" },
      { file: "photo_02.jpg", takenAt: "2026-09-08T08:47:22.000Z", source: "file" as const, status: "failed" as const },
    ];
    expect(JSON.parse(metadataToJson({ name: "Bench", visuals })))
      .toEqual({ schemaVersion: 2, name: "Bench", visuals });
    expect("visuals" in JSON.parse(metadataToJson({ name: "Bench" }))).toBe(false);
    expect("visuals" in JSON.parse(metadataToJson({ name: "Bench", visuals: [] }))).toBe(false);
  });

  it("takes a camera-sourced visual (MEE-226) alongside paste and file", () => {
    const visuals = [
      { file: "photo_01.jpg", takenAt: "2026-09-09T12:39:58.000Z", source: "camera" as const, status: "described" as const, model: "gemini-3.5-flash" },
      { file: "photo_02.png", takenAt: "2026-09-09T12:40:12.000Z", source: "paste" as const, status: "pending" as const },
    ];
    expect(JSON.parse(metadataToJson({ name: "Bench", visuals })))
      .toEqual({ schemaVersion: 2, name: "Bench", visuals });
  });

  it("carries source: \"file-upload\" when set (MEE-146 upload manifests) and omits it otherwise", () => {
    const withSource = JSON.parse(metadataToJson({ name: "Voice note", source: "file-upload" }));
    expect(withSource).toEqual({ schemaVersion: 2, name: "Voice note", source: "file-upload" });
    const without = JSON.parse(metadataToJson({ name: "Live meeting" }));
    expect("source" in without).toBe(false);
  });

  it("carries source: \"ask\" for a standalone assist ask's folder (MEE-236) — the key that tells it from a meeting", () => {
    // Type-level seam: the union admits "ask"; the normaliser passes it
    // through unchanged, as it does "file-upload". No transcript is written
    // for such a folder, so every consumer's no-transcript skip applies.
    const meta: MeetingMetadata = { name: "Ask", source: "ask" };
    expect(JSON.parse(metadataToJson(meta))).toEqual({ schemaVersion: 2, name: "Ask", source: "ask" });
  });

  it("carries micMutedSeconds — and 0 is WRITTEN, not omitted (MEE-227)", () => {
    // 0 means "tracked, and the mic was never muted"; absent means an older
    // file that never knew. A falsy-omit would collapse the two.
    expect(JSON.parse(metadataToJson({ name: "Bench", micMutedSeconds: 12 })))
      .toEqual({ schemaVersion: 2, name: "Bench", micMutedSeconds: 12 });
    expect(JSON.parse(metadataToJson({ name: "Bench", micMutedSeconds: 0 })))
      .toEqual({ schemaVersion: 2, name: "Bench", micMutedSeconds: 0 });
    expect("micMutedSeconds" in JSON.parse(metadataToJson({ name: "Bench" }))).toBe(false);
  });

  it("includes the sync fields when present — and durationSeconds: 0 is a value, not an omission", () => {
    const body = JSON.parse(metadataToJson({
      endedAt: "2026-07-08T13:00:00.000Z", durationSeconds: 0, eventId: "ev_123",
      micDevice: "MacBook Pro Microphone", appVersion: "0.0.24", personId: "kari",
    }));
    expect(body).toEqual({
      schemaVersion: 2, endedAt: "2026-07-08T13:00:00.000Z", durationSeconds: 0,
      eventId: "ev_123", micDevice: "MacBook Pro Microphone", appVersion: "0.0.24", personId: "kari",
    });
  });
});

describe("transcriptLost", () => {
  it("is written only when true", () => {
    const base = { endedAt: "2026-12-16T10:00:00.000Z" };
    expect(JSON.parse(metadataToJson({ ...base, transcriptLost: true })).transcriptLost).toBe(true);
    for (const v of [false, undefined]) expect("transcriptLost" in JSON.parse(metadataToJson({ ...base, transcriptLost: v }))).toBe(false);
  });
});
