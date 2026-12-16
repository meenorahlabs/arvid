// What a new meeting's sheet has already picked when it opens, and where each pick came from. Where the meeting is: an
// event in the calendar with a video link makes it an online call, otherwise the last meeting's choice holds. What the
// other side speaks: the last choice. Each preset is marked in the sheet and is one click from changing; a click makes it
// the person's own (`you`), and the calendar never overrides that.
//
// The sheet still opens before every recording: the languages go to the server when the meeting is made and cannot change
// once it runs, so every meeting still gets one look at them. Only the clicks to get there are fewer.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CalendarEventRecord } from "@/lib/meeting-metadata";

/** Where a pick came from: the calendar's event, the last meeting, or the person in this sheet. */
export type PickFrom = "calendar" | "last" | "you";

const WHERE_KEY = "arvid-capture.lastWhere";

/** The where of the last meeting that went live: true for an online call, false for a room, null for none yet. */
export function readLastWhere(): boolean | null {
  try {
    const v = localStorage.getItem(WHERE_KEY);
    return v === "online" ? true : v === "room" ? false : null;
  } catch { return null; }
}

function saveLastWhere(dual: boolean) {
  try { localStorage.setItem(WHERE_KEY, dual ? "online" : "room"); } catch { /* the pick still holds for this run */ }
}

export interface SetupPicks {
  whereFrom: PickFrom | null;
  theirFrom: PickFrom | null;
  /** The person picked where the meeting is. */
  chooseWhere: (dual: boolean) => void;
  /** The person picked what the other side speaks. */
  chooseTheir: () => void;
  /** The calendar's event for this sheet: a video link makes it an online call, unless the person chose already. */
  fromEvent: (event: CalendarEventRecord | null, online?: boolean) => void;
}

export function useSetupPicks({ dualMode, setDualMode, theirSaved, inSession }: {
  dualMode: boolean; setDualMode: (dual: boolean) => void; theirSaved: boolean; inSession: boolean;
}): SetupPicks {
  const [whereFrom, setWhereFrom] = useState<PickFrom | null>(() => (readLastWhere() !== null ? "last" : null));
  const [theirFrom, setTheirFrom] = useState<PickFrom | null>(() => (theirSaved ? "last" : null));
  const whereRef = useRef(whereFrom);
  whereRef.current = whereFrom;
  const setDualRef = useRef(setDualMode);
  setDualRef.current = setDualMode;

  // A View that mounts idle puts the last meeting's where back, so the mark and the pressed chip agree. Never while a
  // meeting runs: the meeting's own mode must not move under it.
  useEffect(() => {
    if (inSession) return;
    const last = readLastWhere();
    if (last !== null) setDualRef.current(last);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Going live keeps this meeting's where for the next one, and the next sheet starts from the presets again.
  const dualRef = useRef(dualMode);
  dualRef.current = dualMode;
  useEffect(() => {
    if (!inSession) return;
    if (whereRef.current !== null) saveLastWhere(dualRef.current);
    setWhereFrom(readLastWhere() !== null ? "last" : null);
    setTheirFrom(theirSaved ? "last" : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inSession]);

  // A language saved later (the first pick ever) counts as the last choice for the next sheet; this sheet's pick is `you`.
  useEffect(() => { if (!theirSaved) setTheirFrom(null); }, [theirSaved]);

  const chooseWhere = useCallback((dual: boolean) => { setDualRef.current(dual); setWhereFrom("you"); }, []);
  const chooseTheir = useCallback(() => setTheirFrom("you"), []);
  const fromEvent = useCallback((event: CalendarEventRecord | null, online = false) => {
    // A card raised by an app using the microphone is an online call whatever the event says; the person's own pick
    // outranks the calendar, not the call.
    if (online) { setDualRef.current(true); setWhereFrom("you"); return; }
    if (whereRef.current === "you" || !event?.conference?.url) return;
    setDualRef.current(true);
    setWhereFrom("calendar");
  }, []);

  return { whereFrom, theirFrom, chooseWhere, chooseTheir, fromEvent };
}
