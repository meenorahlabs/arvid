// What the modules read of the team connection: Rust's `team_status_get` answer and its `team:status` event, kept to
// the state and the company's choice for new meetings. A module may not import `src/shell/team/`, so this is its own
// read. Main's alone: the floating panel and the meeting-detected card learn the choice only from main's messages.
//
// The choice beside Start exists only while team meetings are connected; a meeting started without it is private.
// The window shows the team's meetings while connected, and while lost with the sign-in, the access or the connection
// to be mended (the team's meetings stay on this computer); never when off, not connected or access ended.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Visibility } from "@/lib/meeting-metadata";

export type TeamState = "off" | "notConnected" | "connected" | "lost";
export interface TeamLook { state: TeamState; newMeetings: Visibility | null }

const STATES: readonly string[] = ["off", "notConnected", "connected", "lost"];

/** A `TeamView`-shaped answer reduced to the state and, only while connected, the company's choice; else null. */
export function teamLookOf(answer: unknown): TeamLook | null {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return null;
  const a = answer as { state?: unknown; newMeetings?: unknown };
  if (typeof a.state !== "string" || !STATES.includes(a.state)) return null;
  const state = a.state as TeamState;
  return { state, newMeetings: state === "connected" ? (a.newMeetings === "team" ? "team" : "private") : null };
}

/** Asks Rust; never rejects. */
export async function readTeamView(
  invokeFn: (cmd: string) => Promise<unknown> = (cmd) => invoke(cmd),
): Promise<TeamLook | null> {
  try {
    return teamLookOf(await invokeFn("team_status_get"));
  } catch {
    return null;
  }
}

/** The company's choice shown beside Start: only while connected, else no line. */
export function startChoice(view: TeamLook | null): Visibility | null {
  return view?.state === "connected" ? view.newMeetings : null;
}

/** What a meeting started now is: private unless connected; then the pick, else the company's choice. */
export function choiceAtStart(view: TeamLook | null, picked: Visibility | null): Visibility {
  const company = startChoice(view);
  return company === null ? "private" : (picked ?? company);
}

/** A running meeting's line: its choice while connected; while lost only a Team meeting keeps it (to be made Private). */
export function duringChoice(view: TeamLook | null, meeting: Visibility): Visibility | null {
  if (view?.state === "connected") return meeting;
  if (view?.state === "lost" && meeting === "team") return "team";
  return null;
}

const KEPT_LINES: readonly string[] = ["signInAgain", "notLetIn", "cannotReach"];

/** Whether the window shows the team's meetings: connected, or lost while the team's meetings stay on this computer. */
export function showsTeamResults(answer: unknown): boolean {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return false;
  const a = answer as { state?: unknown; line?: unknown };
  if (a.state === "connected") return true;
  return a.state === "lost" && typeof a.line === "string" && KEPT_LINES.includes(a.line);
}

/** Reads once at mount, then follows an event; an event that comes before the read's answer wins. */
function useReadThenFollow<T>(event: string, initial: T, read: () => Promise<T>, parse: (payload: unknown) => T): T {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    let disposed = false;
    let followed = false;
    let unlisten: (() => void) | null = null;
    void listen<unknown>(event, (e) => {
      followed = true;
      setValue(parse(e.payload));
    }).then((un) => { if (disposed) un(); else unlisten = un; }, () => {});
    void read().then((v) => { if (!disposed && !followed) setValue(v); });
    return () => { disposed = true; unlisten?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the callers pass module-level functions
  }, []);
  return value;
}

/** Reads once at mount, then follows `team:status`; an odd payload is null. */
export function useTeamView(): TeamLook | null {
  return useReadThenFollow<TeamLook | null>("team:status", null, readTeamView, teamLookOf);
}

async function readTeamResults(): Promise<boolean> {
  try {
    return showsTeamResults(await invoke("team_status_get"));
  } catch {
    return false;
  }
}

/** Whether the window shows the team's meetings; false until Rust answers, and for an odd payload or a refused read. */
export function useTeamResults(): boolean {
  return useReadThenFollow<boolean>("team:status", false, readTeamResults, showsTeamResults);
}

/** The time the team's meetings were last fetched, when the answer holds a whole number; else null. */
export function fetchedAtOf(answer: unknown): number | null {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return null;
  const at = (answer as { fetchedAt?: unknown }).fetchedAt;
  return typeof at === "number" && Number.isSafeInteger(at) ? at : null;
}

async function readFetchedAt(): Promise<number | null> {
  try {
    return fetchedAtOf(await invoke("team_area_get"));
  } catch {
    return null;
  }
}

/** When the team's meetings were last fetched: read once at mount, then follows `team:area`; null if never or odd. */
export function useTeamFetchedAt(): number | null {
  return useReadThenFollow<number | null>("team:area", null, readFetchedAt, fetchedAtOf);
}
