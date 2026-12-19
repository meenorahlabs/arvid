// @vitest-environment jsdom
// Which section Settings opens on. ⌘, opens the section shown last in this run of Arvid (Account the first time); it is
// kept in the shell's memory only, so nothing is written and a fresh Arvid opens Account, and a section that has left
// the list opens Account. A module's openSettings opens the section it names, and the last one when it names none or
// hands in something that is not a section (a click event). The account line and Home's Import open Account, "… needs
// reconnecting" opens Calendar, and a team link opens Team with focus on its entry and no button focused, also while
// Settings is open on another section. Tauri is mocked: each command answers what a test sets, events are kept.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MicIcon } from "lucide-react";

const ipc = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async (cmd: string) => ipc.answers.get(cmd)) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    ipc.handlers.set(name, cb);
    return () => ipc.handlers.delete(name);
  }),
}));

import { invoke } from "@tauri-apps/api/core";
import { Shell } from "@/shell/Shell";
import type { ModuleDefinition } from "@/shell/contract";
import { useShell } from "@/shell/services";

const SIGNED_OUT = { supported: true, configured: true, status: "signedOut", name: null, email: null, reason: null, lastError: null };
const NO_SETUP = { ...SIGNED_OUT, configured: false, direct: true, provider: null, setup: { state: "none", reason: null, destination: null } };
const TEAM_OFF = { state: "off", action: null, account: null, storage: null, line: null, problem: null, newMeetings: null, canDisconnect: false };
const TEAM_NOT_CONNECTED = { ...TEAM_OFF, state: "notConnected", action: "connect" };
const DEAD_CALENDAR = { supported: true, promptEnabled: true, attachAttendees: false, providers: [{ provider: "google", label: "Google Calendar", configured: true, status: "needsReconnect", account: "kari@example.com", reason: "invalid_grant", lastSyncAt: null, lastError: null }] };
const ZERO = "00000000-0000-0000-0000-000000000000";
const LINK = `arvid://connect-team?vendor=azure&account=acmearvidmeetings&container=meetings&tenantId=${ZERO}&clientId=${ZERO}&newMeetings=team`;
const LINK_READ = { text: "{}", preview: { storage: "acmearvidmeetings", newMeetings: "team", otherDirectory: false } };

function ViewB() {
  const { openSettings } = useShell();
  const call = openSettings as (section?: unknown) => void;
  return (
    <>
      <button type="button" onClick={call}>with a click</button>
      <button type="button" onClick={() => call()}>with nothing</button>
      <button type="button" onClick={() => call("nonsense")}>with a word</button>
      <button type="button" onClick={() => call("meetings")}>on Meetings</button>
    </>
  );
}
const b = { id: "b", title: "capture.title", icon: MicIcon, View: ViewB } as unknown as ModuleDefinition;

const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => {}); };
const dialog = () => screen.queryByRole("dialog", { name: "Settings" });
const shown = () => within(dialog()!).getAllByRole("tab").filter((el) => el.getAttribute("aria-selected") === "true").map((el) => el.textContent);
const entry = (name: string) => within(dialog()!).getByRole("tab", { name });
const open = async () => { await act(async () => { ipc.handlers.get("menu:settings")?.({ payload: null }); }); await settle(); };
const pick = async (name: string) => { await act(async () => { fireEvent.click(entry(name)); }); };
const done = async () => { await act(async () => { fireEvent.click(within(dialog()!).getByRole("button", { name: "Done" })); }); await settle(); };
const click = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); await settle(); };
const mount = async (route: "b" | "home" = "b") => {
  render(<Shell modules={[b]} initialRoute={route === "b" ? { module: "b" } : undefined} />);
  await settle();
};

beforeEach(() => { ipc.answers.clear(); ipc.answers.set("login_status_get", SIGNED_OUT); });
afterEach(() => { cleanup(); ipc.handlers.clear(); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); });

describe("which section Settings opens on", () => {
  it("⌘, opens Account the first time, then the section shown last in this run of Arvid", async () => {
    await mount();
    await open();
    expect(shown()).toEqual(["Account"]);
    await pick("Language");
    await done();
    expect(dialog()).toBeNull();
    await open();
    expect(shown()).toEqual(["Language"]);
    expect(document.activeElement).toBe(entry("Language"));
  });

  it("the last section is kept in memory only: nothing is written or asked while sections change, and a fresh Arvid opens Account", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await mount();
    await open();
    setItem.mockClear();
    const asked = vi.mocked(invoke).mock.calls.length;
    await pick("Meetings");
    await pick("Language");
    expect(setItem).not.toHaveBeenCalled();
    expect(vi.mocked(invoke).mock.calls.length).toBe(asked);
    await done();
    cleanup();
    await mount();
    await open();
    expect(shown()).toEqual(["Account"]);
  });

  it("a section that has left the list opens Account: Team after team meetings were turned off", async () => {
    ipc.answers.set("team_status_get", TEAM_NOT_CONNECTED);
    await mount();
    await open();
    await pick("Team");
    await done();
    ipc.answers.set("team_status_get", TEAM_OFF);
    await open();
    expect(shown()).toEqual(["Account"]);
    expect(within(dialog()!).queryByRole("tab", { name: "Team" })).toBeNull();
  });

  it("a module's openSettings opens the last section when it names none, gets a click event or an unknown word, and the section it names otherwise", async () => {
    await mount();
    await open();
    await pick("Language");
    await done();
    for (const how of ["with a click", "with nothing", "with a word"]) {
      await click(how);
      expect(shown(), how).toEqual(["Language"]);
      await done();
    }
    await click("on Meetings");
    expect(shown()).toEqual(["Meetings"]);
    await done();
    await open();
    expect(shown(), "⌘, then opens the section a link showed last").toEqual(["Meetings"]);
  });
});

describe("the links that open Settings", () => {
  it("the account line in the sidebar opens Account, also after another section was shown last", async () => {
    await mount();
    await open();
    await pick("Language");
    await done();
    await click("Not signed in");
    expect(shown()).toEqual(["Account"]);
  });

  it("Calendar needs reconnecting in the sidebar opens Calendar", async () => {
    ipc.answers.set("calendar_status_get", DEAD_CALENDAR);
    await mount();
    await open();
    await pick("Language");
    await done();
    await click("Google Calendar needs reconnecting");
    expect(shown()).toEqual(["Calendar"]);
  });

  it("Home's Import setup files… opens Account", async () => {
    ipc.answers.set("login_status_get", NO_SETUP);
    await mount("home");
    await open();
    await pick("Language");
    await done();
    await act(async () => { fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Import setup files…" })); });
    await settle();
    expect(shown()).toEqual(["Account"]);
  });

  it("a team link opens Settings on Team, with focus on the Team entry and no button focused, also when the team view is read only after Settings opens", async () => {
    ipc.answers.set("team_status_get", TEAM_NOT_CONNECTED);
    ipc.answers.set("team_link_check", LINK_READ);
    ipc.answers.set("team_link_take", LINK);
    await mount();
    expect(dialog()).not.toBeNull();
    expect(shown()).toEqual(["Team"]);
    expect(document.activeElement).toBe(entry("Team"));
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
  });

  it("a team link that arrives while Settings is open on Language switches to Team and moves focus to the Team entry", async () => {
    ipc.answers.set("team_status_get", TEAM_NOT_CONNECTED);
    ipc.answers.set("team_link_check", LINK_READ);
    await mount();
    await open();
    await pick("Language");
    within(screen.getByRole("tabpanel", { name: "Language" })).getByRole("combobox").focus();
    ipc.answers.set("team_link_take", LINK);
    await act(async () => { ipc.handlers.get("team:link")?.({ payload: null }); });
    await settle();
    expect(shown()).toEqual(["Team"]);
    expect(document.activeElement).toBe(entry("Team"));
  });
});
