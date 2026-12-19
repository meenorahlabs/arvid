// @vitest-environment jsdom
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
import { useCalendar, type CalendarView, type ProviderView } from "@/shell/calendar/useCalendar";
import { CalendarLine } from "@/shell/calendar/CalendarLine";
import { CalendarSection } from "@/shell/calendar/CalendarSection";
import { SettingsModal } from "@/shell/settings/SettingsModal";

const t = makeT("en");
const settle = () => act(async () => {});
const google: ProviderView = { provider: "google", label: "Google Calendar", configured: true, status: "connected", account: "kari@example.com", reason: null, lastSyncAt: 1_790_841_600, lastError: null };
const connected: CalendarView = { supported: true, promptEnabled: true, attachAttendees: false, providers: [google] };
const withRow = (row: Partial<ProviderView>): CalendarView => ({ ...connected, providers: [{ ...google, ...row }] });
const dead = withRow({ status: "needsReconnect", reason: "invalid_grant: Token has been expired or revoked." });
beforeEach(() => { vi.mocked(invoke).mockReset(); bus.handlers.clear(); });

describe("useCalendar", () => {
  it("reads the status once at mount and follows calendar:status", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(connected);
    const { result } = renderHook(() => useCalendar({ report: () => {} }));
    await settle();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("calendar_status_get");
    expect(result.current.view?.providers[0].status).toBe("connected");
    await act(async () => { bus.fire("calendar:status", dead); });
    expect(result.current.view?.providers[0].status).toBe("needsReconnect");
  });

  it("an event that arrives before the first get resolves wins over the get's older answer", async () => {
    let resolveGet!: (v: CalendarView) => void;
    vi.mocked(invoke).mockReturnValueOnce(new Promise((r) => { resolveGet = r; }));
    const { result } = renderHook(() => useCalendar({ report: () => {} }));
    await settle();
    await act(async () => { bus.fire("calendar:status", dead); });
    await act(async () => { resolveGet(connected); });
    expect(result.current.view?.providers[0].status).toBe("needsReconnect");
  });

  it("a non-object answer is no view (no section, no line)", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useCalendar({ report: () => {} }));
    await settle();
    expect(result.current.view).toBeNull();
  });

  it("connect/cancel/disconnect invoke their commands with the provider; update sends both switches", async () => {
    vi.mocked(invoke).mockResolvedValue(connected);
    const { result } = renderHook(() => useCalendar({ report: () => {} }));
    await settle();
    await act(async () => { result.current.connect("google"); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("calendar_connect", { provider: "google" });
    await act(async () => { result.current.cancel("google"); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("calendar_cancel_connect", { provider: "google" });
    await act(async () => { result.current.disconnect("google"); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("calendar_disconnect", { provider: "google" });
    await act(async () => { result.current.update({ attachAttendees: true }); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("calendar_settings_set", { promptEnabled: true, attachAttendees: true });
    expect(result.current.view?.attachAttendees).toBe(true);
  });

  it("a rejected command is a diagnostic, not a throw", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(connected).mockRejectedValueOnce(new Error("boom"));
    const report = vi.fn();
    const { result } = renderHook(() => useCalendar({ report }));
    await settle();
    await act(async () => { result.current.connect("google"); });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ type: "calendar_failed", data: expect.objectContaining({ command: "calendar_connect" }) }));
  });
});

describe("CalendarLine", () => {
  it("renders one line per provider needing reconnecting, naming it, and opens Settings", () => {
    const open = vi.fn();
    const { rerender } = render(<CalendarLine view={connected} t={t} onOpenSettings={open} />);
    expect(screen.queryByText("Google Calendar needs reconnecting")).toBeNull();
    rerender(<CalendarLine view={dead} t={t} onOpenSettings={open} />);
    fireEvent.click(screen.getByRole("button", { name: "Google Calendar needs reconnecting" }));
    expect(open).toHaveBeenCalledTimes(1);
    rerender(<CalendarLine view={{ ...dead, providers: [dead.providers[0], { ...google, provider: "other", label: "Other Calendar", status: "needsReconnect", reason: "x" }] }} t={t} onOpenSettings={open} />);
    expect(screen.getAllByRole("button")).toHaveLength(2);
    rerender(<CalendarLine view={null} t={t} onOpenSettings={open} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("CalendarSection", () => {
  const cbs = () => ({ t, onConnect: vi.fn(), onCancel: vi.fn(), onDisconnect: vi.fn(), onChange: vi.fn() });
  it("one row per provider: disconnected → Connect; connecting → Cancel; connected → the account, Disconnect and the two switches", () => {
    const c = cbs();
    const { rerender } = render(<CalendarSection view={withRow({ status: "disconnected", account: null })} {...c} />);
    expect(screen.queryByText("Calendar"), "no title of its own: the section's heading names it").toBeNull();
    expect(screen.getByText("Google Calendar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect Google Calendar" }));
    expect(c.onConnect).toHaveBeenCalledWith("google");
    expect(screen.queryByRole("switch")).toBeNull();
    rerender(<CalendarSection view={withRow({ status: "connecting", account: null })} {...c} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(c.onCancel).toHaveBeenCalledWith("google");
    rerender(<CalendarSection view={connected} {...c} />);
    expect(screen.getByText("Connected as kari@example.com")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Add attendees to the meeting record (names and emails; they sync with the meeting)" }));
    expect(c.onChange).toHaveBeenCalledWith({ attachAttendees: true });
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(c.onDisconnect).toHaveBeenCalledWith("google");
  });
  it("needs reconnecting: the reason and a Connect again button; no client: the build line", () => {
    const c = cbs();
    const { rerender } = render(<CalendarSection view={dead} {...c} />);
    expect(screen.getByText(/Needs reconnecting — invalid_grant/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect again" }));
    expect(c.onConnect).toHaveBeenCalledWith("google");
    rerender(<CalendarSection view={withRow({ configured: false, status: "unavailable" })} {...c} />);
    expect(screen.getByText("Not available in this build.")).toBeTruthy();
  });
  it("renders every provider Rust lists, not a fixed row", () => {
    const other: ProviderView = { ...google, provider: "other", label: "Other Calendar", status: "disconnected", account: null };
    render(<CalendarSection view={{ ...connected, providers: [google, other] }} {...cbs()} />);
    expect(screen.getByText("Google Calendar")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect Other Calendar" })).toBeTruthy();
  });
  it("a last error under a disconnected row (a keychain read failure) reads the plain line; Rust's text is not on screen", () => {
    render(<CalendarSection view={withRow({ status: "disconnected", account: null, lastError: "keychain: x" })} {...cbs()} />);
    expect(screen.getByText("The calendar could not be read last time. Arvid tries again by itself.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/keychain: x|Last error/);
  });
  it("a last error under a connected row reads the plain line; Rust's text is not on screen", () => {
    render(<CalendarSection view={withRow({ lastError: "503: busy" })} {...cbs()} />);
    expect(screen.getByText("The calendar could not be read last time. Arvid tries again by itself.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/503|busy|Last error/);
  });
});

describe("useCalendar: a row's last error goes to the log, once per new error", () => {
  it("reports calendar_failed with the provider and Rust's text when an error appears, not again for the same one", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(withRow({ lastError: "503: busy" }));
    const report = vi.fn();
    renderHook(() => useCalendar({ report }));
    await settle();
    await act(async () => { bus.fire("calendar:status", withRow({ lastError: "503: busy" })); });
    await act(async () => { bus.fire("calendar:status", withRow({ lastError: "keychain: x" })); });
    await act(async () => { bus.fire("calendar:status", withRow({ lastError: null })); });
    expect(report.mock.calls.map(([d]) => d)).toEqual([
      { type: "calendar_failed", data: { command: "calendar_sync", provider: "google", error: "503: busy" } },
      { type: "calendar_failed", data: { command: "calendar_sync", provider: "google", error: "keychain: x" } },
    ]);
  });
});

describe("SettingsModal → Calendar section", () => {
  const base = { serverUrl: "https://gw", token: "tok", gatewayLocked: false, t, onServerUrl: vi.fn(), onToken: vi.fn(), onClose: vi.fn(), detect: null, onDetect: vi.fn(), onUnmute: vi.fn(), onCalendarConnect: vi.fn(), onCalendarCancel: vi.fn(), onCalendarDisconnect: vi.fn(), onCalendar: vi.fn(), login: null, onLoginSignIn: vi.fn(), onLoginCancel: vi.fn(), onLoginSignOut: vi.fn() };
  it("renders nothing for the calendar without a view, and the section with one", () => {
    const { rerender } = render(<SettingsModal {...base} calendar={null} />);
    expect(screen.queryByText("Calendar")).toBeNull();
    rerender(<SettingsModal {...base} section="calendar" calendar={connected} />);
    const panel = screen.getByRole("tabpanel", { name: "Calendar" });
    expect(panel.contains(screen.getByText("Google Calendar"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(base.onCalendarDisconnect).toHaveBeenCalledWith("google");
  });

  it("on a computer without the calendar (Windows): no Calendar entry, no rows, and nothing says it is missing", () => {
    render(<SettingsModal {...base} section="calendar" calendar={{ ...connected, supported: false }} />);
    expect(screen.queryByRole("tab", { name: "Calendar" })).toBeNull();
    expect(screen.queryByText("Google Calendar")).toBeNull();
    expect(screen.queryByText("Not available on this computer.")).toBeNull();
    expect(screen.getByRole("tab", { name: "Account" }).getAttribute("aria-selected")).toBe("true");
  });
});
