// @vitest-environment jsdom
// "Connect this computer" as step 1: shown only while this computer is not connected to the Arvid account (a website
// setup), with the shell's own connect and Cancel behind it; on the Add a recording page too. Nothing in the team build,
// on a key file or once connected.
import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { ConnectStep } from "@/modules/capture/views/connect-step";
import type { AccountConnectState } from "@/shell/contract";
import { nb } from "@/shell/i18n/nb";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { mountAddPage } from "../../../../helpers/addPage";

const account = (state: AccountConnectState, site: string | null = "arvid.help") => ({ state, site, connect: vi.fn(), cancel: vi.fn() });
const show = (a: ReturnType<typeof account>, numbered = false) => renderInShell(<ConnectStep numbered={numbered} />, { shell: stubShell({ account: a }) });

describe("ConnectStep", () => {
  it("not connected: the step names the site, and its button starts the shell's connect", () => {
    const a = account("notConnected");
    show(a, true);
    const step = screen.getByRole("region", { name: "Connect this computer" });
    expect(step.textContent).toContain("1");
    expect(step.textContent).toContain("Before your first meeting, connect this computer to your Arvid account at arvid.help. You do this once.");
    fireEvent.click(screen.getByRole("button", { name: "Connect to Arvid account" }));
    expect(a.connect).toHaveBeenCalledTimes(1);
  });

  it("while the browser is open: the waiting words, a button that waits, and Cancel", () => {
    const a = account("connecting");
    show(a);
    expect(document.body.textContent).toContain("Your browser has opened arvid.help. Press Allow there, and Arvid goes on by itself.");
    expect((screen.getByRole("button", { name: "Waiting for the browser…" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(a.cancel).toHaveBeenCalledTimes(1);
  });

  it("connected, no account website, and the team build: nothing", () => {
    for (const state of ["connected", "none"] as const) {
      const { container, unmount } = show(account(state));
      expect(container.innerHTML, state).toBe("");
      unmount();
    }
  });

  it("without a site name: the plain words, no address", () => {
    show(account("notConnected", null));
    expect(document.body.textContent).toContain("connect this computer to your Arvid account. You do this once.");
  });

  it("on the Add a recording page while not connected, and not once connected", () => {
    mountAddPage({ account: account("notConnected") });
    expect(screen.getByRole("region", { name: "Connect this computer" })).toBeTruthy();
    cleanup();
    mountAddPage({ account: account("connected") });
    expect(screen.queryByRole("region", { name: "Connect this computer" })).toBeNull();
  });

  it("Norwegian words", () => {
    expect([nb["capture.connect.title"], nb["capture.connect.button"], nb["capture.setup.connectFirst"]])
      .toEqual(["Koble til denne datamaskinen", "Koble til Arvid-konto", "Koble til denne datamaskinen først"]);
  });
});
