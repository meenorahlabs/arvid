// @vitest-environment jsdom
// The sign-in's webview side: useLogin asks once and follows login:status, relays three clicks and reports a
// rejected command; LoginSection renders the seven rows; SettingsModal places Account above Calendar. The Tauri
// modules are mocked exactly as calendar.test.tsx does (jsdom: per-file contexts, no vmForks batching).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, renderHook, act } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const bus = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  fire: (name: string, payload: unknown) => bus.handlers.get(name)?.({ payload }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => { bus.handlers.set(name, cb); return () => bus.handlers.delete(name); }),
}));
import { invoke } from "@tauri-apps/api/core";
import { makeT } from "@/shell/i18n";
import { useLogin, type LoginView } from "@/shell/login/useLogin";
import { LoginSection } from "@/shell/login/LoginSection";
import { SettingsModal } from "@/shell/settings/SettingsModal";

const t = makeT("en");
const settle = () => act(async () => {});
const signedIn: LoginView = { supported: true, configured: true, status: "signedIn", name: "Kari", email: "kari@example.com", reason: null, lastError: null };
const view = (over: Partial<LoginView>): LoginView => ({ ...signedIn, ...over });
beforeEach(() => { vi.mocked(invoke).mockReset(); bus.handlers.clear(); });

describe("useLogin", () => {
  it("asks once at mount and follows login:status", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(signedIn);
    const { result } = renderHook(() => useLogin({ report: () => {} }));
    await settle();
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("login_status_get");
    expect(result.current.view?.status).toBe("signedIn");
    await act(async () => { bus.fire("login:status", view({ status: "needsSignIn", reason: "invalid_grant: x" })); });
    expect(result.current.view?.status).toBe("needsSignIn");
    expect(result.current.view?.reason).toBe("invalid_grant: x");
  });

  it("an event that arrives before the first get resolves wins over the get's older answer", async () => {
    let resolve: (v: LoginView) => void = () => {};
    vi.mocked(invoke).mockReturnValueOnce(new Promise<LoginView>((r) => { resolve = r; }) as never);
    const { result } = renderHook(() => useLogin({ report: () => {} }));
    await settle();
    await act(async () => { bus.fire("login:status", view({ status: "signedOut", name: null, email: null })); });
    await act(async () => { resolve(signedIn); });
    expect(result.current.view?.status).toBe("signedOut");
  });

  it("a non-object answer is no view", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useLogin({ report: () => {} }));
    await settle();
    expect(result.current.view).toBeNull();
  });

  it("relays the three clicks with no arguments", async () => {
    vi.mocked(invoke).mockResolvedValue(signedIn);
    const { result } = renderHook(() => useLogin({ report: () => {} }));
    await settle();
    await act(async () => { result.current.signIn(); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("login_sign_in");
    await act(async () => { result.current.cancel(); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("login_cancel");
    await act(async () => { result.current.signOut(); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("login_sign_out");
  });

  it("check and save pass the files to setup_check and setup_save and hand the answer or refusal back", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(signedIn);
    const { result } = renderHook(() => useLogin({ report: () => {} }));
    await settle();
    const files = [{ name: "ai.json", text: "A" }];
    vi.mocked(invoke).mockResolvedValueOnce({ destination: {} });
    await act(async () => { await result.current.check(files); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("setup_check", { files });
    vi.mocked(invoke).mockRejectedValueOnce("nope");
    await act(async () => { await expect(result.current.save(files)).rejects.toBe("nope"); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("setup_save", { files });
  });

  it("a rejected command is a diagnostic, not a throw", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(signedIn).mockRejectedValueOnce(new Error("boom"));
    const report = vi.fn();
    const { result } = renderHook(() => useLogin({ report }));
    await settle();
    await act(async () => { result.current.signIn(); });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ type: "login_failed", data: expect.objectContaining({ command: "login_sign_in", error: "Error: boom" }) }));
  });
});

describe("LoginSection", () => {
  const cbs = () => ({ t, onSignIn: vi.fn(), onCancel: vi.fn(), onSignOut: vi.fn() });

  it("an Arvid account shows 'Arvid account' (no site given: no name) and neither the Import button nor a sign-in button", () => {
    const dest = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null } as const;
    render(<LoginSection view={view({ status: "unavailable", configured: false, direct: true, provider: null, setup: { state: "account", reason: null, destination: dest } })} {...cbs()} onCheck={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByText("Arvid account")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Import setup files…" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
    expect(screen.queryByText("Not available in this build.")).toBeNull();
  });

  it("renders the seven rows", () => {
    const { rerender } = render(<LoginSection view={view({ supported: false })} {...cbs()} />);
    expect(screen.queryByText("Account"), "no title of its own: the section's heading names it").toBeNull();
    expect(screen.getByText("Not available on this computer.")).not.toBeNull();
    rerender(<LoginSection view={view({ configured: false, status: "unavailable" })} {...cbs()} />);
    expect(screen.getByText("Not available in this build.")).not.toBeNull();
    rerender(<LoginSection view={view({ status: "signedOut", name: null, email: null, signInDomain: "example.com" })} {...cbs()} />);
    expect(screen.getByText("Google (example.com)")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Sign in with Google" })).not.toBeNull();
    rerender(<LoginSection view={view({ status: "loading" })} {...cbs()} />);
    expect(screen.getByText("Checking your sign-in…")).not.toBeNull();
    rerender(<LoginSection view={view({ status: "signingIn" })} {...cbs()} />);
    expect(screen.getByText("Waiting for Google in your browser…")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).not.toBeNull();
    rerender(<LoginSection view={signedIn} {...cbs()} />);
    expect(screen.getByText("Signed in as Kari · kari@example.com")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Sign out" })).not.toBeNull();
    rerender(<LoginSection view={view({ status: "needsSignIn", reason: "invalid_grant: Token has been expired or revoked." })} {...cbs()} />);
    expect(screen.getByText("Needs signing in again — invalid_grant: Token has been expired or revoked.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Sign in again" })).not.toBeNull();
    rerender(<LoginSection view={view({ lastError: "keychain: locked" })} {...cbs()} />);
    expect(screen.getByText("Last error: keychain: locked")).not.toBeNull();
  });

  it("the loading row offers nothing to click, so a sign-out during the launch read is unreachable", () => {
    render(<LoginSection view={view({ status: "loading" })} {...cbs()} />);
    expect(screen.getByText("Checking your sign-in…")).not.toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("the three buttons call their callbacks", () => {
    const c = cbs();
    const { rerender } = render(<LoginSection view={view({ status: "signedOut" })} {...c} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));
    expect(c.onSignIn).toHaveBeenCalledTimes(1);
    rerender(<LoginSection view={view({ status: "signingIn" })} {...c} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(c.onCancel).toHaveBeenCalledTimes(1);
    rerender(<LoginSection view={signedIn} {...c} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(c.onSignOut).toHaveBeenCalledTimes(1);
    rerender(<LoginSection view={view({ status: "needsSignIn", reason: "r" })} {...c} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(c.onSignIn).toHaveBeenCalledTimes(2);
  });
});

describe("SettingsModal → Account section", () => {
  const base = {
    serverUrl: "https://gw", token: "tok", gatewayLocked: false, t, onServerUrl: vi.fn(), onToken: vi.fn(), onClose: vi.fn(),
    detect: null, onDetect: vi.fn(), onUnmute: vi.fn(),
    calendar: null, onCalendarConnect: vi.fn(), onCalendarCancel: vi.fn(), onCalendarDisconnect: vi.fn(), onCalendar: vi.fn(),
    onLoginSignIn: vi.fn(), onLoginCancel: vi.fn(), onLoginSignOut: vi.fn(),
  };
  it("renders the part once the view is read, in Account, listed above Calendar, and relays Sign out", () => {
    const { rerender } = render(<SettingsModal {...base} login={null} />);
    expect(screen.getByRole("tabpanel", { name: "Account" }).textContent, "only the section's heading").toBe("Account");
    const calendar = { supported: true, promptEnabled: true, attachAttendees: false, providers: [] };
    rerender(<SettingsModal {...base} login={signedIn} calendar={calendar} />);
    const names = screen.getAllByRole("tab").map((el) => el.textContent);
    expect(names.indexOf("Account")).toBe(0);
    expect(names.indexOf("Account")).toBeLessThan(names.indexOf("Calendar"));
    const account = screen.getByRole("tabpanel", { name: "Account" });
    expect(account.contains(screen.getByRole("button", { name: "Sign out" }))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(base.onLoginSignOut).toHaveBeenCalledTimes(1);
  });
});
