import { describe, it, expect } from "vitest";
import { prefillFromEvent } from "@/modules/capture/lib/calendarPrefill";
import type { CalendarEventRecord } from "@/lib/meeting-metadata";

const empty = { name: "", participants: "", topic: "", references: "" };
const rec: CalendarEventRecord = {
  provider: "google", id: "e1", title: "Design sync", start: "2026-10-01T08:00:00Z", end: "2026-10-01T08:30:00Z",
  conference: { kind: "meet", url: "https://meet.google.com/x" }, link: null, organizer: "ann@example.com",
  attendees: [{ email: "ann@example.com", name: "Ann", response: "accepted" }, { email: "bo@example.com", name: null, response: "needsAction" }],
};

describe("prefillFromEvent (MEE-275)", () => {
  it("fills an empty name with the title and empty participants with the attendees (name, else email)", () => {
    expect(prefillFromEvent(empty, rec)).toEqual({ name: "Design sync", participants: "Ann, bo@example.com" });
  });
  it("keeps a typed name and participants", () => {
    expect(prefillFromEvent({ ...empty, name: "Mine", participants: "X" }, rec)).toEqual({});
    expect(prefillFromEvent({ ...empty, name: "  " }, rec)).toEqual({ name: "Design sync", participants: "Ann, bo@example.com" });
  });
  it("without attendees in the record (the switch is off) it touches only the name", () => {
    const { attendees: _a, ...noAttendees } = rec;
    expect(prefillFromEvent(empty, noAttendees)).toEqual({ name: "Design sync" });
    expect(prefillFromEvent(empty, { ...noAttendees, attendees: [] })).toEqual({ name: "Design sync" });
  });
  it("no record, no patch; a '(no title)' title is not a name", () => {
    expect(prefillFromEvent(empty, null)).toEqual({});
    expect(prefillFromEvent(empty, { ...rec, title: "(no title)", attendees: undefined })).toEqual({});
  });
});
