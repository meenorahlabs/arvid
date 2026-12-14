// @vitest-environment jsdom
// Connect to the Arvid account (Settings → Account, Direct mode). useArvidConnect asks Rust for the row only for an
// account setup and relays Connect, Cancel and Disconnect; ArvidConnectRow draws the state in the calendar row's
// pattern; LoginSection shows it in its account branch; SettingsModal passes it through; Shell wires the hook to the
// login view. The Tauri modules are mocked as login.test.tsx does (jsdom: per-file contexts).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, renderHook, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { invoke } from "@tauri-apps/api/core";
import { makeT } from "@/shell/i18n";
import { nb } from "@/shell/i18n/nb";
import type { LoginView, SetupDestination } from "@/shell/login/useLogin";
import { useArvidConnect, type ArvidConnect, type ArvidConnectView } from "@/shell/login/useArvidConnect";
import { ArvidConnectRow } from "@/shell/login/ArvidConnectRow";
import { LoginSection } from "@/shell/login/LoginSection";
import { SettingsModal } from "@/shell/settings/SettingsModal";

const t = makeT("en");
const settle = () => act(async () => {});
const dest: SetupDestination = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null };
const account: LoginView = { supported: true, configured: false, status: "unavailable", name: null, email: null, reason: null, lastError: null, direct: true, provider: null, setup: { state: "account", reason: null, destination: dest } };
const notConnected: ArvidConnectView = { site: "account.example.test", connected: false, connecting: false };
const connected: ArvidConnectView = { ...notConnected, connected: true };
const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === command).length;
const answering = (answers: Record<string, () => Promise<unknown>>) =>
  vi.mocked(invoke).mockImplementation(((command: string) => (answers[command] ?? (() => Promise.resolve(notConnected)))()) as never);
beforeEach(() => { vi.mocked(invoke).mockReset(); });

describe("useArvidConnect", () => {
  it("asks Rust only for an account setup in Direct mode", async () => {
    answering({});
    const { result, rerender } = renderHook(({ login }) => useArvidConnect({ login, report: () => {} }), { initialProps: { login: null as LoginView | null } });
    await settle();
    const others: LoginView[] = [
      { ...account, direct: false },
      { ...account, direct: undefined },
      { ...account, setup: { state: "ready", reason: null, destination: { ...dest, vendor: "azure" } } },
      { ...account, setup: null },
    ];
    for (const login of others) { rerender({ login }); await settle(); }
    expect(vi.mocked(invoke)).not.toHaveBeenCalled();
    expect(result.current.view).toBeNull();
    rerender({ login: account });
    await settle();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("arvid_connect_status_get");
    expect(calls("arvid_connect_status_get")).toBe(1);
    expect(result.current.view).toEqual(notConnected);
  });

  it("asks again when the login view changes (a new setup file was imported)", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(notConnected).mockResolvedValueOnce(connected);
    const { result, rerender } = renderHook(({ login }) => useArvidConnect({ login, report: () => {} }), { initialProps: { login: account } });
    await settle();
    rerender({ login: { ...account } });
    await settle();
    expect(calls("arvid_connect_status_get")).toBe(2);
    expect(result.current.view).toEqual(connected);
  });

  it("Connect waits for Rust's answer, starts once however often it is pressed, and lands on the row", async () => {
    let finish: (v: ArvidConnectView) => void = () => {};
    answering({ arvid_connect: () => new Promise((r) => { finish = r as (v: ArvidConnectView) => void; }) });
    const { result } = renderHook(() => useArvidConnect({ login: account, report: () => {} }));
    await settle();
    act(() => { result.current.connect(); result.current.connect(); });
    expect(calls("arvid_connect")).toBe(1);
    expect(result.current.connecting).toBe(true);
    expect(result.current.pending).toBe(true);
    await act(async () => { finish(connected); });
    expect(result.current.connecting).toBe(false);
    expect(result.current.view).toEqual(connected);
    expect(result.current.error).toBeNull();
  });

  it("a refusal is the row's error as Rust words it, and the next press clears it", async () => {
    answering({ arvid_connect: () => Promise.reject("Stop the meeting first, then connect") });
    const { result } = renderHook(() => useArvidConnect({ login: account, report: () => {} }));
    await settle();
    await act(async () => { result.current.connect(); });
    expect(result.current.error).toBe("Stop the meeting first, then connect");
    expect(result.current.view).toEqual(notConnected);
    expect(result.current.connecting).toBe(false);
    answering({ arvid_connect: () => Promise.resolve(connected) });
    await act(async () => { result.current.connect(); });
    expect(result.current.error).toBeNull();
    expect(result.current.view).toEqual(connected);
  });

  it("Cancel and Disconnect go to their own commands", async () => {
    answering({ arvid_connect_status_get: () => Promise.resolve(connected), arvid_connect_cancel: () => Promise.resolve(undefined), arvid_disconnect: () => Promise.resolve(notConnected) });
    const { result } = renderHook(() => useArvidConnect({ login: account, report: () => {} }));
    await settle();
    await act(async () => { result.current.cancel(); });
    expect(calls("arvid_connect_cancel")).toBe(1);
    await act(async () => { result.current.disconnect(); });
    expect(calls("arvid_disconnect")).toBe(1);
    expect(result.current.view).toEqual(notConnected);
  });

  it("a connect Rust already runs shows as connecting", async () => {
    answering({ arvid_connect_status_get: () => Promise.resolve({ ...notConnected, connecting: true }) });
    const { result } = renderHook(() => useArvidConnect({ login: account, report: () => {} }));
    await settle();
    expect(result.current.connecting).toBe(true);
    expect(result.current.pending).toBe(false);
  });

  it("a row Rust cannot read is a diagnostic and no row", async () => {
    vi.mocked(invoke).mockRejectedValue("Direct mode is off");
    const report = vi.fn();
    const { result } = renderHook(() => useArvidConnect({ login: account, report }));
    await settle();
    expect(result.current.view).toBeNull();
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ type: "login_failed", data: expect.objectContaining({ command: "arvid_connect_status_get" }) }));
  });
});

const handle = (over: Partial<ArvidConnect>): ArvidConnect => ({
  view: notConnected, connecting: false, pending: false, error: null, connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), ...over,
});

describe("ArvidConnectRow", () => {
  it("not connected: the sentence and Connect to Arvid account", () => {
    const h = handle({});
    render(<ArvidConnectRow t={t} connect={h} />);
    expect(screen.getByText("This computer is not connected yet.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connect to Arvid account" }));
    expect(h.connect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });

  it("connecting: the wait names the website, and Cancel", () => {
    const h = handle({ connecting: true, pending: true });
    render(<ArvidConnectRow t={t} connect={h} />);
    expect(screen.getByText("Waiting for the browser. Allow this computer on example.test.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Connect to Arvid account" })).toBeNull();
  });

  it("connected: Connected and Disconnect", () => {
    const h = handle({ view: connected });
    render(<ArvidConnectRow t={t} connect={h} />);
    expect(screen.getByText("Connected")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(h.disconnect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Connect to Arvid account" })).toBeNull();
  });

  it("while an action waits, its button is off", () => {
    render(<ArvidConnectRow t={t} connect={handle({ view: connected, pending: true })} />);
    expect((screen.getByRole("button", { name: "Disconnect" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Rust's refusal is shown under the row", () => {
    render(<ArvidConnectRow t={t} connect={handle({ error: "The Arvid account did not accept this computer. Press Connect again" })} />);
    expect(screen.getByText("The Arvid account did not accept this computer. Press Connect again")).not.toBeNull();
    expect(screen.queryByText(/Last error/)).toBeNull();
  });

  it("a setup without a website (a key file) and a row not read yet draw nothing", () => {
    for (const view of [{ site: null, connected: true, connecting: false }, null]) {
      const { container, unmount } = render(<ArvidConnectRow t={t} connect={handle({ view })} />);
      expect(container.textContent).toBe("");
      unmount();
    }
  });
});

const modalProps = () => ({
  serverUrl: "", token: "", gatewayLocked: false, t, onServerUrl: vi.fn(), onToken: vi.fn(), onClose: vi.fn(),
  detect: null, onDetect: vi.fn(), onUnmute: vi.fn(),
  calendar: null, onCalendarConnect: vi.fn(), onCalendarCancel: vi.fn(), onCalendarDisconnect: vi.fn(), onCalendar: vi.fn(),
  login: account as LoginView | null, onLoginSignIn: vi.fn(), onLoginCancel: vi.fn(), onLoginSignOut: vi.fn(), onLoginCheck: vi.fn(), onLoginSave: vi.fn(),
});

describe("the row in Settings", () => {
  const section = (view: LoginView, connect?: ArvidConnect) =>
    render(<LoginSection view={view} t={t} onSignIn={vi.fn()} onCancel={vi.fn()} onSignOut={vi.fn()} onCheck={vi.fn()} onSave={vi.fn()} connect={connect} />);

  it("the account branch shows the row under the account line and keeps Use other setup files…", () => {
    section(account, handle({}));
    expect(screen.getByText("Arvid account at example.test")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Connect to Arvid account" })).not.toBeNull();
    expect(screen.getByText("Use other setup files…")).not.toBeNull();
  });

  it("no row outside the account branch, even when one is given", () => {
    const azure: SetupDestination = { vendor: "azure", host: "acme-ai.services.ai.azure.com", region: "swedencentral", project: null, provider: "microsoft", domain: "acme.com", tenantId: "t-1" };
    section({ ...account, configured: true, status: "signedOut", provider: "microsoft", setup: { state: "ready", reason: null, destination: azure } }, handle({}));
    expect(screen.queryByRole("button", { name: "Connect to Arvid account" })).toBeNull();
  });

  it("SettingsModal passes the row through to the Account section", () => {
    render(<SettingsModal {...modalProps()} arvidConnect={handle({ view: connected })} />);
    expect(screen.getByText("Connected")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Disconnect" })).not.toBeNull();
  });

  it("Shell wires the hook to the login view and hands it to Settings", () => {
    const shell = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/shell/Shell.tsx"), "utf8");
    expect(shell).toContain("useArvidConnect({ login: login.view, report: reportDiagnostic })");
    expect(shell).toContain("arvidConnect={arvidConnect}");
  });

  it("every new text has its Norwegian words", () => {
    for (const key of ["shell.settings.loginSetupConfirmArvidSite", "shell.settings.arvidNotConnected", "shell.settings.arvidConnect", "shell.settings.arvidConnecting", "shell.settings.arvidConnected", "shell.settings.arvidDisconnect"] as const) {
      expect(nb[key], key).toBeTruthy();
      expect(nb[key], key).not.toBe(t(key));
    }
  });
});
