// What a linked calendar event fills into the meeting details — and only into
// EMPTY fields: a name the person typed is theirs. Attendees arrive in the
// record only when the Settings switch is on (D7), so this never decides the
// data flow; it only formats. Pure, tested without Tauri.
import type { CalendarEventRecord } from "@/lib/meeting-metadata";
import type { MeetingDetailsValue } from "@/modules/capture/views/notes";

const NO_TITLE = "(no title)";

export function prefillFromEvent(details: MeetingDetailsValue, rec: CalendarEventRecord | null): Partial<MeetingDetailsValue> {
  if (!rec) return {};
  const patch: Partial<MeetingDetailsValue> = {};
  const title = rec.title.trim();
  if (details.name.trim() === "" && title !== "" && title !== NO_TITLE) patch.name = title;
  const people = (rec.attendees ?? []).map((a) => (a.name ?? "").trim() || a.email).filter((s) => s !== "");
  if (details.participants.trim() === "" && people.length > 0) patch.participants = people.join(", ");
  return patch;
}
