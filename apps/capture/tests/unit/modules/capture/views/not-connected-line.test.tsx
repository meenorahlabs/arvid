// @vitest-environment jsdom
// The meeting screen's line for a Start refused because this computer is not connected to the Arvid account: plain
// words and the shell's own Connect beside them, "Connecting…" while it runs, and "Connected. Press Start." once a
// computer without a key is connected. A 401 keeps its own line. Without an account website there is no button.
import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { NotConnectedLine } from "@/modules/capture/views/not-connected-line";
import type { AccountConnectState } from "@/shell/contract";
import { nb } from "@/shell/i18n/nb";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { ShellServicesProvider } from "@/shell/services";

const RUST = "This computer is not connected to the Arvid account. Press Connect in Settings";
const NO_LONGER = "This computer is no longer connected to the Arvid account.";
const show = (kind: "not" | "noLonger", state: AccountConnectState, connect = vi.fn()) => {
  renderInShell(<NotConnectedLine kind={kind} error={kind === "not" ? RUST : NO_LONGER} />, { shell: stubShell({ account: { state, connect } }) });
  return connect;
};

describe("NotConnectedLine", () => {
  it("not connected: the plain words, never Rust's, and Connect starts the shell's connect", () => {
    const connect = show("not", "notConnected");
    expect(document.body.textContent).toContain("This computer is not connected to your Arvid account yet.");
    expect(document.body.textContent).not.toContain("Settings");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("while connecting: the button says Connecting… and cannot be pressed", () => {
    show("not", "connecting");
    expect((screen.getByRole("button", { name: "Connecting…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("once connected: 'Connected. Press Start.' and no button", () => {
    const connect = vi.fn();
    const shell = (state: AccountConnectState) => stubShell({ account: { state, site: null, connect, cancel: vi.fn() } });
    const { rerender } = renderInShell(<NotConnectedLine kind="not" error={RUST} />, { shell: shell("notConnected") });
    rerender(<ShellServicesProvider value={shell("connecting")}><NotConnectedLine kind="not" error={RUST} /></ShellServicesProvider>);
    rerender(<ShellServicesProvider value={shell("connected")}><NotConnectedLine kind="not" error={RUST} /></ShellServicesProvider>);
    expect(document.body.textContent).toBe("Connected. Press Start.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a status that still says connected when Rust refused is stale: the words and Connect, not 'Connected'", () => {
    const connect = show("not", "connected");
    expect(document.body.textContent).toContain("This computer is not connected to your Arvid account yet.");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("a 401: its own line with Connect, also while Rust holds a key", () => {
    const connect = show("noLonger", "connected");
    expect(document.body.textContent).toContain(NO_LONGER);
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("no account website (a key file): the words and no button", () => {
    show("not", "none");
    expect(document.body.textContent).toContain("This computer is not connected to your Arvid account yet.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("Norwegian words", () => {
    expect([nb["capture.start.notConnected"], nb["capture.start.connect"], nb["capture.start.connecting"], nb["capture.start.connectedNow"]])
      .toEqual(["Denne datamaskinen er ikke koblet til Arvid-kontoen din ennå.", "Koble til", "Kobler til…", "Koblet til. Trykk Start."]);
  });
});
