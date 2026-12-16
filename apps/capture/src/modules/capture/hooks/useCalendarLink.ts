// MEE-275: the Activity's side of the calendar (usePanelBridge's shape — an
// Activity hook, banned from secondary windows). It asks Rust which event this
// capture belongs to (`calendar_linked_event`): while idle, to fill EMPTY
// details from it (the prefill); at Start, for the record meeting.json carries
// — asked NOW, so a meeting started by hand during an event is still linked
// even when nothing was prefilled. `idle` is the relay's "disconnected": NOT
// `startedAt`, which the Activity keeps after a meeting ends until "Clear".
import { useCallback, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CalendarEventRecord } from "@/lib/meeting-metadata";
import { prefillFromEvent } from "@/modules/capture/lib/calendarPrefill";
import type { MeetingDetailsValue } from "@/modules/capture/views/notes";

const linkedEvent = (prefer: string | null, atStart: boolean) => invoke<CalendarEventRecord | null>("calendar_linked_event", { prefer, atStart }).then((r) => r ?? null).catch(() => null);

export function useCalendarLink({ idle, details, patchDetails }: { idle: boolean; details: MeetingDetailsValue; patchDetails: (p: Partial<MeetingDetailsValue>) => void }) {
  const [calendarEvent, setCalendarEvent] = useState<CalendarEventRecord | null>(null);
  const detailsRef = useRef(details);
  detailsRef.current = details;
  const patchRef = useRef(patchDetails);
  patchRef.current = patchDetails;
  // The event the prefill applied: Start asks for THAT one, so the name and the record agree.
  const preferredRef = useRef<string | null>(null);
  // What Arvid itself put in the box: such a value is Arvid's to replace, anything else is the person's.
  const filledRef = useRef<Partial<MeetingDetailsValue>>({});

  /** Fill empty details from the linked event. Idle only; a typed value is kept. Answers the event (the setup sheet reads
   *  its video link), or null. */
  const prefillFromCalendar = useCallback(async (): Promise<CalendarEventRecord | null> => {
    if (!idle) return null;
    const rec = await linkedEvent(null, false); // fresh: the card's event, else the rule — never a stale prefer
    const cur = detailsRef.current; // read AFTER the await: a name typed meanwhile is kept
    const f = filledRef.current;
    const effective = { ...cur, name: cur.name === f.name ? "" : cur.name, participants: cur.participants === f.participants ? "" : cur.participants };
    const patch = prefillFromEvent(effective, rec);
    if (Object.keys(patch).length > 0) {
      preferredRef.current = rec?.id ?? null;
      filledRef.current = { name: patch.name ?? f.name, participants: patch.participants ?? f.participants };
      patchRef.current(patch);
    }
    return rec;
  }, [idle]);

  /** At Start: the record for meeting.json. */
  const linkAtStart = useCallback(() => { void linkedEvent(preferredRef.current, true).then(setCalendarEvent); }, []);
  const clear = useCallback(() => { preferredRef.current = null; filledRef.current = {}; setCalendarEvent(null); }, []);

  return { calendarEvent, prefillFromCalendar, linkAtStart, clear };
}
