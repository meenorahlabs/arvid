// The Meetings screen's one call that asks Rust to fetch the team's meetings: a refused or failed call is swallowed.
import { invoke } from "@tauri-apps/api/core";

export function fetchForMeetings(): void {
  try {
    invoke("team_fetch", { why: "meetings" }).catch(() => {});
  } catch {
    // Nothing to do: the list is read from what the computer already holds.
  }
}
