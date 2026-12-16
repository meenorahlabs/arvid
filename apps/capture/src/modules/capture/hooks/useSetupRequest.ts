// A new meeting asked for through the route. Hjem's primary action sends `setup: "open"` and the meeting-detected card's
// "Start recording" sends `setup: "record"`; both open the box. The card's also asks the calendar first and, when the card
// came up because an app is using the microphone (`call: "online"`), makes the meeting an online call, so the box opens
// with what the card's line said. Nothing records before the box's own Start: the languages go to the server when the
// meeting is made and cannot change once it runs, so every meeting gets one look at them.
//
// Each navigation is a new params object and is used once, as soon as Start can start (the setup's answer may come a
// moment after the click). A navigation that lands while a meeting runs is used up without doing anything.
import { useEffect, useRef } from "react";
import type { CalendarEventRecord } from "@/lib/meeting-metadata";

export function useSetupRequest({ params, inSession, canStart, prefill, onEvent, openBox }: {
  params: Readonly<Record<string, string>> | undefined;
  inSession: boolean;
  canStart: boolean;
  prefill: () => Promise<CalendarEventRecord | null>;
  /** `online`: the card that asked was an online call (an app using the microphone), whatever the event says. */
  onEvent: (event: CalendarEventRecord | null, online: boolean) => void;
  openBox: () => void;
}) {
  const asked = useRef<object | null>(null);
  const latest = useRef({ inSession, openBox });
  latest.current = { inSession, openBox };

  useEffect(() => {
    const setup = params?.setup;
    if (!params || (setup !== "open" && setup !== "record") || params === asked.current) return;
    if (inSession) { asked.current = params; return; }
    if (params.view !== "live" || !canStart) return;
    asked.current = params;
    if (setup === "open") { openBox(); return; }
    // The calendar's presets first, then the box, in the render that has them.
    void prefill().then((event) => {
      onEvent(event, params.call === "online");
      if (!latest.current.inSession) latest.current.openBox();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, canStart, inSession]);
}
