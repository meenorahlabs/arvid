// @vitest-environment jsdom
// Home's setup panel: what stands before the first meeting, as one step in place of Start. The step comes from
// what the shell already knows (setupStep: the sign-in's view and the account's connect state); "connected" shows only
// after this session saw the account connect, until a meeting runs (useJustConnected). The panel says the step's
// words and calls the one action Settings already has; in "connected" it carries Home's own buttons. Home hides its
// header buttons while a panel shows.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { setupStep, useJustConnected, type SetupStep } from "@/shell/login/setupStep";
import { SetupPanel, type SetupActions } from "@/shell/home/SetupPanel";
import { HomeView } from "@/shell/home/HomeView";
import { makeT } from "@/shell/services";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import type { AccountConnectState, ModuleDefinition } from "@/shell/contract";
import type { LoginView } from "@/shell/login/useLogin";
import { stubShell } from "../../helpers/renderInShell";

afterEach(cleanup);

const t = makeT("en");
const src = (rel: string) => fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src", rel), "utf8");
function login(over: Partial<LoginView> = {}): LoginView {
  return { supported: true, configured: true, status: "signedIn", name: "Ann", email: "ann@example.com", reason: null, lastError: null, ...over };
}
const direct = (state: "none" | "invalid" | "ready" | "account", over: Partial<LoginView> = {}) =>
  login({ direct: true, setup: { state, reason: null, destination: null }, status: "signedOut", ...over });

describe("setupStep", () => {
  it("an account set up through its website: connect, wait, and connected only right after connecting", () => {
    expect(setupStep(null, "notConnected", false)).toEqual({ kind: "connect" });
    expect(setupStep(null, "connecting", false)).toEqual({ kind: "waiting" });
    expect(setupStep(null, "connected", true)).toEqual({ kind: "connected" });
    expect(setupStep(null, "connected", false)).toBeNull();
    expect(setupStep(direct("account", { status: "unavailable" }), "none", false)).toBeNull();
  });

  it("an own cloud: the setup files first, then the sign-in with its provider", () => {
    expect(setupStep(direct("none"), "none", false)).toEqual({ kind: "import" });
    expect(setupStep(direct("invalid"), "none", false)).toEqual({ kind: "import" });
    expect(setupStep(direct("ready"), "none", false)).toEqual({ kind: "signIn", provider: "google" });
    expect(setupStep(direct("ready", { provider: "microsoft", status: "needsSignIn" }), "none", false)).toEqual({ kind: "signIn", provider: "microsoft" });
    expect(setupStep(direct("ready", { status: "signingIn" }), "none", false)).toEqual({ kind: "signingIn" });
    expect(setupStep(direct("ready", { status: "signedIn" }), "none", false)).toBeNull();
  });

  it("the team build: sign in while signed out; nothing signed in, loading, or without the sign-in", () => {
    expect(setupStep(login({ status: "signedOut" }), "none", false)).toEqual({ kind: "signIn", provider: "google" });
    expect(setupStep(login({ status: "needsSignIn" }), "none", false)).toEqual({ kind: "signIn", provider: "google" });
    expect(setupStep(login({ status: "signingIn" }), "none", false)).toEqual({ kind: "signingIn" });
    for (const status of ["signedIn", "loading", "unavailable"] as const) expect(setupStep(login({ status }), "none", false), status).toBeNull();
    expect(setupStep(login({ status: "signedOut", supported: false }), "none", false)).toBeNull();
    expect(setupStep(null, "none", false)).toBeNull();
  });
});

describe("useJustConnected", () => {
  const run = (initial: AccountConnectState) => renderHook(({ a, busy }) => useJustConnected(a, busy), { initialProps: { a: initial, busy: false } });

  it("is true after this session saw the account connect, and a meeting ends it", () => {
    const h = run("notConnected");
    expect(h.result.current).toBe(false);
    h.rerender({ a: "connecting", busy: false });
    h.rerender({ a: "connected", busy: false });
    expect(h.result.current).toBe(true);
    h.rerender({ a: "connected", busy: true });
    expect(h.result.current).toBe(false);
    h.rerender({ a: "connected", busy: false });
    expect(h.result.current).toBe(false);
  });

  it("is false for an account that was connected when Arvid started", () => {
    const h = run("connected");
    h.rerender({ a: "connected", busy: false });
    expect(h.result.current).toBe(false);
    const n = run("none");
    n.rerender({ a: "connected", busy: false });
    expect(n.result.current).toBe(false);
  });
});

function panel(step: SetupStep, site: string | null = "arvid.help") {
  const actions: SetupActions = { onConnect: vi.fn(), onCancelConnect: vi.fn(), onSignIn: vi.fn(), onCancelSignIn: vi.fn(), onOpenSettings: vi.fn() };
  render(<SetupPanel step={step} site={site} buttons={<button type="button">Start meeting</button>} t={t} actions={actions} />);
  return actions;
}
const region = () => screen.getByRole("region");

describe("the panel", () => {
  it("connect: its words, the site, and Connect", () => {
    const a = panel({ kind: "connect" });
    expect(region().getAttribute("aria-label")).toBe("Connect this computer to get started");
    expect(within(region()).getByText(/your browser opens arvid\.help/)).toBeTruthy();
    fireEvent.click(within(region()).getByRole("button", { name: "Connect to Arvid account" }));
    expect(a.onConnect).toHaveBeenCalledTimes(1);
    expect(within(region()).queryByRole("button", { name: "Start meeting" })).toBeNull();
  });

  it("waiting: Allow in the browser, and Cancel stops the connect", () => {
    const a = panel({ kind: "waiting" }, null);
    expect(region().getAttribute("aria-label")).toBe("Allow this computer in your browser");
    expect(within(region()).getByText(/opened your account's website/)).toBeTruthy();
    expect(within(region()).getByRole("status").textContent).toBe("Waiting for the browser…");
    fireEvent.click(within(region()).getByRole("button", { name: "Cancel" }));
    expect(a.onCancelConnect).toHaveBeenCalledTimes(1);
    expect(a.onCancelSignIn).not.toHaveBeenCalled();
  });

  it("connected: Home's own buttons", () => {
    panel({ kind: "connected" });
    expect(region().getAttribute("aria-label")).toBe("This computer is connected");
    expect(within(region()).getByRole("button", { name: "Start meeting" })).toBeTruthy();
  });

  it("import: opens Settings; sign in: the provider's button; signing in: Cancel stops the sign-in", () => {
    const a = panel({ kind: "import" });
    fireEvent.click(within(region()).getByRole("button", { name: "Import setup files…" }));
    expect(a.onOpenSettings).toHaveBeenCalledTimes(1);
    cleanup();
    const b = panel({ kind: "signIn", provider: "microsoft" });
    fireEvent.click(within(region()).getByRole("button", { name: "Sign in with Microsoft" }));
    expect(b.onSignIn).toHaveBeenCalledTimes(1);
    cleanup();
    panel({ kind: "signIn", provider: "google" });
    expect(within(region()).getByRole("button", { name: "Sign in with Google" })).toBeTruthy();
    cleanup();
    const c = panel({ kind: "signingIn" });
    fireEvent.click(within(region()).getByRole("button", { name: "Cancel" }));
    expect(c.onCancelSignIn).toHaveBeenCalledTimes(1);
  });
});

describe("Home", () => {
  const WITH_START = {
    id: "capture", title: "Capture", icon: () => null, View: () => null,
    home: { primaryAction: { label: "capture.home.startMeeting", onInvoke: vi.fn() }, actions: [() => <button type="button">Add a recording</button>] },
  } as unknown as ModuleDefinition;
  const home = (setup?: ((b: React.ReactNode) => React.ReactNode) | null) =>
    render(<HomeView modules={[WITH_START]} navigate={() => {}} servicesFor={() => stubShell()} t={t} onOpenPlugin={() => {}} setup={setup} />);

  it("without a step: Start and Add a recording in the header", () => {
    home(null);
    const header = document.querySelector("header")!;
    expect(within(header).getAllByRole("button").map((b) => b.textContent)).toEqual(["Add a recording", "Start meeting"]);
  });

  it("with a step: the header has no buttons, and the panel is given them", () => {
    home((b) => <section aria-label="panel">{b}</section>);
    expect(within(document.querySelector("header")!).queryAllByRole("button")).toEqual([]);
    expect(within(screen.getByRole("region", { name: "panel" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["Add a recording", "Start meeting"]);
  });

  it("Shell builds the step from the sign-in and the connect state it already has, and hands it to Home", () => {
    const shell = src("shell/Shell.tsx");
    expect(shell).toContain("useHomeSetup({ view: login.view, signIn: login.signIn, cancelSignIn: login.cancel, connect: arvidConnect, busy: anyBusy, t, openSettings: openAccount })");
    expect(shell).toContain("setup={homeSetup}");
    expect(src("shell/home/useHomeSetup.tsx")).toContain("accountConnectState(connect)");
  });

  it("every new word has its Norwegian", () => {
    const keys = Object.keys(en).filter((k) => k.startsWith("shell.home.setup.")) as (keyof typeof en)[];
    expect(keys.length).toBe(14);
    for (const k of keys) {
      expect(nb[k as keyof typeof nb], k).toBeTruthy();
      expect(nb[k as keyof typeof nb], k).not.toBe(en[k]);
    }
  });
});
