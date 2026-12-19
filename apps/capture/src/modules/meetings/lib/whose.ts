// Whose a meeting is and who shared a colleague's meeting (`colleagueOf`), pure. A colleague's row is never one Arvid writes to: it is read
// only, so the screens ask `fromColleague` before they offer anything that opens or changes a meeting.
import { plainName } from "./folder";

export type Whose = "mine" | "team" | "all";

/** The filter's choices, in its order. */
export const WHOSE: readonly Whose[] = ["mine", "team", "all"];

/** A colleague's meeting: its row says it is not the person's own, or its id is not one plain folder name. */
export function fromColleague(row: { id: string; mine?: boolean }): boolean {
  return row.mine === false || !plainName(row.id);
}

/** Who shared a colleague's meeting: their name (trimmed, or null) and email; null for the person's own and for a row without an email. */
export function colleagueOf(row: { mine?: boolean; recorded_by?: string | null; recorded_by_name?: string | null }): { name: string | null; email: string } | null {
  if (row.mine !== false || !row.recorded_by) return null;
  return { name: row.recorded_by_name?.trim() || null, email: row.recorded_by };
}
