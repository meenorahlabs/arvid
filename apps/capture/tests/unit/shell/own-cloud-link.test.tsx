// @vitest-environment jsdom
// Settings → Account, Arvid account branch: under the Connect card a quieter "own cloud" block with a line, a
// short text, "See how it works" (opens <site>/own-cloud in the browser through the app's opener) and the
// existing "Use other setup files…" link. No site: no "See how it works".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({ site: null, connected: false, connecting: false })) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
import { openUrl } from "@tauri-apps/plugin-opener";
import { makeT } from "@/shell/i18n";
import { en } from "@/shell/i18n/en";
import type { LoginView, SetupDestination } from "@/shell/login/useLogin";
import { useArvidConnect, type ArvidConnect, type ArvidConnectView } from "@/shell/login/useArvidConnect";
import { LoginSection } from "@/shell/login/LoginSection";

afterEach(() => { cleanup(); });
beforeEach(() => { vi.mocked(openUrl).mockClear(); });

const t = makeT("en");
const SITE = "app.staging.arvid.help";
const dest: SetupDestination = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null };
const account: LoginView = { supported: true, configured: false, status: "unavailable", name: null, email: null, reason: null, lastError: null, direct: true, provider: null, setup: { state: "account", reason: null, destination: dest } };
const view = (site: string | null): ArvidConnectView => ({ site, connected: false, connecting: false });
const handle = (site: string | null): ArvidConnect => ({
  view: view(site), connecting: false, pending: false, error: null, connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), openUrl: vi.fn(),
});
const section = (connect: ArvidConnect, onCheck = vi.fn()) =>
  render(<LoginSection view={account} t={t} onSignIn={vi.fn()} onCancel={vi.fn()} onSignOut={vi.fn()} onCheck={onCheck} onSave={vi.fn()} connect={connect} />);

describe("own-cloud card in the Account section", () => {
  it("is its own card under the Connect card, quieter than it, with cloud icon, title, text, button and the setup-files link", () => {
    section(handle(SITE));
    const block = screen.getByRole("group", { name: "Your company's own Google Cloud or Azure" });
    expect(block.className).toMatch(/rounded-lg/);
    expect(block.className).toMatch(/\bp-3\b/);
    expect(block.className).not.toMatch(/primary/);
    expect(block.querySelector("svg.lucide-cloud")).not.toBeNull();
    expect(block.textContent).toContain("Your IT person can set Arvid up in your company's own cloud. Free to use.");
    const btn = screen.getByRole("button", { name: "See how it works" });
    expect(block.contains(btn)).toBe(true);
    expect(btn.getAttribute("data-variant")).toBe("outline");
    expect(block.contains(screen.getByText("Use other setup files…"))).toBe(true);
    const card = screen.getByRole("group", { name: "Arvid" });
    expect(card.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.contains(block)).toBe(false);
  });

  it("the button opens https://<host>/own-cloud", () => {
    const h = handle(`${SITE}/`);
    section(h);
    fireEvent.click(screen.getByRole("button", { name: "See how it works" }));
    expect(h.openUrl).toHaveBeenCalledWith(`https://${SITE}/own-cloud`);
  });

  it("localhost uses http", () => {
    const h = handle("localhost:3000");
    section(h);
    fireEvent.click(screen.getByRole("button", { name: "See how it works" }));
    expect(h.openUrl).toHaveBeenCalledWith("http://localhost:3000/own-cloud");
  });

  it("hosts that merely contain localhost open https", () => {
    for (const host of ["localhost.example.test", "mylocalhost.com"]) {
      const h = handle(host);
      section(h);
      fireEvent.click(screen.getByRole("button", { name: "See how it works" }));
      expect(h.openUrl).toHaveBeenCalledWith(`https://${host}/own-cloud`);
      cleanup();
    }
  });

  it("no site: no card at all, only Use other setup files…", () => {
    section(handle(null));
    expect(screen.queryByRole("group", { name: "Your company's own Google Cloud or Azure" })).toBeNull();
    expect(screen.queryByRole("button", { name: "See how it works" })).toBeNull();
    expect(screen.getByText("Use other setup files…")).not.toBeNull();
  });

  it("Use other setup files… still opens the file picker", () => {
    section(handle(SITE));
    const input = screen.getByTestId("setup-files") as HTMLInputElement;
    const click = vi.spyOn(input, "click");
    fireEvent.click(screen.getByText("Use other setup files…"));
    expect(click).toHaveBeenCalled();
  });

  it("every new key is in en", () => {
    for (const k of ["shell.settings.ownCloudTitle", "shell.settings.ownCloudText", "shell.settings.ownCloudLink"]) expect(en).toHaveProperty(k);
  });
});

describe("useArvidConnect.openUrl", () => {
  it("hands the address to the app's opener (plugin-opener)", () => {
    const { result } = renderHook(() => useArvidConnect({ login: null, report: () => {} }));
    result.current.openUrl("https://x.test/own-cloud");
    expect(openUrl).toHaveBeenCalledWith("https://x.test/own-cloud");
  });
});
