// @vitest-environment jsdom
// The sidebar's account line: who is signed in, or that nobody is. Props only, so no Tauri mock.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { makeT } from "@/shell/i18n";
import { nb } from "@/shell/i18n/nb";
import type { LoginView } from "@/shell/login/useLogin";
import { AccountLine } from "@/shell/login/AccountLine";
import { Sidebar } from "@/shell/Sidebar";
import { HOME_ROUTE_ID } from "@/shell/navigation";

const t = makeT("en");
const signedIn: LoginView = { supported: true, configured: true, status: "signedIn", name: "Kari", email: "kari@example.com", reason: null, lastError: null };
const view = (over: Partial<LoginView>): LoginView => ({ ...signedIn, ...over });
const line = (v: LoginView | null, onOpenSettings = () => {}) =>
  render(<AccountLine view={v} t={t} onOpenSettings={onOpenSettings} />);

describe("AccountLine", () => {
  it("signed in: the name, the email under it, a title with both, and a click opens Settings", () => {
    const open = vi.fn();
    line(signedIn, open);
    const button = screen.getByRole("button");
    expect(button.textContent).toContain("Kari");
    expect(button.textContent).toContain("kari@example.com");
    expect(button.getAttribute("title")).toBe("Signed in as Kari · kari@example.com");
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("signed in with no name (the address stands in): the address once", () => {
    line(view({ name: "kari@example.com" }));
    expect(screen.getByRole("button").textContent).toBe("kari@example.com");
  });

  it("signed out: 'Not signed in', a hint title, and a click opens Settings", () => {
    const open = vi.fn();
    line(view({ status: "signedOut", name: null, email: null }), open);
    const button = screen.getByRole("button", { name: "Not signed in" });
    expect(button.getAttribute("title")).toBe("Sign in with Google in Settings → Account");
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("signed out in Direct mode: the title names no provider", () => {
    line(view({ status: "signedOut", name: null, email: null, direct: true, provider: "microsoft" }));
    expect(screen.getByRole("button", { name: "Not signed in" }).getAttribute("title")).toBe("Sign in in Settings → Account");
  });

  it("Direct with setup none or invalid: 'Set up sign-in' opens Settings; Direct ready keeps today's line; !direct unchanged", () => {
    for (const setup of [{ state: "none", reason: null, destination: null }, { state: "invalid", reason: "x", destination: null }] as const) {
      const open = vi.fn();
      const { unmount } = line(view({ status: "unavailable", configured: false, direct: true, provider: null, setup }), open);
      fireEvent.click(screen.getByRole("button", { name: "Set up sign-in" }));
      expect(open).toHaveBeenCalledTimes(1);
      unmount();
    }
    const dest = { vendor: "azure", host: "h", region: "swedencentral", project: null, provider: "microsoft", domain: "a.com", tenantId: null } as const;
    line(view({ status: "signedOut", name: null, email: null, direct: true, provider: "microsoft", setup: { state: "ready", reason: null, destination: dest } }));
    expect(screen.getByRole("button", { name: "Not signed in" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Set up sign-in" })).toBeNull();
  });

  it("signing in: 'Signing in…' and no button", () => {
    line(view({ status: "signingIn" }));
    expect(screen.getByText("Signing in…")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("needs sign-in: amber 'Sign in again', the reason as title, and a click opens Settings", () => {
    const open = vi.fn();
    line(view({ status: "needsSignIn", reason: "invalid_grant: expired" }), open);
    const button = screen.getByRole("button", { name: "Sign in again" });
    expect(button.getAttribute("title")).toBe("invalid_grant: expired");
    expect(button.className).toContain("text-amber-700");
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("renders nothing for no view, loading and unavailable", () => {
    for (const v of [null, view({ status: "loading" }), view({ status: "unavailable" })]) {
      const { container, unmount } = line(v);
      expect(container.innerHTML).toBe("");
      unmount();
    }
  });
});

describe("AccountLine, Arvid account", () => {
  const dest = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null } as const;
  it("an account setup reads 'Arvid account' (no site given: no name) and opens Settings; it is not the 'Set up sign-in' line", () => {
    const open = vi.fn();
    line(view({ status: "unavailable", configured: false, direct: true, provider: null, setup: { state: "account", reason: null, destination: dest } }), open);
    const button = screen.getByRole("button", { name: "Arvid account" });
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Set up sign-in" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not signed in" })).toBeNull();
  });
});

describe("Sidebar account slot", () => {
  it("renders the account node inside the user slot, before the version chip", () => {
    const { container } = render(
      <Sidebar modules={[]} route={{ module: HOME_ROUTE_ID }} navigate={() => {}} statuses={new Map()} appVersion="1.2.3"
        account={<span data-testid="acct">me</span>} notice={<span data-testid="note">n</span>} t={t} onOpenSettings={() => {}} />,
    );
    const slot = container.querySelector('[data-slot="user"]')!;
    const acct = screen.getByTestId("acct");
    expect(slot.contains(acct)).toBe(true);
    expect(slot.firstElementChild).toBe(acct);
    expect(acct.nextElementSibling).toBe(screen.getByTestId("note"));
    expect(slot.lastElementChild?.textContent).toBe("v1.2.3");
  });
});

describe("AccountLine, Arvid account set up through its website", () => {
  const dest = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null } as const;
  const account = view({ status: "unavailable", configured: false, direct: true, provider: null, setup: { state: "account", reason: null, destination: dest } });
  const SITE = "https://app.arvid.help";
  const handle = (v: { site: string | null; connected: boolean; connecting: boolean } | null, connecting = false) => ({ view: v, connecting, connect: vi.fn() });

  it("not connected: the line says so, and a click starts the connect (not Settings)", () => {
    const open = vi.fn();
    const connect = handle({ site: SITE, connected: false, connecting: false });
    render(<AccountLine view={account} site={SITE} connect={connect} t={t} onOpenSettings={open} />);
    fireEvent.click(screen.getByRole("button", { name: "Not connected · Connect this computer" }));
    expect(connect.connect).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("connecting (ours waiting, or Rust already running one): 'Connecting…', which opens Settings", () => {
    for (const c of [handle({ site: SITE, connected: false, connecting: false }, true), handle({ site: SITE, connected: false, connecting: true })]) {
      const open = vi.fn();
      const { unmount } = render(<AccountLine view={account} site={SITE} connect={c} t={t} onOpenSettings={open} />);
      fireEvent.click(screen.getByRole("button", { name: "Connecting…" }));
      expect(open).toHaveBeenCalledTimes(1);
      expect(c.connect).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("connected: 'Connected · Arvid account at arvid.help', which opens Settings", () => {
    const open = vi.fn();
    const connect = handle({ site: SITE, connected: true, connecting: false });
    render(<AccountLine view={account} site={SITE} connect={connect} t={t} onOpenSettings={open} />);
    fireEvent.click(screen.getByRole("button", { name: "Connected · Arvid account at arvid.help" }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(connect.connect).not.toHaveBeenCalled();
  });

  it("a key-file account (Rust names no site) keeps the plain line", () => {
    const connect = handle({ site: null, connected: false, connecting: false });
    render(<AccountLine view={account} connect={connect} t={t} onOpenSettings={vi.fn()} />);
    expect(screen.getByRole("button").textContent).toBe("Arvid account");
  });

  it("Norwegian words for the three states", () => {
    expect([nb["shell.sidebar.accountNotConnected"], nb["shell.sidebar.accountConnecting"], nb["shell.sidebar.accountConnected"]])
      .toEqual(["Ikke koblet til · Koble til denne datamaskinen", "Kobler til…", "Koblet til · Arvid-konto på {host}"]);
    expect(nb["shell.sidebar.accountNotConnectedTitle"]).toBeTruthy();
    expect(nb["shell.sidebar.accountConnectingTitle"]).toBeTruthy();
  });
});
