// @vitest-environment jsdom
import { Fragment, StrictMode } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { makeT } from "@/shell/i18n";
import { QuitModal } from "@/shell/quit/QuitModal";
import { SettingsModal } from "@/shell/settings/SettingsModal";
import type { LoginView, SetupDestination } from "@/shell/login/useLogin";
import type { ArvidConnect } from "@/shell/login/useArvidConnect";
import { ARVID_ACCOUNT, SERVER_LOGIN, everyPart, panelOf, settingsProps, shownPanel, tab } from "../../helpers/renderSettings";

// Gateway and Token are in Advanced, which is listed once the sign-in is read and is not an Arvid account; the team
// build's sign-in is the plain case.
const props = () => settingsProps({ section: "advanced", login: SERVER_LOGIN });

// This suite has NO jest-dom setup — `@testing-library/jest-dom` is a
// dependency but nothing registers it (vitest.config.ts declares no
// setupFiles, and no existing test imports it), so `toHaveValue` and friends
// are not available. Assert on the DOM node, as the rest of the suite does.
const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

describe("SettingsModal", () => {
  it("renders the current server and token", () => {
    render(<SettingsModal {...props()} />);
    expect(field(/gateway/i).value).toBe("https://gw.example");
    expect(field(/token/i).value).toBe("tok-abc");
  });

  it("keeps the token masked", () => {
    render(<SettingsModal {...props()} />);
    expect(field(/token/i).type).toBe("password");
  });

  it("reports edits upward rather than holding its own copy", () => {
    const p = props();
    render(<SettingsModal {...p} />);
    fireEvent.change(field(/gateway/i), { target: { value: "https://new.example" } });
    expect(p.onServerUrl).toHaveBeenCalledWith("https://new.example");
    fireEvent.change(field(/token/i), { target: { value: "tok-new" } });
    expect(p.onToken).toHaveBeenCalledWith("tok-new");
  });

  // The test above proves edits are REPORTED upward, which kills draft-then-commit.
  // It does not kill the likelier regression: a local useState copy whose onChange
  // calls the callback too — that passes every other test here while the field
  // quietly stops tracking App. This one fails on it. (countdown-modal.test.tsx
  // uses the same rerender idiom for the same reason.)
  it("follows its props rather than keeping its own copy", () => {
    const p = props();
    const { rerender } = render(<SettingsModal {...p} />);
    rerender(<SettingsModal {...p} serverUrl="https://forced.example" token="tok-forced" />);
    expect(field(/gateway/i).value).toBe("https://forced.example");
    expect(field(/token/i).value).toBe("tok-forced");   // both fields, not just one
  });

  // The hazard MEE-126 creates: ⌘, works during a meeting, where the setup bar's
  // inputs were previously unreachable. Editing the gateway there re-keys the SSE
  // effect and kills the live captions silently.
  it("locks the gateway while a meeting is running, and leaves the token editable", () => {
    render(<SettingsModal {...props()} gatewayLocked />);
    expect(field(/gateway/i).disabled).toBe(true);
    expect(field(/token/i).disabled).toBe(false);
    expect(screen.queryByText(/locked while a meeting is running/i)).not.toBeNull();
  });

  it("leaves the gateway editable when no meeting is running", () => {
    render(<SettingsModal {...props()} />);
    expect(field(/gateway/i).disabled).toBe(false);
    expect(screen.queryByText(/locked while a meeting is running/i)).toBeNull();
  });

  // The guard behind `disabled`. fireEvent.change reaches onChange even on a
  // disabled input (React only gates mouse events on `disabled`), so without
  // this check a scripted edit would still update App state through a field the
  // UI says is locked — and re-key the live caption stream.
  it("does not report a gateway edit while locked, but still reports the token", () => {
    const p = props();
    render(<SettingsModal {...p} gatewayLocked />);
    fireEvent.change(field(/gateway/i), { target: { value: "https://nope.example" } });
    expect(p.onServerUrl).not.toHaveBeenCalled();
    fireEvent.change(field(/token/i), { target: { value: "tok-still-editable" } });
    expect(p.onToken).toHaveBeenCalledWith("tok-still-editable");
  });

  it("closes on Escape, on Done and on a backdrop click, but not on a click inside the dialog or on an entry of its list", () => {
    const p = props();
    render(<SettingsModal {...p} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(p.onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("dialog"));
    fireEvent.click(tab("Account"));
    expect(p.onClose).toHaveBeenCalledTimes(1);   // still 1 — the clicks stopped inside

    fireEvent.click(screen.getByTestId("settings-backdrop"));
    expect(p.onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(p.onClose).toHaveBeenCalledTimes(3);
  });

  it("shows the detection switch in Meetings with its words, one switch and no title, the muted list under it, and reports edits upward", () => {
    const p = settingsProps({ section: "meetings", detect: { supported: true, enabled: true, askOtherApps: true, muted: [{ key: "com.google.Chrome", name: "Chrome" }] } });
    render(<SettingsModal {...p} />);
    const meetings = shownPanel();
    expect(meetings).toBe(panelOf("meetings"));
    const enabled = within(meetings).getByRole("switch", { name: "Ask to start a meeting in Arvid when an app turns on the microphone" });
    expect(within(meetings).getAllByRole("switch")).toEqual([enabled]);
    expect(enabled.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(enabled);
    expect(p.onDetect).toHaveBeenCalledTimes(1);
    expect(p.onDetect).toHaveBeenCalledWith({ enabled: false });
    expect(within(meetings).queryByText(/meeting detection/i)).toBeNull();
    expect(within(meetings).getByText("Arvid does not ask for:")).toBeTruthy();
    expect(within(meetings).getByText("Chrome")).toBeTruthy();
    fireEvent.click(within(meetings).getByRole("button", { name: /ask again/i }));
    expect(p.onUnmute).toHaveBeenCalledWith("com.google.Chrome");
  });

  it("under the switch, Ask for: Every app or Only calls, with Every app chosen by default, between the switch and the muted list", () => {
    const p = settingsProps({ section: "meetings", detect: { supported: true, enabled: true, askOtherApps: true, muted: [{ key: "com.google.Chrome", name: "Chrome" }] } });
    render(<SettingsModal {...p} />);
    const meetings = shownPanel();
    const group = within(meetings).getByRole("radiogroup", { name: "Ask for:" });
    expect(within(meetings).getAllByRole("radiogroup")).toEqual([group]);
    const every = within(group).getByRole("radio", { name: "Every app" }) as HTMLInputElement;
    const calls = within(group).getByRole("radio", { name: "Only calls: Teams, Zoom, browsers and Claude" }) as HTMLInputElement;
    expect(within(group).getAllByRole("radio")).toEqual([every, calls]);
    expect([every.checked, calls.checked]).toEqual([true, false]);
    const sw = within(meetings).getByRole("switch", { name: "Ask to start a meeting in Arvid when an app turns on the microphone" });
    const mutedLine = within(meetings).getByText("Arvid does not ask for:");
    expect(sw.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(group.compareDocumentPosition(mutedLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(calls);
    expect(p.onDetect).toHaveBeenCalledTimes(1);
    expect(p.onDetect).toHaveBeenCalledWith({ askOtherApps: false });
  });

  it("a stored Only calls shows Only calls chosen, and choosing Every app sends it alone", () => {
    const p = settingsProps({ section: "meetings", detect: { supported: true, enabled: true, askOtherApps: false, muted: [] } });
    render(<SettingsModal {...p} />);
    const group = within(shownPanel()).getByRole("radiogroup", { name: "Ask for:" });
    const every = within(group).getByRole("radio", { name: "Every app" }) as HTMLInputElement;
    const calls = within(group).getByRole("radio", { name: "Only calls: Teams, Zoom, browsers and Claude" }) as HTMLInputElement;
    expect([every.checked, calls.checked]).toEqual([false, true]);
    fireEvent.click(every);
    expect(p.onDetect).toHaveBeenCalledTimes(1);
    expect(p.onDetect).toHaveBeenCalledWith({ askOtherApps: true });
  });

  it("while the switch is off the choice is hidden and the muted list stays", () => {
    render(<SettingsModal {...settingsProps({ section: "meetings", detect: { supported: true, enabled: false, askOtherApps: false, muted: [{ key: "com.hnc.Discord", name: "Discord" }] } })} />);
    const meetings = shownPanel();
    expect(within(meetings).getByRole("switch").getAttribute("aria-checked")).toBe("false");
    expect(within(meetings).queryByRole("radiogroup")).toBeNull();
    expect(within(meetings).queryByRole("radio")).toBeNull();
    expect(within(meetings).queryByText("Ask for:")).toBeNull();
    expect(within(meetings).getByText("Arvid does not ask for:")).toBeTruthy();
    expect(within(meetings).getByText("Discord")).toBeTruthy();
  });

  it("in Norwegian the switch and the muted list's line say it in plain words", () => {
    render(<SettingsModal {...settingsProps({ section: "meetings", t: makeT("nb"), detect: { supported: true, enabled: false, askOtherApps: true, muted: [{ key: "com.hnc.Discord", name: "Discord" }] } })} />);
    const meetings = shownPanel();
    const sw = within(meetings).getByRole("switch", { name: "Spør om å starte et møte i Arvid når en app slår på mikrofonen" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(within(meetings).getAllByRole("switch")).toEqual([sw]);
    expect(within(meetings).getByText("Arvid spør ikke for:")).toBeTruthy();
    expect(within(meetings).getByRole("button", { name: "Spør igjen" })).toBeTruthy();
    expect(within(meetings).queryByText(/oppdage møter/i)).toBeNull();
  });

  it("in Norwegian the choice says Spør for: Alle apper or Bare samtaler", () => {
    render(<SettingsModal {...settingsProps({ section: "meetings", t: makeT("nb"), detect: { supported: true, enabled: true, askOtherApps: true, muted: [] } })} />);
    const group = within(shownPanel()).getByRole("radiogroup", { name: "Spør for:" });
    expect(within(group).getAllByRole("radio")).toEqual([
      within(group).getByRole("radio", { name: "Alle apper" }),
      within(group).getByRole("radio", { name: "Bare samtaler: Teams, Zoom, nettlesere og Claude" }),
    ]);
    expect((within(group).getByRole("radio", { name: "Alle apper" }) as HTMLInputElement).checked).toBe(true);
  });

  it("on a computer without detection, Meetings has no detection row at all and says nothing about it", () => {
    render(<SettingsModal {...settingsProps({ section: "meetings", detect: { supported: false, enabled: false, askOtherApps: false, muted: [] } })} />);
    expect(shownPanel()).toBe(panelOf("meetings"));
    expect(within(shownPanel()).queryByRole("switch")).toBeNull();
    expect(within(shownPanel()).queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/meeting detection/i)).toBeNull();
    expect(screen.queryByText(/not available on this computer/i)).toBeNull();
  });

  it("renders no detection part at all while the view is still loading (null)", () => {
    render(<SettingsModal {...settingsProps({ section: "meetings", detect: null })} />);
    expect(screen.queryByText(/meeting detection/i)).toBeNull();
    expect(screen.queryByRole("switch", { name: /microphone/i })).toBeNull();
    expect(screen.queryByText("Arvid does not ask for:")).toBeNull();
  });
});

const googleDest: SetupDestination = { vendor: "google", host: null, region: "europe-north1", project: "acme-ai", provider: "google", domain: "acme.com", tenantId: null };
const connectRow = (): ArvidConnect => ({ view: { site: "account.example.test", connected: false, connecting: false }, connecting: false, pending: false, error: null, connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn() });
const INTRO = /where meetings are transcribed and synced/i;

describe("SettingsModal with an Arvid account", () => {
  it("lists no Advanced, so no gateway, token or the sentence about them, and Account shows the Connect row", () => {
    render(<SettingsModal {...settingsProps({ login: ARVID_ACCOUNT, arvidConnect: connectRow() })} />);
    expect(screen.queryByRole("tab", { name: "Advanced" })).toBeNull();
    expect(screen.queryByLabelText(/gateway/i)).toBeNull();
    expect(screen.queryByLabelText(/token/i)).toBeNull();
    expect(screen.queryByText(INTRO)).toBeNull();
    expect(within(shownPanel()).getByText("Arvid account at example.test")).toBeTruthy();
    expect(within(shownPanel()).getByRole("button", { name: "Connect to Arvid account" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("shows no gateway lock line while a meeting runs on the account", () => {
    render(<SettingsModal {...settingsProps({ login: ARVID_ACCOUNT, arvidConnect: connectRow(), gatewayLocked: true })} />);
    expect(screen.queryByText(/locked while a meeting is running/i)).toBeNull();
  });

  it("keeps the fields as they are for open Arvid without an account (no setup, a broken one, its own cloud), in Advanced", () => {
    const setups: LoginView["setup"][] = [
      { state: "none", reason: null, destination: null },
      { state: "invalid", reason: "ai.json: bad", destination: null },
      { state: "ready", reason: null, destination: googleDest },
    ];
    for (const setup of setups) {
      const { unmount } = render(<SettingsModal {...settingsProps({ section: "advanced", login: { ...ARVID_ACCOUNT, configured: true, status: "signedOut", setup }, arvidConnect: connectRow() })} />);
      expect(shownPanel()).toBe(panelOf("advanced"));
      expect(field(/gateway/i).value).toBe("https://gw.example");
      expect(field(/token/i).value).toBe("tok-abc");
      expect(screen.queryByText(INTRO)).not.toBeNull();
      unmount();
    }
  });

  it("keeps the fields in the team build, whatever a view that is not Direct says; while the sign-in is not read yet, Advanced is not listed", () => {
    const views: LoginView[] = [{ ...ARVID_ACCOUNT, direct: undefined, setup: null }, { ...ARVID_ACCOUNT, direct: false }];
    for (const login of views) {
      const { unmount } = render(<SettingsModal {...settingsProps({ section: "advanced", login })} />);
      expect(shownPanel()).toBe(panelOf("advanced"));
      expect(field(/gateway/i).value).toBe("https://gw.example");
      expect(field(/token/i).value).toBe("tok-abc");
      expect(screen.queryByText(INTRO)).not.toBeNull();
      unmount();
    }
    render(<SettingsModal {...settingsProps({ section: "advanced", login: null })} />);
    expect(screen.queryByRole("tab", { name: "Advanced" })).toBeNull();
    expect(screen.queryByLabelText(/gateway/i)).toBeNull();
  });
});

describe("SettingsModal outside Direct mode", () => {
  it("keeps the fields when a view without Direct still carries an account setup", () => {
    render(<SettingsModal {...settingsProps({ section: "advanced", login: { ...ARVID_ACCOUNT, direct: undefined } })} />);
    expect(field(/gateway/i).value).toBe("https://gw.example");
    expect(field(/token/i).value).toBe("tok-abc");
    expect(screen.queryByText(INTRO)).not.toBeNull();
  });
});

// The frame: one window over Arvid, never larger than 980 × 660 nor than the window less the backdrop's 16 px gap; the
// header (Settings, Done) above the list and the panels; the list and each panel scroll on their own. jsdom does no
// layout, so these hold the classes that make the frame; the pixel check measures the real window.
const full = () => settingsProps(everyPart({ arvidConnect: connectRow() }));
const dialog = () => screen.getByRole("dialog", { name: "Settings" });
const classes = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/);
const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const panels = () => Array.from(dialog().querySelectorAll<HTMLElement>('[role="tabpanel"]'));

describe("SettingsModal frame", () => {
  it("the dialog is a column at most 980 by 660 px that fills the window less the backdrop's 16 px gap", () => {
    render(<SettingsModal {...full()} />);
    for (const c of ["flex", "flex-col", "h-full", "max-h-[660px]", "w-full", "max-w-[980px]"]) expect(classes(dialog()), c).toContain(c);
    expect(classes(dialog())).not.toContain("max-w-md");
    expect(classes(screen.getByTestId("settings-backdrop"))).toEqual(expect.arrayContaining(["fixed", "inset-0", "p-4", "flex", "items-center", "justify-center"]));
  });

  it("the backdrop covers the window; in the dialog only the list and the panels scroll, and one panel is shown", () => {
    render(<SettingsModal {...full()} />);
    const scrolling = [dialog(), ...Array.from(dialog().querySelectorAll<HTMLElement>("*"))].filter((el) =>
      classes(el).some((c) => c === "overflow-y-auto" || c === "overflow-auto" || c === "overflow-y-scroll"),
    );
    const want = [screen.getByRole("tablist"), ...panels()];
    expect(panels()).toHaveLength(7);
    expect(scrolling).toHaveLength(want.length);
    scrolling.forEach((el, i) => expect(el, `scroll area ${i}`).toBe(want[i]));
    expect(panels().filter((p) => !p.hidden)).toHaveLength(1);
    expect(panels().filter((p) => !p.hidden)[0]).toBe(panelOf("account"));
    for (const p of panels()) for (const c of ["min-h-0", "flex-1", "overflow-y-auto", "overscroll-contain"]) expect(classes(p), `${p.id} ${c}`).toContain(c);
  });

  it("the header holds Settings on the left and Done on the right; the list and the panels are below it, outside it", () => {
    render(<SettingsModal {...full()} />);
    const title = screen.getByRole("heading", { name: "Settings" });
    const header = title.parentElement as HTMLElement;
    const done = screen.getByRole("button", { name: "Done" });
    expect(header.contains(done)).toBe(true);
    expect(follows(title, done)).toBe(true);
    expect(header.contains(screen.getByRole("tablist"))).toBe(false);
    expect(follows(header, screen.getByRole("tablist"))).toBe(true);
    expect(follows(screen.getByRole("tablist"), panelOf("account"))).toBe(true);
    for (const p of panels()) expect(p.contains(done), p.id).toBe(false);
    expect(done.tabIndex).not.toBe(-1);
  });

  it("the header keeps its height while the row below it, with the list and the panels, shrinks", () => {
    render(<SettingsModal {...full()} />);
    const header = screen.getByRole("heading", { name: "Settings" }).parentElement as HTMLElement;
    expect(classes(header)).toEqual(expect.arrayContaining(["shrink-0", "border-b"]));
    const row = screen.getByRole("tablist").parentElement as HTMLElement;
    for (const p of panels()) expect(row.contains(p), p.id).toBe(true);
    expect(classes(row)).toEqual(expect.arrayContaining(["flex", "min-h-0", "flex-1"]));
    expect(classes(screen.getByRole("tablist"))).toEqual(expect.arrayContaining(["shrink-0", "overflow-y-auto"]));
  });

  it("an own cloud's gateway and token are inside the Advanced panel", () => {
    render(<SettingsModal {...full()} />);
    expect(panelOf("advanced").contains(field(/gateway/i))).toBe(true);
    expect(panelOf("advanced").contains(field(/token/i))).toBe(true);
  });

  it("focus goes to the shown entry of the list when Settings opens; the panel is reachable by Tab", () => {
    render(<SettingsModal {...full()} section="meetings" />);
    expect(document.activeElement).toBe(tab("Meetings"));
    expect(panelOf("meetings").getAttribute("tabindex")).toBe("0");
  });

  it("focus moves only once: a re-render does not take it back from a field", () => {
    const p = { ...full(), section: "advanced" as const };
    const { rerender } = render(<SettingsModal {...p} />);
    field(/token/i).focus();
    rerender(<SettingsModal {...p} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(field(/token/i));
  });

  it("closing gives focus back to what had it, also under StrictMode; an element that has gone causes no error", () => {
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    outside.focus();
    const first = render(<StrictMode><SettingsModal {...full()} /></StrictMode>);
    expect(document.activeElement).toBe(tab("Account"));
    first.unmount();
    expect(document.activeElement).toBe(outside);
    outside.focus();
    const second = render(<SettingsModal {...full()} />);
    const focus = vi.spyOn(outside, "focus");
    outside.remove();
    expect(() => second.unmount()).not.toThrow();
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it("closing leaves focus with the quit prompt when that came up on top of Settings", () => {
    for (const Mode of [Fragment, StrictMode]) {
      const note = document.body.appendChild(document.createElement("textarea"));
      note.focus();
      const p = props();
      const quit = { ending: false, running: [], t: p.t, onConfirm: vi.fn(), onCancel: vi.fn() };
      const tree = (settings: boolean, open: boolean) => <Mode>{settings && <SettingsModal {...p} />}<QuitModal {...quit} open={open} /></Mode>;
      const { rerender, unmount } = render(tree(true, false));
      rerender(tree(true, true));
      const cancel = screen.getByRole("button", { name: "Cancel" });
      expect(document.activeElement).toBe(cancel);
      rerender(tree(false, true));
      expect(document.activeElement).toBe(cancel);
      unmount();
      note.remove();
    }
  });

  it("closing with nothing focused before leaves focus on the page", () => {
    (document.activeElement as HTMLElement | null)?.blur();
    const { unmount } = render(<SettingsModal {...full()} />);
    unmount();
    expect(document.activeElement).toBe(document.body);
  });

  it("the first part of every section has no line and no top padding above it; the section's heading comes first", () => {
    render(<SettingsModal {...full()} />);
    expect(panels()).toHaveLength(7);
    for (const p of panels()) {
      expect(p.children, p.id).toHaveLength(2);
      const [heading, parts] = Array.from(p.children);
      expect(heading.tagName, p.id).toMatch(/^H[1-6]$/);
      expect(classes(parts), p.id).toEqual(expect.arrayContaining(["[&>*:first-child]:border-t-0", "[&>*:first-child]:pt-0"]));
    }
  });
});

describe("SettingsModal order", () => {
  const order = (nodes: Node[]) => {
    for (let i = 1; i < nodes.length; i += 1) expect(follows(nodes[i - 1], nodes[i]), `part ${i}`).toBe(true);
  };

  it("the list runs Account, Team, Meetings, Calendar, Assistants, Language, Advanced, and each panel is headed by its entry's word", () => {
    render(<SettingsModal {...full()} />);
    expect(screen.getAllByRole("tab").map((el) => el.textContent)).toEqual(["Account", "Team", "Meetings", "Calendar", "Assistants", "Language", "Advanced"]);
    for (const entry of screen.getAllByRole("tab")) {
      const panel = document.getElementById(entry.getAttribute("aria-controls") ?? "");
      expect(panel?.firstElementChild?.textContent, entry.textContent ?? "").toBe(entry.textContent);
    }
  });

  it("Meetings runs detection, then the modules' parts in their order, then the meetings folder", () => {
    render(<SettingsModal {...full()} section="meetings" sections={{ meetings: [<p key="a">Capture's part</p>, <p key="b">Meetings' part</p>] }} />);
    const m = shownPanel();
    order([
      within(m).getByRole("switch", { name: "Ask to start a meeting in Arvid when an app turns on the microphone" }),
      within(m).getByText("Capture's part"),
      within(m).getByText("Meetings' part"),
      within(m).getByText("Meetings are saved in: ~/Documents/Arvid"),
    ]);
  });

  it("Advanced: the sentence and its fields are one part, the first of its panel", () => {
    render(<SettingsModal {...full()} section="advanced" />);
    const part = screen.getByText(INTRO).parentElement as HTMLElement;
    expect(part.contains(field(/gateway/i))).toBe(true);
    expect(part.contains(field(/token/i))).toBe(true);
    expect(classes(part)).toContain("border-t");
    expect(part.parentElement?.firstElementChild).toBe(part);
    expect(panelOf("advanced").contains(part)).toBe(true);
  });
});
