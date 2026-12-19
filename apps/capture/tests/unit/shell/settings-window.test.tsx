// @vitest-environment jsdom
// Settings as one window with a list on the left and one section on the right. The list is a vertical set of tabs: Up
// and Down move and show at once, Home and End, wrapping round, only the shown entry in the Tab order. The right side
// is the shown entry's panel. Every section's parts are mounted when Settings opens and stay mounted while the person
// moves between sections; a section that is not listed shows Account; focus is on the shown entry whenever the shown
// section changes. Each part sits in exactly one section. Drawn with tests/helpers/renderSettings.tsx; no Tauri call.
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { SettingsSectionId } from "@/shell/contract";
import { makeT } from "@/shell/i18n";
import { SettingsModal } from "@/shell/settings/SettingsModal";
import {
  ARVID_ACCOUNT, CALENDAR_CONNECTED, DETECT_MAC, OWN_CLOUD, TEAM_CONNECTED, TEAM_OFF,
  everyPart, inPanel, panelOf, renderSettings, settingsProps, shownPanel, tab, team,
} from "../../helpers/renderSettings";

afterEach(() => { cleanup(); });

const ALL: SettingsSectionId[] = ["account", "team", "meetings", "calendar", "assistants", "language", "advanced"];
const NAMES = ["Account", "Team", "Meetings", "Calendar", "Assistants", "Language", "Advanced"];
const tabs = () => screen.getAllByRole("tab");
const shownNames = () => tabs().filter((el) => el.getAttribute("aria-selected") === "true").map((el) => el.textContent);

describe("the list", () => {
  it("is a vertical tablist named Settings sections, one tab per listed section, each controlling its panel, which its tab names", () => {
    renderSettings("account", everyPart());
    const list = screen.getByRole("tablist", { name: "Settings sections" });
    expect(list.getAttribute("aria-orientation")).toBe("vertical");
    expect(within(list).getAllByRole("tab").map((el) => el.textContent)).toEqual(NAMES);
    for (const id of ALL) {
      const entry = document.getElementById(`settings-tab-${id}`);
      expect(entry?.getAttribute("role"), id).toBe("tab");
      expect(entry?.getAttribute("aria-controls"), id).toBe(`settings-panel-${id}`);
      expect(panelOf(id).getAttribute("role"), id).toBe("tabpanel");
      expect(panelOf(id).getAttribute("aria-labelledby"), id).toBe(`settings-tab-${id}`);
    }
  });

  it("shows only the asked section's panel, headed by its name; the other panels are hidden, not removed", () => {
    renderSettings("calendar", everyPart());
    expect(shownNames()).toEqual(["Calendar"]);
    expect(shownPanel()).toBe(panelOf("calendar"));
    expect(within(shownPanel()).getByRole("heading", { name: "Calendar" })).toBeTruthy();
    for (const id of ALL) expect(panelOf(id).hidden, id).toBe(id !== "calendar");
  });

  it("Down and Up show the next and the previous section at once and move focus there, wrapping round; Home and End go to the first and the last; each move tells onSection", () => {
    const onSection = vi.fn();
    renderSettings("account", everyPart({ onSection }));
    const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
    const at = () => [document.activeElement?.textContent, shownPanel().id, shownNames()];
    press("ArrowDown");
    expect(at()).toEqual(["Team", "settings-panel-team", ["Team"]]);
    press("ArrowDown");
    press("ArrowDown");
    expect(at()).toEqual(["Calendar", "settings-panel-calendar", ["Calendar"]]);
    press("End");
    expect(at()).toEqual(["Advanced", "settings-panel-advanced", ["Advanced"]]);
    press("ArrowDown");
    expect(at()).toEqual(["Account", "settings-panel-account", ["Account"]]);
    press("ArrowUp");
    expect(at()).toEqual(["Advanced", "settings-panel-advanced", ["Advanced"]]);
    press("Home");
    expect(at()).toEqual(["Account", "settings-panel-account", ["Account"]]);
    expect(onSection.mock.calls.map((c) => c[0])).toEqual(["team", "meetings", "calendar", "advanced", "account", "advanced", "account"]);
  });

  it("only the shown entry is in the Tab order, and a click on another entry shows it and tells onSection", () => {
    const onSection = vi.fn();
    renderSettings("meetings", everyPart({ onSection }));
    expect(tabs().map((el) => el.tabIndex)).toEqual([-1, -1, 0, -1, -1, -1, -1]);
    fireEvent.click(tab("Language"));
    expect(shownNames()).toEqual(["Language"]);
    expect(shownPanel()).toBe(panelOf("language"));
    expect(tabs().map((el) => el.tabIndex)).toEqual([-1, -1, -1, -1, -1, 0, -1]);
    expect(onSection).toHaveBeenCalledWith("language");
  });

  it("Tab from the shown entry reaches the panel, then the panel's first control; Done comes before the list", () => {
    renderSettings("language", everyPart());
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    const order = Array.from(dialog.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], [tabindex]"))
      .filter((el) => el.tabIndex >= 0 && el.closest("[hidden]") === null && !(el as HTMLButtonElement).disabled);
    const want = [screen.getByRole("button", { name: "Done" }), tab("Language"), panelOf("language"), within(panelOf("language")).getByRole("combobox")];
    expect(want.map((el) => order.indexOf(el))).toEqual([0, 1, 2, 3]);
  });
});

describe("the parts in their sections", () => {
  it("each part sits in exactly one section: the sign-in, the team part, detection, the modules' parts and the folder, the calendar, the plugin part, the language, the gateway and token", () => {
    renderSettings("account", everyPart({ sections: { meetings: <p>A module's section</p> } }));
    const where: Array<[string, SettingsSectionId]> = [
      ["Sign in with Google", "account"],
      ["Connected as kari@example.com to acmearvidmeetings", "team"],
      ["Discord", "meetings"],
      ["A module's section", "meetings"],
      ["Meetings are saved in: ~/Documents/Arvid", "meetings"],
      ["Google Calendar", "calendar"],
      ["Use your meetings in Claude and Codex", "assistants"],
      ["Same as the computer", "language"],
      ["Gateway", "advanced"],
      ["Token", "advanced"],
    ];
    for (const [text, id] of where) {
      const found = screen.getAllByText(text);
      expect(found, text).toHaveLength(1);
      expect(inPanel(found[0]), text).toBe(id);
    }
  });

  it("every section's parts are mounted when Settings opens and stay mounted while the person moves between sections: a part reads once and keeps its own state", () => {
    const reads = vi.fn();
    function Part() {
      const [pressed, setPressed] = useState(0);
      useEffect(() => { reads(); }, []);
      return <button type="button" onClick={() => setPressed((n) => n + 1)}>{`Pressed ${pressed}`}</button>;
    }
    renderSettings("account", everyPart({ sections: { meetings: <Part /> } }));
    expect(reads).toHaveBeenCalledTimes(1);
    fireEvent.click(tab("Meetings"));
    fireEvent.click(screen.getByRole("button", { name: "Pressed 0" }));
    for (const name of ["Language", "Account", "Advanced", "Meetings"]) fireEvent.click(tab(name));
    expect(screen.getByRole("button", { name: "Pressed 1" })).toBeTruthy();
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("the panel's heading is the section's name and no part repeats it: no title Account, Team meetings or Calendar of a part's own", () => {
    renderSettings("account", everyPart());
    for (const id of ALL) expect(panelOf(id).firstElementChild?.tagName, id).toMatch(/^H[1-6]$/);
    expect(within(panelOf("account")).getAllByText("Account").map((el) => el.tagName)).toEqual([panelOf("account").firstElementChild?.tagName]);
    expect(within(panelOf("team")).queryByText("Team meetings")).toBeNull();
    expect(within(panelOf("calendar")).getAllByText("Calendar").map((el) => el.tagName)).toEqual([panelOf("calendar").firstElementChild?.tagName]);
  });

  it("Language keeps its label for a screen reader, hidden from sight", () => {
    renderSettings("language", everyPart());
    const select = within(shownPanel()).getByRole("combobox", { name: "Language" });
    const label = document.querySelector(`label[for="${select.id}"]`);
    expect(label?.className.split(/\s+/)).toContain("sr-only");
  });
});

describe("which sections are listed, and which one shows", () => {
  it("on a computer without detection or the calendar (Windows) there is no Calendar entry and no detection row; Meetings keeps the modules' parts and the folder", () => {
    renderSettings("meetings", everyPart({
      detect: { ...DETECT_MAC, supported: false },
      calendar: { ...CALENDAR_CONNECTED, supported: false },
      sections: { meetings: <p>A module's section</p> },
    }));
    expect(tabs().map((el) => el.textContent)).toEqual(["Account", "Team", "Meetings", "Assistants", "Language", "Advanced"]);
    expect(document.getElementById("settings-panel-calendar")).toBeNull();
    expect(screen.queryByText("Google Calendar")).toBeNull();
    const meetings = shownPanel();
    expect(within(meetings).queryByRole("switch")).toBeNull();
    expect(within(meetings).queryByText("Meeting detection")).toBeNull();
    expect(screen.queryByText("Not available on this computer.")).toBeNull();
    expect(within(meetings).getByText("A module's section")).toBeTruthy();
    expect(within(meetings).getByText("Meetings are saved in: ~/Documents/Arvid")).toBeTruthy();
  });

  it("Advanced is not listed while the sign-in is first read, nor for an Arvid account; it comes once another sign-in is read, and the shown section stays", () => {
    const p = settingsProps({ ...everyPart(), login: null });
    const { rerender } = render(<SettingsModal {...p} />);
    expect(screen.queryByRole("tab", { name: "Advanced" })).toBeNull();
    expect(screen.queryByLabelText(/gateway/i)).toBeNull();
    rerender(<SettingsModal {...p} login={ARVID_ACCOUNT} />);
    expect(screen.queryByRole("tab", { name: "Advanced" })).toBeNull();
    expect(screen.queryByLabelText(/gateway/i)).toBeNull();
    rerender(<SettingsModal {...p} login={OWN_CLOUD} />);
    expect(tab("Advanced")).toBeTruthy();
    expect(shownNames()).toEqual(["Account"]);
    expect(screen.getByLabelText(/gateway/i)).toBeTruthy();
  });

  it("a section asked for that is not listed shows Account: Team while team meetings are off or not given, Advanced for an Arvid account, Calendar on Windows", () => {
    const cases: Array<[SettingsSectionId, Partial<Parameters<typeof settingsProps>[0]>]> = [
      ["team", { team: team(TEAM_OFF) }],
      ["team", { team: undefined }],
      ["advanced", { login: ARVID_ACCOUNT }],
      ["calendar", { calendar: { ...CALENDAR_CONNECTED, supported: false } }],
    ];
    for (const [asked, over] of cases) {
      renderSettings(asked, everyPart(over));
      expect(shownNames(), asked).toEqual(["Account"]);
      expect(shownPanel(), asked).toBe(panelOf("account"));
      expect(document.activeElement, asked).toBe(tab("Account"));
      cleanup();
    }
  });

  it("Settings asked for Team before the team view is read shows Account, then Team with focus on its entry once the view comes", () => {
    const p = settingsProps({ ...everyPart(), section: "team", team: team(null) });
    const { rerender } = render(<SettingsModal {...p} />);
    expect(shownNames()).toEqual(["Account"]);
    rerender(<SettingsModal {...p} team={team(TEAM_CONNECTED)} />);
    expect(shownNames()).toEqual(["Team"]);
    expect(shownPanel()).toBe(panelOf("team"));
    expect(document.activeElement).toBe(tab("Team"));
  });

  it("a new section asked for while Settings is open shows it and moves focus to its entry, also from a field in another section; the same section asked again moves nothing", () => {
    const p = settingsProps({ ...everyPart(), section: "language" });
    const { rerender } = render(<SettingsModal {...p} />);
    within(shownPanel()).getByRole("combobox").focus();
    rerender(<SettingsModal {...p} section="team" />);
    expect(shownNames()).toEqual(["Team"]);
    expect(document.activeElement).toBe(tab("Team"));
    fireEvent.click(tab("Advanced"));
    const token = screen.getByLabelText(/token/i);
    token.focus();
    rerender(<SettingsModal {...p} section="team" />);
    expect(shownNames()).toEqual(["Advanced"]);
    expect(document.activeElement).toBe(token);
  });
});

describe("in Norwegian", () => {
  it("the window, the list's name, its words and the headings are Norwegian", () => {
    renderSettings("meetings", everyPart({ t: makeT("nb") }));
    expect(screen.getByRole("dialog", { name: "Innstillinger" })).toBeTruthy();
    const list = screen.getByRole("tablist", { name: "Deler av innstillingene" });
    expect(within(list).getAllByRole("tab").map((el) => el.textContent)).toEqual(["Konto", "Team", "Møter", "Kalender", "Assistenter", "Språk", "Avansert"]);
    expect(within(shownPanel()).getByRole("heading", { name: "Møter" })).toBeTruthy();
  });
});
