// @vitest-environment jsdom
// Settings → Account, the Arvid card's line under a failed Connect or
// Disconnect. Rust's plain Connect lines are shown as they are, with no "Last
// error:"; they are told from other text by an exact list, pinned here against
// the Rust source. Any other text says Arvid could not connect (after a
// Connect) or could not disconnect (after a Disconnect). The hook remembers
// which action failed and reports every failure, text and all, as a
// login_failed diagnostic: the log keeps what the screen drops. The quit and
// calendar lines' words, en and nb.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
import { invoke } from "@tauri-apps/api/core";
import { makeT, type Translate } from "@/shell/i18n";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { CONNECT_PLAIN } from "@/shell/login/connectError";
import { ArvidConnectRow } from "@/shell/login/ArvidConnectRow";
import { useArvidConnect, type ArvidConnect, type ArvidConnectView } from "@/shell/login/useArvidConnect";

afterEach(() => { cleanup(); });

const RUST = fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src-tauri/src/arvid_connect.rs"), "utf8");
const notConnected: ArvidConnectView = { site: "account.example.test", connected: false, connecting: false };
const connected: ArvidConnectView = { ...notConnected, connected: true };
const handle = (error: string, failed: "connect" | "disconnect" | null, view = notConnected): ArvidConnect => ({
  view, connecting: false, pending: false, error, failed, connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), openUrl: vi.fn(),
});
const card = () => screen.getByRole("group", { name: "Arvid" });
const nbT: Translate = (key: MessageKey, params?: Record<string, string | number>) =>
  (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
const CONNECT_FAILED = "Arvid could not connect. Press Connect again.";
const DISCONNECT_FAILED = "Arvid could not disconnect. Press Disconnect again.";
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("Rust's plain Connect lines: an exact list, pinned against arvid_connect.rs", () => {
  it("the list is the seven Connect answers and the four other plain action lines", () => {
    expect([...CONNECT_PLAIN].sort()).toEqual([
      "Arvid is already connecting",
      "Cancel the connect first, then disconnect",
      "No answer from the browser. Press Connect again",
      "Stop the meeting first, then connect",
      "Stop the meeting first, then disconnect",
      "The Arvid account did not accept this computer. Press Connect again",
      "The Arvid account sent no key. Press Connect again",
      "The Arvid account website could not be reached. Press Connect again",
      "The browser could not be opened",
      "The setup changed while connecting. Press Connect again",
      "This setup has no Arvid account website. Import the setup file from your Arvid account",
    ]);
  });

  it("each line is a string literal of arvid_connect.rs, word for word", () => {
    for (const line of CONNECT_PLAIN) expect(RUST, line).toContain(`"${line}"`);
  });

  it("Rust's technical refusals are not in the list", () => {
    for (const line of ["Direct mode is off", "Only the main window can connect to the Arvid account", "The account could not be read", "Arvid could not start the connect on this computer"]) {
      expect(RUST, line).toContain(`"${line}"`);
      expect(CONNECT_PLAIN, line).not.toContain(line);
    }
  });
});

describe("the card's line under a failed action (en)", () => {
  it("a plain line is shown as it is, after a Connect or a Disconnect, with no 'Last error:'", () => {
    for (const line of CONNECT_PLAIN) {
      for (const failed of ["connect", "disconnect"] as const) {
        const { unmount } = render(<ArvidConnectRow t={makeT("en")} connect={handle(line, failed)} />);
        expect(card().textContent, `${failed}: ${line}`).toContain(line);
        expect(card().textContent).not.toMatch(/Last error|could not (connect|disconnect)\. Press/);
        unmount();
      }
    }
  });

  it("any other text after a Connect: Arvid could not connect; the text is not on the card", () => {
    for (const error of ["Direct mode is off", "Only the main window can connect to the Arvid account", "The account could not be read", "SENTINEL tcp connect refused", "The browser could not be opened."]) {
      const { unmount } = render(<ArvidConnectRow t={makeT("en")} connect={handle(error, "connect")} />);
      expect(card().textContent, error).toContain(CONNECT_FAILED);
      expect(card().textContent, error).not.toContain(error);
      expect(card().textContent).not.toContain("Last error");
      unmount();
    }
  });

  it("any other text after a Disconnect: Arvid could not disconnect, the card still connected", () => {
    render(<ArvidConnectRow t={makeT("en")} connect={handle("SENTINEL keychain says no", "disconnect", connected)} />);
    expect(card().textContent).toContain(DISCONNECT_FAILED);
    expect(card().textContent).not.toContain("SENTINEL");
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("an error whose action is not known reads as a Connect", () => {
    render(<ArvidConnectRow t={makeT("en")} connect={handle("SENTINEL", null)} />);
    expect(card().textContent).toContain(CONNECT_FAILED);
  });
});

describe("words, en and nb", () => {
  it("en.ts and nb.ts hold the card's, the quit dialog's and the calendar's lines, key for key", () => {
    const ROWS: Array<[string, string, string]> = [
      ["shell.settings.arvidConnectFailed", CONNECT_FAILED, "Arvid fikk ikke koblet til. Trykk Koble til igjen."],
      ["shell.settings.arvidDisconnectFailed", DISCONNECT_FAILED, "Arvid fikk ikke koblet fra. Trykk Koble fra igjen."],
      ["shell.quit.failed", "Arvid could not quit. Try ⌘Q again, or Quit from the Dock.", "Arvid fikk ikke avsluttet. Prøv ⌘Q igjen, eller Avslutt fra Dock."],
      ["shell.settings.calendarLastError", "The calendar could not be read last time. Arvid tries again by itself.", "Kalenderen kunne ikke leses sist. Arvid prøver igjen av seg selv."],
    ];
    for (const [key, words, nbWords] of ROWS) {
      expect(en[key as MessageKey], key).toBe(words);
      expect(nb[key as MessageKey], key).toBe(nbWords);
      expect(`${words} ${nbWords}`, key).not.toMatch(/\{error\}|Last error/);
    }
  });

  it("nb: the card's two lines in Norwegian", () => {
    const { unmount } = render(<ArvidConnectRow t={nbT} connect={handle("SENTINEL", "connect")} />);
    expect(card().textContent).toContain("Arvid fikk ikke koblet til. Trykk Koble til igjen.");
    unmount();
    render(<ArvidConnectRow t={nbT} connect={handle("SENTINEL", "disconnect", connected)} />);
    expect(card().textContent).toContain("Arvid fikk ikke koblet fra. Trykk Koble fra igjen.");
  });
});

describe("useArvidConnect: which action failed, and the log keeps the text", () => {
  beforeEach(() => { vi.mocked(invoke).mockReset(); });

  it("a failed Connect: failed is connect, and login_failed carries the command and Rust's text", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => { if (cmd === "arvid_connect") throw "SENTINEL no browser"; return null; });
    const report = vi.fn();
    const { result } = renderHook(() => useArvidConnect({ login: null, report }));
    act(() => { result.current.connect(); });
    await flush();
    expect(result.current.error).toBe("SENTINEL no browser");
    expect(result.current.failed).toBe("connect");
    expect(report).toHaveBeenCalledWith({ type: "login_failed", data: { command: "arvid_connect", error: "SENTINEL no browser" } });
  });

  it("a failed Disconnect: failed is disconnect, and the Keychain's code reaches the log", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => { if (cmd === "arvid_disconnect") throw "keychain-remove:refused:-25244:svc.test"; return null; });
    const report = vi.fn();
    const { result } = renderHook(() => useArvidConnect({ login: null, report }));
    act(() => { result.current.disconnect(); });
    await flush();
    expect(result.current.failed).toBe("disconnect");
    expect(report).toHaveBeenCalledWith({ type: "login_failed", data: { command: "arvid_disconnect", error: "keychain-remove:refused:-25244:svc.test" } });
  });

  it("the next action clears the failure", async () => {
    let fail = true;
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "arvid_connect" && fail) throw "SENTINEL";
      return { site: "account.example.test", connected: true, connecting: false };
    });
    const { result } = renderHook(() => useArvidConnect({ login: null, report: vi.fn() }));
    act(() => { result.current.connect(); });
    await flush();
    expect(result.current.failed).toBe("connect");
    fail = false;
    act(() => { result.current.connect(); });
    await flush();
    expect(result.current.error).toBeNull();
    expect(result.current.failed ?? null).toBeNull();
  });
});
