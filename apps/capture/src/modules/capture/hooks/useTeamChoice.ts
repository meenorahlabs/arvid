// The recording screen's Team / Private choice: the box's pick until Start, latched at Start, then the running
// meeting's own choice. A meeting keeps its choice when the connection is lost while it runs; its line stays only
// while it is Team, so it can still be made Private (Team needs the connection).
import { useCallback, useState } from "react";
import type { Visibility } from "@/lib/meeting-metadata";
import { choiceAtStart, duringChoice, startChoice, type TeamLook } from "@/lib/teamView";

export interface TeamChoice {
  /** The line beside Start: the pick, else the company's choice; null when there is no line. */
  shown: Visibility | null;
  pick(v: Visibility): void;
  /** At Start: fixes the meeting's choice, clears the pick, answers the choice. */
  latch(): Visibility;
  /** What the running (or last) meeting is. */
  meeting: Visibility;
  /** The running meeting's line; null when there is none. */
  during: Visibility | null;
  change(v: Visibility): void;
}

export function useTeamChoice(view: TeamLook | null, running: boolean): TeamChoice {
  const [picked, setPicked] = useState<Visibility | null>(null);
  const [meeting, setMeeting] = useState<Visibility>("private");
  const company = startChoice(view);
  const during = running ? duringChoice(view, meeting) : null;
  const latch = useCallback(() => {
    const v = choiceAtStart(view, picked);
    setMeeting(v);
    setPicked(null);
    return v;
  }, [view, picked]);
  const change = useCallback((v: Visibility) => {
    if (during === null) return;
    if (view?.state !== "connected" && v !== "private") return;
    setMeeting(v);
  }, [during, view]);
  return { shown: company === null ? null : (picked ?? company), pick: setPicked, latch, meeting, during, change };
}
