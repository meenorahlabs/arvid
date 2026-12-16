// @vitest-environment jsdom
// The app names an Arvid account only by its site's short name: the last two
// labels of the site's host ("https://app.staging.arvid.help" → "arvid.help").
// The six texts that name an account (the sidebar line, Settings' destination
// line, the two confirm sentences, "Waiting for the browser", the connected
// card) show it and never the server's host or "https://"; a key-file setup
// (no site) says "Arvid account" with no name. The own-cloud Azure and Google
// lines keep their host, project and region. The full host stays in the setup
// files and the servers' logs; the app's traces never carried it.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { makeT } from "@/shell/i18n";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import type { LoginView, SetupDestination, SetupPreview } from "@/shell/login/useLogin";
import type { ArvidConnect, ArvidConnectView } from "@/shell/login/useArvidConnect";
import { shortSiteName } from "@/shell/login/siteName";
import { AccountLine } from "@/shell/login/AccountLine";
import { ArvidConnectRow } from "@/shell/login/ArvidConnectRow";
import { LoginSection } from "@/shell/login/LoginSection";
import { destinationText } from "@/shell/login/SetupImport";

afterEach(() => { cleanup(); });

const t = makeT("en");
const SERVER_HOST = "arvid-q4tz.fly.example.test";
const SITE = "app.staging.arvid.help";
const dest: SetupDestination = { vendor: "arvid", host: SERVER_HOST, region: null, project: null, provider: "none", domain: null, tenantId: null };
const account: LoginView = {
  supported: true, configured: false, status: "unavailable", name: null, email: null, reason: null, lastError: null,
  direct: true, provider: null, setup: { state: "account", reason: null, destination: dest },
};
const none: LoginView = { ...account, setup: { state: "none", reason: null, destination: null } };
const handle = (view: ArvidConnectView | null, over: Partial<ArvidConnect> = {}): ArvidConnect => ({
  view, connecting: false, pending: false, error: null, connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), openUrl: vi.fn(), ...over,
});
/** Nothing of the server's host, the site's full host or a scheme. */
function noAddress(text: string) {
  expect(text).not.toContain(SERVER_HOST);
  expect(text).not.toContain("fly.");
  expect(text).not.toContain("app.staging");
  expect(text).not.toContain("https://");
}
const file = (name: string, text: string) => ({ name, slice: () => ({ text: async () => text }) }) as unknown as File;
async function confirmOf(preview: SetupPreview): Promise<string> {
  render(<LoginSection view={none} t={t} onSignIn={vi.fn()} onCancel={vi.fn()} onSignOut={vi.fn()} onCheck={async () => preview} onSave={vi.fn(async () => {})} />);
  fireEvent.change(screen.getByTestId("setup-files"), { target: { files: [file("account.json", "ACCOUNT")] } });
  await screen.findByRole("button", { name: "Continue" });
  return document.querySelector('p[aria-live="polite"]')!.textContent ?? "";
}

describe("shortSiteName: the last two labels of the site's host", () => {
  const ROWS: Array<[string | null | undefined, string | null]> = [
    ["app.staging.arvid.help", "arvid.help"],
    ["https://app.staging.arvid.help", "arvid.help"],
    ["https://arvid.help", "arvid.help"],
    ["arvid.help", "arvid.help"],
    ["  https://App.Staging.Arvid.Help/  ", "arvid.help"],
    ["https://app.staging.arvid.help:8443/account/billing?x=1#y", "arvid.help"],
    ["app.staging.arvid.help.", "arvid.help"],
    ["account.example.test", "example.test"],
    ["localhost:3000", "localhost"],
    ["", null],
    ["   ", null],
    ["https://", null],
    [null, null],
    [undefined, null],
  ];
  for (const [site, want] of ROWS) {
    it(`${JSON.stringify(site)} → ${JSON.stringify(want)}`, () => { expect(shortSiteName(site)).toBe(want); });
  }
});

describe("the six texts", () => {
  it("the sidebar line: 'Arvid account at arvid.help'", () => {
    render(<AccountLine view={account} site={SITE} t={t} onOpenSettings={vi.fn()} />);
    const button = screen.getByRole("button");
    expect(button.textContent).toBe("Arvid account at arvid.help");
    noAddress(document.body.textContent ?? "");
  });

  it("the sidebar line of a setup without a site: 'Arvid account', no name", () => {
    render(<AccountLine view={account} t={t} onOpenSettings={vi.fn()} />);
    expect(screen.getByRole("button").textContent).toBe("Arvid account");
  });

  it("Settings' destination line and the connected card: arvid.help, and no address anywhere in the section", () => {
    render(<LoginSection view={account} t={t} onSignIn={vi.fn()} onCancel={vi.fn()} onSignOut={vi.fn()} onCheck={vi.fn()} onSave={vi.fn()}
      connect={handle({ site: SITE, connected: true, connecting: false })} />);
    expect(screen.getByText("Arvid account at arvid.help")).not.toBeNull();
    expect(screen.getByText("arvid.help")).not.toBeNull();
    noAddress(document.body.textContent ?? "");
  });

  it("Settings' destination line of a setup without a site: 'Arvid account'", () => {
    render(<LoginSection view={account} t={t} onSignIn={vi.fn()} onCancel={vi.fn()} onSignOut={vi.fn()} onCheck={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByText("Arvid account")).not.toBeNull();
    noAddress(document.body.textContent ?? "");
  });

  it("the confirm sentence of a file that names the site", async () => {
    const text = await confirmOf({ destination: dest, site: SITE });
    expect(text).toBe("Your meetings will go to the Arvid account at arvid.help. After Continue, press Connect to Arvid account: your browser opens arvid.help so you can allow this computer. Only continue if this file comes from your Arvid account.");
    noAddress(text);
  });

  it("the confirm sentence of a key file (no site): your Arvid account, no name", async () => {
    const text = await confirmOf({ destination: dest });
    expect(text).toBe("Your meetings will go to your Arvid account. The key in the file is kept safely on this computer, so you can delete the file after Continue. Only continue if this file comes from your Arvid account.");
    noAddress(text);
  });

  it("'Waiting for the browser' names arvid.help", () => {
    render(<ArvidConnectRow t={t} connect={handle({ site: SITE, connected: false, connecting: true }, { connecting: true, pending: true })} />);
    expect(screen.getByText("Waiting for the browser. Allow this computer on arvid.help.")).not.toBeNull();
    noAddress(document.body.textContent ?? "");
  });

  it("the connected card names arvid.help, also when Rust sends the site with its scheme", () => {
    render(<ArvidConnectRow t={t} connect={handle({ site: `https://${SITE}`, connected: true, connecting: false })} />);
    expect(screen.getByText("arvid.help")).not.toBeNull();
    noAddress(document.body.textContent ?? "");
  });
});

describe("what keeps its address", () => {
  it("the own-cloud Azure and Google lines keep their host, project and region", () => {
    const azure: SetupDestination = { vendor: "azure", host: "acme-arvid-ai.services.ai.azure.com", region: "swedencentral", project: null, provider: "microsoft", domain: "acme.com", tenantId: "t-1" };
    const google: SetupDestination = { vendor: "google", host: null, region: "eu", project: "acme-arvid", provider: "google", domain: "acme.com", tenantId: null };
    expect(destinationText(t, azure, "Destination")).toBe("Azure AI at acme-arvid-ai.services.ai.azure.com in Sweden Central · directory acme.com (t-1)");
    expect(destinationText(t, google, "Destination")).toBe("Google Cloud project acme-arvid in the EU · acme.com");
    expect(destinationText(t, azure, "Confirm")).toContain("acme-arvid-ai.services.ai.azure.com");
  });
});

describe("the wiring and the words", () => {
  it("the Shell hands the account's site to the sidebar line", () => {
    const shell = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/shell/Shell.tsx"), "utf8");
    expect(shell).toContain("<AccountLine view={login.view} site={arvidConnect.view?.site ?? null} connect={arvidConnect} t={t} onOpenSettings={openSettings} />");
  });

  it("every new or reworded text has its Norwegian words, and none names a host", () => {
    const keys = ["shell.sidebar.accountArvidPlain", "shell.settings.loginSetupDestinationArvidPlain", "shell.settings.loginSetupConfirmArvid"] as const;
    expect(keys.map((k) => en[k])).toEqual([
      "Arvid account",
      "Arvid account",
      "Your meetings will go to your Arvid account. The key in the file is kept safely on this computer, so you can delete the file after Continue. Only continue if this file comes from your Arvid account.",
    ]);
    expect(keys.map((k) => nb[k])).toEqual([
      "Arvid-konto",
      "Arvid-konto",
      "Møtene dine går til Arvid-kontoen din. Nøkkelen i filen blir lagret trygt på denne datamaskinen, så du kan slette filen etter at du har trykket Fortsett. Fortsett bare hvis filen kommer fra din Arvid-konto.",
    ]);
  });
});
