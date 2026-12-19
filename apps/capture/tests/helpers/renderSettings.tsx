// Settings drawn on its own, as Shell draws it. `settingsProps()` is a dialog's props with no part read yet (every view
// null, the callbacks spies, the words in English); `everyPart()` adds made-up data for every part: an own cloud that is
// signed out, team storage connected, detection on a Mac with two apps muted, a connected calendar, the assistants' Copy
// lines, the meetings folder and the language. `renderSettings(section, over)` draws the dialog asked for that section.
// `tab(name)` is the list's entry by its name, `shownPanel()` the one panel on screen, `panelOf(id)` a section's panel
// whether shown or hidden, and `inPanel(el)` the id of the section whose panel holds an element.
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import { vi } from "vitest";
import type { SettingsSectionId } from "@/shell/contract";
import { makeT } from "@/shell/i18n";
import { SettingsModal } from "@/shell/settings/SettingsModal";
import type { CalendarView } from "@/shell/calendar/useCalendar";
import type { LoginView, SetupDestination } from "@/shell/login/useLogin";
import type { Team, TeamView } from "@/shell/team/useTeam";

export type SettingsProps = ComponentProps<typeof SettingsModal>;

export function settingsProps(over: Partial<SettingsProps> = {}): SettingsProps {
  return {
    serverUrl: "https://gw.example", token: "tok-abc", gatewayLocked: false, t: makeT("en"),
    onServerUrl: vi.fn(), onToken: vi.fn(), onClose: vi.fn(),
    detect: null, onDetect: vi.fn(), onUnmute: vi.fn(),
    calendar: null, onCalendarConnect: vi.fn(), onCalendarCancel: vi.fn(), onCalendarDisconnect: vi.fn(), onCalendar: vi.fn(),
    login: null, onLoginSignIn: vi.fn(), onLoginCancel: vi.fn(), onLoginSignOut: vi.fn(),
    ...over,
  };
}

const ownDestination: SetupDestination = { vendor: "google", host: null, region: "europe-north1", project: "acme-ai", provider: "google", domain: "acme.com", tenantId: null };
const arvidDestination: SetupDestination = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null };
/** The full build's sign-in: not Direct mode, signed out. Advanced is listed. */
export const SERVER_LOGIN: LoginView = { supported: true, configured: true, status: "signedOut", name: null, email: null, reason: null, lastError: null };
/** Open Arvid with a company's own cloud, signed out. Advanced is listed. */
export const OWN_CLOUD: LoginView = { ...SERVER_LOGIN, direct: true, provider: "google", setup: { state: "ready", reason: null, destination: ownDestination } };
/** Open Arvid with an Arvid account. Advanced is not listed. */
export const ARVID_ACCOUNT: LoginView = { ...SERVER_LOGIN, configured: false, status: "unavailable", direct: true, provider: null, setup: { state: "account", reason: null, destination: arvidDestination } };

export const TEAM_OFF: TeamView = { state: "off", action: null, account: null, storage: null, line: null, problem: null, newMeetings: null, canDisconnect: false };
export const TEAM_CONNECTED: TeamView = { ...TEAM_OFF, state: "connected", account: "kari@example.com", storage: "acmearvidmeetings", newMeetings: "team", canDisconnect: true };
export function team(view: TeamView | null, over: Partial<Team> = {}): Team {
  const preview = { storage: "acmearvidmeetings", newMeetings: "team" as const, otherDirectory: false };
  return {
    view, area: null, arrived: null,
    check: vi.fn(async () => preview), checkLink: vi.fn(async () => ({ text: "{}", preview })),
    save: vi.fn(async () => {}), copyLink: vi.fn(async () => true), clearArrived: vi.fn(),
    signIn: vi.fn(async () => {}), cancel: vi.fn(), disconnect: vi.fn(async () => ({ waiting: null, done: true })),
    ...over,
  };
}

export const DETECT_MAC = { supported: true, enabled: true, askOtherApps: true, muted: [{ key: "com.google.Chrome", name: "Chrome" }, { key: "com.hnc.Discord", name: "Discord" }] };
export const CALENDAR_CONNECTED: CalendarView = {
  supported: true, promptEnabled: true, attachAttendees: false,
  providers: [{ provider: "google", label: "Google Calendar", configured: true, status: "connected", account: "kari@example.com", reason: null, lastSyncAt: null, lastError: null }],
};

export function everyPart(over: Partial<SettingsProps> = {}): Partial<SettingsProps> {
  return {
    login: OWN_CLOUD,
    team: team(TEAM_CONNECTED),
    detect: DETECT_MAC,
    calendar: CALENDAR_CONNECTED,
    meetingsFolder: { text: "~/Documents/Arvid", open: vi.fn() },
    assistants: { view: { claude: "claude plugin install arvid", codex: "codex plugin install arvid", copy_needed: true }, copy: vi.fn(async () => true), openHelp: vi.fn() },
    language: { choice: "auto", onChange: vi.fn() },
    ...over,
  };
}

export function renderSettings(section: SettingsSectionId, over: Partial<SettingsProps> = {}) {
  return render(<SettingsModal {...settingsProps({ section, ...over })} />);
}

export const tab = (name: string | RegExp) => screen.getByRole("tab", { name });
export const shownPanel = () => screen.getByRole("tabpanel");
export function panelOf(id: SettingsSectionId): HTMLElement {
  const panel = document.getElementById(`settings-panel-${id}`);
  if (panel === null) throw new Error(`no panel for ${id}`);
  return panel;
}
export const inPanel = (el: Element) => el.closest('[role="tabpanel"]')?.id.replace(/^settings-panel-/, "") ?? null;
