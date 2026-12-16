/** When the removal of a meeting's voice files fires, as one pure decision (the hook only carries it out).
 *
 *  - `arm`: the meeting is over and its relay is down, so the sound writers have been told to stop. The folder is
 *    taken now: a later Start or Clear changes what the screen shows, never what this job is about.
 *  - `fire`: the armed meeting's end rollup has fired, or the screen has moved on to another meeting or none (Start or
 *    Clear), so the wait for the rollup is over. The job then waits for the writers and asks Rust.
 *  - `wait`: armed, and neither has happened.
 *  - `idle`: nothing to do. */
export type Step = "arm" | "fire" | "wait" | "idle";

export interface StepInput {
  meetingOver: boolean;
  /** The relay's state; the sound writers run until it is "disconnected". */
  state: string;
  folderName: string | null;
  rollupDone: boolean;
  /** The folder of the job that is armed, if any. */
  armed: string | null;
  /** The folder of the last job that fired, if any. */
  handled: string | null;
}

export function voiceRemovalStep(i: StepInput): Step {
  if (i.armed !== null) return i.rollupDone || i.folderName !== i.armed ? "fire" : "wait";
  if (i.meetingOver && i.state === "disconnected" && i.folderName !== null && i.folderName !== i.handled) return "arm";
  return "idle";
}
