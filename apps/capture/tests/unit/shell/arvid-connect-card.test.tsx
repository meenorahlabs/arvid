// @vitest-environment jsdom
// The Arvid account's Connect section as a card (Settings → Account, Direct mode): one card named
// Arvid, tinted with the brand's accent token, with the app's logo; one prominent Connect button when
// not connected; a green check, the account's website and a small Disconnect when connected. Only the
// look changes: the same handle, the same calls and the same states as the row it replaces
// (arvid-connect.test.tsx pins the hook and the rest of today's behaviour).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { makeT } from "@/shell/i18n";
import type { LoginView, SetupDestination } from "@/shell/login/useLogin";
import type { ArvidConnect, ArvidConnectView } from "@/shell/login/useArvidConnect";
import { ArvidConnectRow } from "@/shell/login/ArvidConnectRow";
import { SettingsModal } from "@/shell/settings/SettingsModal";

afterEach(() => { cleanup(); });

const t = makeT("en");
const SITE = "account.example.test";
const notConnected: ArvidConnectView = { site: SITE, connected: false, connecting: false };
const connected: ArvidConnectView = { ...notConnected, connected: true };
const handle = (over: Partial<ArvidConnect> = {}): ArvidConnect => ({
  view: notConnected, connecting: false, pending: false, error: null, connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), ...over,
});
/** How often each action was called. */
const called = (h: ArvidConnect) => ({
  connect: vi.mocked(h.connect).mock.calls.length,
  cancel: vi.mocked(h.cancel).mock.calls.length,
  disconnect: vi.mocked(h.disconnect).mock.calls.length,
});
const card = () => screen.getByRole("group", { name: "Arvid" });
const ACCENT_TINT = /(^|\s)bg-primary\/\d{1,2}(\s|$)/;
const LOGO = /src-tauri\/icons\/128x128\.png$/;

const STATES: Array<[name: string, over: Partial<ArvidConnect>]> = [
  ["not connected", {}],
  ["connecting", { connecting: true, pending: true }],
  ["connected", { view: connected }],
];

describe("ArvidConnectRow as a card", () => {
  for (const [name, over] of STATES) {
    it(`${name}: one card named Arvid, tinted with the accent token, with the app's logo`, () => {
      render(<ArvidConnectRow t={t} connect={handle(over)} />);
      expect(screen.getAllByRole("group", { name: "Arvid" })).toHaveLength(1);
      expect(card().className).toMatch(ACCENT_TINT);
      const logo = within(card()).getByRole("img", { name: "Arvid" });
      expect(logo.getAttribute("src")).toMatch(LOGO);
    });
  }

  it("not connected: today's sentence and one prominent Connect to Arvid account button, the card's only button", () => {
    render(<ArvidConnectRow t={t} connect={handle()} />);
    expect(within(card()).getByText("This computer is not connected yet.")).not.toBeNull();
    const buttons = within(card()).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Connect to Arvid account"]);
    expect(buttons[0].getAttribute("data-variant")).toBe("default");
    expect(buttons[0].getAttribute("data-size")).not.toBe("sm");
    expect(card().querySelector("svg.text-go")).toBeNull();
  });

  it("connected: a green check, Connected, the account's website and a small Disconnect, the card's only button", () => {
    render(<ArvidConnectRow t={t} connect={handle({ view: connected })} />);
    expect(card().querySelector("svg.text-go")).not.toBeNull();
    expect(within(card()).getByText("Connected")).not.toBeNull();
    expect(within(card()).getByText("example.test")).not.toBeNull();
    const buttons = within(card()).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Disconnect"]);
    expect(buttons[0].getAttribute("data-variant")).toBe("ghost");
    expect(buttons[0].getAttribute("data-size")).toBe("sm");
  });

  it("connecting: today's wait sentence and Cancel inside the card, and no check", () => {
    render(<ArvidConnectRow t={t} connect={handle({ connecting: true, pending: true })} />);
    expect(within(card()).getByText("Waiting for the browser. Allow this computer on example.test.")).not.toBeNull();
    expect(within(card()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel"]);
    expect(card().querySelector("svg.text-go")).toBeNull();
  });
});

describe("the same behaviour as today (guards: green on origin/dev)", () => {
  it("each state's button calls its own action once and nothing else", () => {
    const idle = handle();
    const { unmount: u1 } = render(<ArvidConnectRow t={t} connect={idle} />);
    fireEvent.click(screen.getByRole("button", { name: "Connect to Arvid account" }));
    expect(called(idle)).toEqual({ connect: 1, cancel: 0, disconnect: 0 });
    u1();
    const waiting = handle({ connecting: true, pending: true });
    const { unmount: u2 } = render(<ArvidConnectRow t={t} connect={waiting} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(called(waiting)).toEqual({ connect: 0, cancel: 1, disconnect: 0 });
    u2();
    const on = handle({ view: connected });
    render(<ArvidConnectRow t={t} connect={on} />);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(called(on)).toEqual({ connect: 0, cancel: 0, disconnect: 1 });
  });

  it("while an action waits, Connect and Disconnect are off; Cancel stays on", () => {
    const { unmount: u1 } = render(<ArvidConnectRow t={t} connect={handle({ pending: true })} />);
    expect((screen.getByRole("button", { name: "Connect to Arvid account" }) as HTMLButtonElement).disabled).toBe(true);
    u1();
    const { unmount: u2 } = render(<ArvidConnectRow t={t} connect={handle({ view: connected, pending: true })} />);
    expect((screen.getByRole("button", { name: "Disconnect" }) as HTMLButtonElement).disabled).toBe(true);
    u2();
    render(<ArvidConnectRow t={t} connect={handle({ connecting: true, pending: true })} />);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("Rust's plain refusal reads as it is, with no 'Last error:', in every state", () => {
    const error = "The Arvid account did not accept this computer. Press Connect again";
    for (const [, over] of STATES) {
      const { unmount } = render(<ArvidConnectRow t={t} connect={handle({ ...over, error })} />);
      expect(screen.getByText(error)).not.toBeNull();
      expect(card().textContent).not.toContain("Last error");
      unmount();
    }
  });

  it("a setup without a website and a row not read yet draw nothing: no card, no logo", () => {
    for (const view of [{ site: null, connected: true, connecting: false }, null]) {
      const { container, unmount } = render(<ArvidConnectRow t={t} connect={handle({ view })} />);
      expect(container.textContent).toBe("");
      expect(container.querySelector("img")).toBeNull();
      unmount();
    }
  });
});

describe("the card in Settings → Account", () => {
  const dest: SetupDestination = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null };
  const account: LoginView = { supported: true, configured: false, status: "unavailable", name: null, email: null, reason: null, lastError: null, direct: true, provider: null, setup: { state: "account", reason: null, destination: dest } };
  const modalProps = () => ({
    serverUrl: "", token: "", gatewayLocked: false, t, onServerUrl: vi.fn(), onToken: vi.fn(), onClose: vi.fn(),
    detect: null, onDetect: vi.fn(), onUnmute: vi.fn(),
    calendar: null, onCalendarConnect: vi.fn(), onCalendarCancel: vi.fn(), onCalendarDisconnect: vi.fn(), onCalendar: vi.fn(),
    login: account as LoginView | null, onLoginSignIn: vi.fn(), onLoginCancel: vi.fn(), onLoginSignOut: vi.fn(), onLoginCheck: vi.fn(), onLoginSave: vi.fn(),
  });

  it("holds the connected state under the account line, which stays outside the card", () => {
    render(<SettingsModal {...modalProps()} arvidConnect={handle({ view: connected })} />);
    expect(screen.getByText("Arvid account at example.test")).not.toBeNull();
    expect(within(card()).queryByText("Arvid account at example.test")).toBeNull();
    expect(within(card()).getByText("Connected")).not.toBeNull();
    expect(within(card()).getByText("example.test")).not.toBeNull();
    expect(within(card()).getByRole("button", { name: "Disconnect" })).not.toBeNull();
  });
});
