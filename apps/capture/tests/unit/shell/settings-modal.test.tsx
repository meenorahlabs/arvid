// @vitest-environment jsdom
import { Fragment, StrictMode } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QuitModal } from "@/shell/quit/QuitModal";
import { SettingsModal } from "@/shell/settings/SettingsModal";
import { makeT } from "@/shell/i18n";
import type { DetectSettingsView } from "@/shell/settings/useDetectSettings";
import type { CalendarView } from "@/shell/calendar/useCalendar";
import type { LoginView, SetupDestination } from "@/shell/login/useLogin";
import type { ArvidConnect } from "@/shell/login/useArvidConnect";

const props = () => ({
  serverUrl: "https://gw.example",
  token: "tok-abc",
  gatewayLocked: false,
  t: makeT("en"),
  onServerUrl: vi.fn(),
  onToken: vi.fn(),
  onClose: vi.fn(),
  detect: null as DetectSettingsView | null,
  onDetect: vi.fn(),
  onUnmute: vi.fn(),
  calendar: null as CalendarView | null,
  onCalendarConnect: vi.fn(),
  onCalendarCancel: vi.fn(),
  onCalendarDisconnect: vi.fn(),
  onCalendar: vi.fn(),
  login: null as LoginView | null,
  onLoginSignIn: vi.fn(),
  onLoginCancel: vi.fn(),
  onLoginSignOut: vi.fn(),
});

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

  it("closes on Escape and on a backdrop click, but not on a click inside the dialog", () => {
    const p = props();
    render(<SettingsModal {...p} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(p.onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("dialog"));
    expect(p.onClose).toHaveBeenCalledTimes(1);   // still 1 — the click stopped inside

    fireEvent.click(screen.getByTestId("settings-backdrop"));
    expect(p.onClose).toHaveBeenCalledTimes(2);
  });

  it("shows the Meeting detection section with its two switches and the muted list, and reports edits upward", () => {
    const p = { ...props(), detect: { supported: true, enabled: true, askOtherApps: false, muted: [{ key: "com.google.Chrome", name: "Chrome" }] } };
    render(<SettingsModal {...p} />);
    const enabled = screen.getByRole("switch", { name: /offer to start arvid/i });
    expect(enabled.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(enabled);
    expect(p.onDetect).toHaveBeenCalledWith({ enabled: false });
    fireEvent.click(screen.getByRole("switch", { name: /apps that are not meeting apps/i }));
    expect(p.onDetect).toHaveBeenCalledWith({ askOtherApps: true });
    expect(screen.getByText("Chrome")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /ask again/i }));
    expect(p.onUnmute).toHaveBeenCalledWith("com.google.Chrome");
  });

  it("says why when detection is unsupported, and hides the controls", () => {
    render(<SettingsModal {...props()} detect={{ supported: false, enabled: false, askOtherApps: false, muted: [] }} />);
    expect(screen.getByText(/not available on this computer/i)).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("renders no detection section at all while the view is still loading (null)", () => {
    render(<SettingsModal {...props()} detect={null} />);
    expect(screen.queryByText(/meeting detection/i)).toBeNull();
  });
});

const arvidDest: SetupDestination = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null };
const arvidAccount: LoginView = { supported: true, configured: false, status: "unavailable", name: null, email: null, reason: null, lastError: null, direct: true, provider: null, setup: { state: "account", reason: null, destination: arvidDest } };
const googleDest: SetupDestination = { vendor: "google", host: null, region: "europe-north1", project: "acme-ai", provider: "google", domain: "acme.com", tenantId: null };
const connectRow = (): ArvidConnect => ({ view: { site: "account.example.test", connected: false, connecting: false }, connecting: false, pending: false, error: null, connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn() });
const INTRO = /where meetings are transcribed and synced/i;

describe("SettingsModal with an Arvid account", () => {
  it("hides the gateway, the token and the sentence about them, and shows the Connect row", () => {
    render(<SettingsModal {...props()} login={arvidAccount} arvidConnect={connectRow()} />);
    expect(screen.queryByLabelText(/gateway/i)).toBeNull();
    expect(screen.queryByLabelText(/token/i)).toBeNull();
    expect(screen.queryByText(INTRO)).toBeNull();
    expect(screen.getByText("Arvid account at example.test")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect to Arvid account" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("shows no gateway lock line while a meeting runs on the account", () => {
    render(<SettingsModal {...props()} login={arvidAccount} arvidConnect={connectRow()} gatewayLocked />);
    expect(screen.queryByText(/locked while a meeting is running/i)).toBeNull();
  });

  it("keeps the fields as they are for open Arvid without an account (no setup, a broken one, its own cloud)", () => {
    const setups: LoginView["setup"][] = [
      { state: "none", reason: null, destination: null },
      { state: "invalid", reason: "ai.json: bad", destination: null },
      { state: "ready", reason: null, destination: googleDest },
    ];
    for (const setup of setups) {
      const { unmount } = render(<SettingsModal {...props()} login={{ ...arvidAccount, configured: true, status: "signedOut", setup }} arvidConnect={connectRow()} />);
      expect(field(/gateway/i).value).toBe("https://gw.example");
      expect(field(/token/i).value).toBe("tok-abc");
      expect(screen.queryByText(INTRO)).not.toBeNull();
      unmount();
    }
  });

  it("keeps the fields as they are in the team build, whatever a view that is not Direct says", () => {
    const views: (LoginView | null)[] = [null, { ...arvidAccount, direct: undefined, setup: null }, { ...arvidAccount, direct: false }];
    for (const login of views) {
      const { unmount } = render(<SettingsModal {...props()} login={login} />);
      expect(field(/gateway/i).value).toBe("https://gw.example");
      expect(field(/token/i).value).toBe("tok-abc");
      expect(screen.queryByText(INTRO)).not.toBeNull();
      unmount();
    }
  });
});

describe("SettingsModal outside Direct mode", () => {
  it("keeps the fields when a view without Direct still carries an account setup", () => {
    render(<SettingsModal {...props()} login={{ ...arvidAccount, direct: undefined }} />);
    expect(field(/gateway/i).value).toBe("https://gw.example");
    expect(field(/token/i).value).toBe("tok-abc");
    expect(screen.queryByText(INTRO)).not.toBeNull();
  });
});

// The frame: the dialog is never taller than the window; the title and Done stay outside ONE scroll area that holds
// every part. jsdom does no layout, so these hold the classes that make the frame; the look is checked in the app.
const full = () => ({
  ...props(),
  detect: { supported: true, enabled: true, askOtherApps: false, muted: [] },
  calendar: { supported: false, promptEnabled: false, attachAttendees: false, providers: [] } as CalendarView,
  meetingsFolder: { text: "~/Documents/Arvid", open: vi.fn() },
  assistants: { view: { claude: "x", codex: "y", copy_needed: false }, copy: vi.fn(async () => true), openHelp: vi.fn() },
  sections: <p>A module's section</p>,
  arvidConnect: connectRow(),
});
const scroll = () => screen.getByTestId("settings-scroll");
const classes = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/);
const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("SettingsModal frame", () => {
  it("the dialog has a height limit and is a column; the backdrop keeps a gap round it", () => {
    render(<SettingsModal {...full()} />);
    const dialog = screen.getByRole("dialog");
    for (const c of ["flex", "flex-col", "max-h-full", "w-full", "max-w-md"]) expect(classes(dialog), c).toContain(c);
    expect(classes(dialog)).not.toContain("space-y-5");
    expect(classes(screen.getByTestId("settings-backdrop"))).toContain("p-4");
  });

  it("the backdrop covers the window, and exactly one element in the dialog scrolls", () => {
    render(<SettingsModal {...full()} login={arvidAccount} />);
    expect(classes(screen.getByTestId("settings-backdrop"))).toEqual(expect.arrayContaining(["fixed", "inset-0"]));
    const dialog = screen.getByRole("dialog");
    const scrolling = [dialog, ...Array.from(dialog.querySelectorAll<HTMLElement>("*"))].filter((el) =>
      classes(el).some((c) => c === "overflow-y-auto" || c === "overflow-auto" || c === "overflow-y-scroll"),
    );
    expect(scrolling).toEqual([scroll()]);
  });

  it("has ONE scroll area; every part is inside it, the title and Done are outside it", () => {
    render(<SettingsModal {...full()} login={arvidAccount} />);
    expect(screen.getAllByTestId("settings-scroll")).toHaveLength(1);
    for (const c of ["min-h-0", "flex-1", "overflow-y-auto", "overscroll-contain"]) expect(classes(scroll()), c).toContain(c);
    const inside = [
      screen.getByText("Account"),
      screen.getByText("Meeting detection"),
      screen.getByText("Meetings are saved in: ~/Documents/Arvid"),
      screen.getByText("Use your meetings in Claude and Codex"),
      screen.getByText("A module's section"),
      screen.getByText("Not available on this computer."),
    ];
    for (const el of inside) expect(scroll().contains(el), el.textContent ?? "").toBe(true);
    expect(scroll().contains(screen.getByRole("heading", { name: "Settings" }))).toBe(false);
    const done = screen.getByRole("button", { name: "Done" });
    expect(scroll().contains(done)).toBe(false);
    expect(follows(scroll(), done)).toBe(true);
    expect(done.tabIndex).not.toBe(-1);
  });

  it("the title row and the Done row keep their height while the area between them shrinks", () => {
    render(<SettingsModal {...full()} />);
    const title = screen.getByRole("heading", { name: "Settings" }).parentElement as HTMLElement;
    const doneRow = screen.getByRole("button", { name: "Done" }).parentElement as HTMLElement;
    expect(classes(title)).toContain("shrink-0");
    expect(classes(doneRow)).toContain("shrink-0");
    expect(classes(doneRow)).toContain("border-t");
    expect(classes(title)).toContain("border-b");
    expect(classes(scroll())).toContain("py-4");
  });

  it("an own cloud's gateway and token are inside the scroll area too", () => {
    render(<SettingsModal {...full()} />);
    expect(scroll().contains(field(/gateway/i))).toBe(true);
    expect(scroll().contains(field(/token/i))).toBe(true);
  });

  it("focus goes to the scroll area when Settings opens, which Tab leaves for the first control", () => {
    render(<SettingsModal {...full()} />);
    expect(document.activeElement).toBe(scroll());
    expect(scroll().getAttribute("tabindex")).toBe("-1");
    expect(classes(scroll())).toContain("outline-none");
  });

  it("focus moves only once: a re-render does not take it back from a field", () => {
    const p = full();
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
    expect(document.activeElement).toBe(scroll());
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

  it("the first part has no line and no top padding above it", () => {
    render(<SettingsModal {...full()} />);
    expect(classes(scroll())).toContain("[&>*:first-child]:border-t-0");
    expect(classes(scroll())).toContain("[&>*:first-child]:pt-0");
  });
});

describe("SettingsModal order", () => {
  const order = (nodes: Node[]) => {
    for (let i = 1; i < nodes.length; i += 1) expect(follows(nodes[i - 1], nodes[i]), `part ${i}`).toBe(true);
  };
  const rest = () => [
    screen.getByText("Meeting detection"),
    screen.getByText("Meetings are saved in: ~/Documents/Arvid"),
    screen.getByText("Use your meetings in Claude and Codex"),
    screen.getByText("A module's section"),
    screen.getByText("Not available on this computer."),
  ];

  it("an Arvid account: Account first, then the rest", () => {
    render(<SettingsModal {...full()} login={arvidAccount} />);
    order([screen.getByText("Account"), ...rest()]);
  });

  it("an own cloud: Account, then the sentence with Gateway and Token, then the rest", () => {
    render(<SettingsModal {...full()} login={{ ...arvidAccount, direct: false }} />);
    order([
      screen.getByText("Account"),
      screen.getByText(INTRO),
      field(/gateway/i),
      field(/token/i),
      ...rest(),
    ]);
  });

  it("the sentence and its fields are one part with a line above it, after Account", () => {
    render(<SettingsModal {...full()} login={{ ...arvidAccount, direct: false }} />);
    const part = screen.getByText(INTRO).parentElement as HTMLElement;
    expect(part.contains(field(/gateway/i))).toBe(true);
    expect(part.contains(field(/token/i))).toBe(true);
    expect(classes(part)).toContain("border-t");
    expect(part.parentElement).toBe(scroll());
  });
});
