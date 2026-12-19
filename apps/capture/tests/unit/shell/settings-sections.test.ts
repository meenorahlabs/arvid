// The list of Settings' sections (src/shell/settings/sections.ts): seven ids in one order, each with its word in English
// and Norwegian, and the rule for which of them a person sees. The rule reads only what Settings already has: the
// sign-in, the team view and the calendar view.
import { describe, expect, it } from "vitest";
import { makeT } from "@/shell/i18n";
import type { CalendarView } from "@/shell/calendar/useCalendar";
import type { LoginView } from "@/shell/login/useLogin";
import { SETTINGS_SECTIONS, isSettingsSectionId, shownSections } from "@/shell/settings/sections";
import { ARVID_ACCOUNT, CALENDAR_CONNECTED, OWN_CLOUD, SERVER_LOGIN, TEAM_CONNECTED, TEAM_OFF } from "../../helpers/renderSettings";

const ALWAYS = ["account", "meetings", "assistants", "language"];

describe("the sections of Settings", () => {
  it("are seven, in this order, each with its word in English and Norwegian; the list has its own name", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual(["account", "team", "meetings", "calendar", "assistants", "language", "advanced"]);
    expect(SETTINGS_SECTIONS.map((s) => makeT("en")(s.word))).toEqual(["Account", "Team", "Meetings", "Calendar", "Assistants", "Language", "Advanced"]);
    expect(SETTINGS_SECTIONS.map((s) => makeT("nb")(s.word))).toEqual(["Konto", "Team", "Møter", "Kalender", "Assistenter", "Språk", "Avansert"]);
    expect(makeT("en")("shell.settings.sections")).toBe("Settings sections");
    expect(makeT("nb")("shell.settings.sections")).toBe("Deler av innstillingene");
  });

  it("puts the team part directly after Account in the list, and Advanced last", () => {
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    expect(ids.indexOf("account")).toBe(0);
    expect(ids.indexOf("team")).toBe(ids.indexOf("account") + 1);
    expect(ids.at(-1)).toBe("advanced");
  });

  it("isSettingsSectionId takes the seven ids and nothing else: never a click event, another word or case, a number or nothing", () => {
    for (const s of SETTINGS_SECTIONS) expect(isSettingsSectionId(s.id), s.id).toBe(true);
    const click = { type: "click", target: {}, preventDefault: () => {} };
    for (const v of [undefined, null, "", "Meetings", "settings", "team ", 3, {}, click, { id: "meetings" }]) {
      expect(isSettingsSectionId(v), JSON.stringify(v) ?? String(v)).toBe(false);
    }
  });

  it("Account, Meetings, Assistants and Language are always listed", () => {
    expect(shownSections({ login: null, team: null, calendar: null })).toEqual(ALWAYS);
  });

  it("Team only once its view is read and team meetings are not off", () => {
    expect(shownSections({ login: null, team: TEAM_OFF, calendar: null })).toEqual(ALWAYS);
    for (const state of ["notConnected", "connected", "lost"] as const) {
      expect(shownSections({ login: null, team: { ...TEAM_CONNECTED, state }, calendar: null }), state).toEqual(["account", "team", "meetings", "assistants", "language"]);
    }
  });

  it("Calendar only once its view is read and this computer has the calendar, connected or not", () => {
    expect(shownSections({ login: null, team: null, calendar: { ...CALENDAR_CONNECTED, supported: false } })).toEqual(ALWAYS);
    expect(shownSections({ login: null, team: null, calendar: CALENDAR_CONNECTED })).toEqual(["account", "meetings", "calendar", "assistants", "language"]);
    const none: CalendarView = { ...CALENDAR_CONNECTED, providers: [] };
    expect(shownSections({ login: null, team: null, calendar: none })).toContain("calendar");
  });

  it("Advanced only once the sign-in is read and it is not an Arvid account: no setup, a broken one, an own cloud and the team build", () => {
    const listed = (login: LoginView | null) => shownSections({ login, team: null, calendar: null }).includes("advanced");
    expect(listed(null), "while the sign-in is first read").toBe(false);
    expect(listed(ARVID_ACCOUNT), "an Arvid account").toBe(false);
    const others: LoginView[] = [
      OWN_CLOUD,
      SERVER_LOGIN,
      { ...OWN_CLOUD, setup: { state: "none", reason: null, destination: null } },
      { ...OWN_CLOUD, setup: { state: "invalid", reason: "ai.json: bad", destination: null } },
      { ...ARVID_ACCOUNT, direct: undefined },
      { ...ARVID_ACCOUNT, direct: false },
    ];
    for (const login of others) expect(listed(login), JSON.stringify(login.setup)).toBe(true);
    expect(shownSections({ login: OWN_CLOUD, team: TEAM_CONNECTED, calendar: CALENDAR_CONNECTED })).toEqual(SETTINGS_SECTIONS.map((s) => s.id));
  });
});
