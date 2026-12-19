// The sections of Settings: seven ids in one order, each with its word, and the rule for which of them a person sees.
// The rule reads only what Settings already has: the sign-in, the team view and the calendar view. Types only are
// imported, so nothing here reads storage, calls the app or logs.
import type { SettingsSectionId } from "../contract";
import type { MessageKey } from "../i18n";
import type { CalendarView } from "../calendar/useCalendar";
import type { LoginView } from "../login/useLogin";
import type { TeamView } from "../team/useTeam";

export const SETTINGS_SECTIONS: readonly { id: SettingsSectionId; word: MessageKey }[] = [
  { id: "account", word: "shell.settings.section.account" },
  { id: "team", word: "shell.settings.section.team" },
  { id: "meetings", word: "shell.settings.section.meetings" },
  { id: "calendar", word: "shell.settings.section.calendar" },
  { id: "assistants", word: "shell.settings.section.assistants" },
  { id: "language", word: "shell.settings.section.language" },
  { id: "advanced", word: "shell.settings.section.advanced" },
];

export function isSettingsSectionId(value: unknown): value is SettingsSectionId {
  return typeof value === "string" && SETTINGS_SECTIONS.some((s) => s.id === value);
}

/** The sections a person sees, in the table's order. Advanced waits for the sign-in and is not for an Arvid account. */
export function shownSections(facts: { login: LoginView | null; team: TeamView | null; calendar: CalendarView | null }): SettingsSectionId[] {
  const { login, team, calendar } = facts;
  const listed: Record<SettingsSectionId, boolean> = {
    account: true,
    team: team !== null && team.state !== "off",
    meetings: true,
    calendar: calendar !== null && calendar.supported,
    assistants: true,
    language: true,
    advanced: login !== null && !(login.direct === true && login.setup?.state === "account"),
  };
  return SETTINGS_SECTIONS.filter((s) => listed[s.id]).map((s) => s.id);
}
