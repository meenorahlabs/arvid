// @vitest-environment jsdom
// The setup import in the Account row (Direct mode): the empty state, the pick, the confirm, Cancel/Continue, errors,
// and the destination line. Props only, so no Tauri mock.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";
import { makeT } from "@/shell/i18n";
import type { LoginView, SetupDestination, SetupPreview } from "@/shell/login/useLogin";
import { LoginSection } from "@/shell/login/LoginSection";

const t = makeT("en");
const azure: SetupDestination = { vendor: "azure", host: "acme-arvid-ai.services.ai.azure.com", region: "swedencentral", project: null, provider: "microsoft", domain: "acme.com", tenantId: "t-1" };
const google: SetupDestination = { vendor: "google", host: null, region: "eu", project: "acme-arvid", provider: "google", domain: "acme.com", tenantId: null };
const base: LoginView = { supported: true, configured: true, status: "signedOut", name: null, email: null, reason: null, lastError: null };
const direct = (over: Partial<LoginView>): LoginView => ({ ...base, direct: true, provider: "microsoft", setup: { state: "ready", reason: null, destination: azure }, ...over });
const none = direct({ configured: false, status: "unavailable", provider: null, setup: { state: "none", reason: null, destination: null } });
const slices: number[][] = [];
const file = (name: string, text: string) => ({ name, text: async () => { throw new Error("read whole"); }, slice: (a: number, b: number) => { slices.push([a, b]); return { text: async () => text }; } }) as unknown as File;

function mount(v: LoginView, over: { check?: (f: unknown) => Promise<SetupPreview>; save?: (f: unknown) => Promise<void> } = {}) {
  const check = vi.fn(over.check ?? (async () => ({ destination: azure })));
  const save = vi.fn(over.save ?? (async () => {}));
  const onSignIn = vi.fn();
  const utils = render(<LoginSection view={v} t={t} onSignIn={onSignIn} onCancel={vi.fn()} onSignOut={vi.fn()} onCheck={check} onSave={save} />);
  return { check, save, onSignIn, ...utils };
}
const pick = (files: File[]) => fireEvent.change(screen.getByTestId("setup-files"), { target: { files } });
const picked = () => pick([file("ai.json", "A"), file("oauth-clients.json", "B")]);

describe("empty state", () => {
  it("shows the sentence and Import setup files…, and no sign-in button", () => {
    mount(none);
    expect(screen.getByText("Arvid uses your company's own Google Cloud or Azure. Your IT person gives you two setup files.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Import setup files…" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
  });
  it("invalid: the reason and Import", () => {
    mount(direct({ configured: false, status: "unavailable", setup: { state: "invalid", reason: "ai.json: not valid JSON", destination: null } }));
    expect(screen.getByText("ai.json: not valid JSON")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Import setup files…" })).not.toBeNull();
  });
});

describe("ready", () => {
  it("Azure: the destination line and exactly one button, with the Microsoft text", () => {
    mount(direct({}));
    expect(screen.getByText("Azure AI at acme-arvid-ai.services.ai.azure.com in Sweden Central · directory acme.com (t-1)")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).not.toBeNull();
    expect(screen.getAllByRole("button").filter((b) => /Sign in/.test(b.textContent ?? ""))).toHaveLength(1);
  });
  it("Azure without a domain: the tenant id alone names the directory", () => {
    mount(direct({ setup: { state: "ready", reason: null, destination: { ...azure, domain: null } } }));
    expect(screen.getByText("Azure AI at acme-arvid-ai.services.ai.azure.com in Sweden Central · directory t-1")).not.toBeNull();
  });
  it("Google: the Google button", () => {
    mount(direct({ provider: "google", setup: { state: "ready", reason: null, destination: google } }));
    expect(screen.getByText("Google Cloud project acme-arvid in the EU · acme.com")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Sign in with Google" })).not.toBeNull();
  });
  it("signing in: waits for Microsoft", () => {
    mount(direct({ status: "signingIn" }));
    expect(screen.getByText("Waiting for Microsoft in your browser…")).not.toBeNull();
  });
  it("the destination shows while signed in, with no import link", () => {
    mount(direct({ status: "signedIn", name: "Kari", email: "kari@acme.com" }));
    expect(screen.getByText(/acme-arvid-ai\.services\.ai\.azure\.com/)).not.toBeNull();
    expect(screen.getByText("Signed in as Kari · kari@acme.com")).not.toBeNull();
    expect(screen.queryByText("Use other setup files…")).toBeNull();
    expect(screen.queryByTestId("setup-files")).toBeNull();
  });
  it("signed out and needs-sign-in show the quiet link; loading and signing in do not", () => {
    const { rerender } = mount(direct({}));
    expect(screen.getByText("Use other setup files…")).not.toBeNull();
    const cbs = { t, onSignIn: vi.fn(), onCancel: vi.fn(), onSignOut: vi.fn(), onCheck: vi.fn(), onSave: vi.fn() };
    rerender(<LoginSection view={direct({ status: "needsSignIn", reason: "r" })} {...cbs} />);
    expect(screen.getByText("Use other setup files…")).not.toBeNull();
    rerender(<LoginSection view={direct({ status: "signingIn" })} {...cbs} />);
    expect(screen.queryByText("Use other setup files…")).toBeNull();
    rerender(<LoginSection view={direct({ status: "loading" })} {...cbs} />);
    expect(screen.queryByText("Use other setup files…")).toBeNull();
  });
  it("the link runs the same import", async () => {
    const m = mount(direct({}));
    picked();
    await screen.findByRole("button", { name: "Continue" });
    expect(m.check).toHaveBeenCalledTimes(1);
  });
});

const arvid: SetupDestination = { vendor: "arvid", host: "gw.example.test", region: null, project: null, provider: "none", domain: null, tenantId: null };

describe("an Arvid account file", () => {
  it("one picked file shows where meetings go and that the file can be deleted; Continue saves it", async () => {
    const m = mount(none, { check: async () => ({ destination: arvid }) });
    pick([file("account.json", "ACCOUNT")]);
    await screen.findByRole("button", { name: "Continue" });
    expect(m.check).toHaveBeenCalledWith([{ name: "account.json", text: "ACCOUNT" }]);
    expect(screen.getByText("Your meetings will go to your Arvid account. The key in the file is kept safely on this computer, so you can delete the file after Continue. Only continue if this file comes from your Arvid account.")).not.toBeNull();
    expect(screen.queryByText(/Only continue if your IT person/)).toBeNull();
    expect(m.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(m.save).toHaveBeenCalledWith([{ name: "account.json", text: "ACCOUNT" }]));
  });
  it("a file that names the account's website says Connect comes next and says nothing about a key", async () => {
    mount(none, { check: async () => ({ destination: arvid, site: "account.example.test" }) });
    pick([file("account.json", "SITE")]);
    await screen.findByRole("button", { name: "Continue" });
    expect(screen.getByText("Your meetings will go to the Arvid account at example.test. After Continue, press Connect to Arvid account: your browser opens example.test so you can allow this computer. Only continue if this file comes from your Arvid account.")).not.toBeNull();
    expect(screen.queryByText(/The key in the file/)).toBeNull();
  });
  it("the Account row names the account and offers no Import button and no sign-in", () => {
    mount(direct({ configured: false, status: "unavailable", provider: null, setup: { state: "account", reason: null, destination: arvid } }));
    expect(screen.getByText("Arvid account")).not.toBeNull();
    expect(screen.getByText("Use other setup files…")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Import setup files…" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
    expect(screen.queryByText("Not available in this build.")).toBeNull();
  });
});

describe("the import", () => {
  it("two picked files go to setup_check together; the confirm shows host, region and domain", async () => {
    const m = mount(none);
    picked();
    await screen.findByRole("button", { name: "Continue" });
    expect(m.check).toHaveBeenCalledWith([{ name: "ai.json", text: "A" }, { name: "oauth-clients.json", text: "B" }]);
    expect(screen.getByText("Your meetings will be processed by Azure AI at acme-arvid-ai.services.ai.azure.com in Sweden Central. You sign in through directory acme.com (t-1). Only continue if your IT person sent you these files.")).not.toBeNull();
    expect(m.save).not.toHaveBeenCalled();
  });
  it("Google confirm wording", async () => {
    mount(none, { check: async () => ({ destination: google }) });
    picked();
    await screen.findByRole("button", { name: "Continue" });
    expect(screen.getByText("Your meetings will be processed by Google Cloud project acme-arvid in the EU, signing in with acme.com. Only continue if your IT person sent you these files.")).not.toBeNull();
  });
  it("Cancel does not save", async () => {
    const m = mount(none);
    picked();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(m.save).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Import setup files…" })).not.toBeNull();
  });
  it("Continue saves the same files", async () => {
    const m = mount(none);
    picked();
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await waitFor(() => expect(m.save).toHaveBeenCalledWith([{ name: "ai.json", text: "A" }, { name: "oauth-clients.json", text: "B" }]));
  });
  it("a check refusal shows as one line, and nothing is saved", async () => {
    const m = mount(none, { check: async () => { throw "Pick both setup files: ai.json and oauth-clients.json"; } });
    picked();
    expect(await screen.findByText("Pick both setup files: ai.json and oauth-clients.json")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(m.save).not.toHaveBeenCalled();
  });
  it("a save refusal shows as one line", async () => {
    mount(none, { save: async () => { throw "Arvid is still removing the old sign-in. Try again in a moment"; } });
    picked();
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Arvid is still removing the old sign-in. Try again in a moment")).not.toBeNull();
  });
  it("reads each file only up to one byte over Rust's 64 KiB cap", async () => {
    slices.length = 0;
    mount(none);
    picked();
    await screen.findByRole("button", { name: "Continue" });
    expect(slices).toEqual([[0, 64 * 1024 + 1], [0, 64 * 1024 + 1]]);
  });
  it("focuses Cancel, not Continue, when the confirm appears, and announces it politely", async () => {
    mount(none);
    picked();
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    // The focus moves in an effect that runs just after the confirm step is drawn, not at the same moment, so it is
    // waited for (at most Testing Library's default second) rather than read at once.
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    expect(screen.getByText(/Your meetings will be processed/).getAttribute("aria-live")).toBe("polite");
  });
  it("an error line is announced politely", async () => {
    mount(none, { check: async () => { throw "bad"; } });
    picked();
    expect((await screen.findByText("bad")).getAttribute("aria-live")).toBe("polite");
  });
  it("after Continue the row says it is saving until setup_save resolves; no second import starts and a save error shows once", async () => {
    let fail: (e: string) => void = () => {};
    const m = mount(none, { save: () => new Promise<void>((_, rej) => { fail = rej; }) });
    picked();
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Saving the setup files…")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Import setup files…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    await act(async () => { fail("Sign out first, then import new setup files"); });
    expect(screen.getByText("Sign out first, then import new setup files")).not.toBeNull();
    expect(screen.queryByText("Saving the setup files…")).toBeNull();
    expect(m.save).toHaveBeenCalledTimes(1);
  });
  it("the picker takes several json files", () => {
    mount(none);
    const input = screen.getByTestId("setup-files") as HTMLInputElement;
    expect(input.multiple).toBe(true);
    expect(input.accept).toBe(".json,application/json");
  });
});

describe("where meetings are stored", () => {
  const storage = { account: "acmearvidmeetings", container: "meetings" };
  const LINE = "Meetings are stored in acmearvidmeetings / meetings";
  it("the confirm step shows the storage line, and no line without storage", async () => {
    mount(none, { check: async () => ({ destination: { ...azure, storage } }) });
    picked();
    await screen.findByRole("button", { name: "Continue" });
    expect(screen.getByText(LINE)).not.toBeNull();
    cleanup();
    mount(none, { check: async () => ({ destination: { ...azure, storage: null } }) });
    picked();
    await screen.findByRole("button", { name: "Continue" });
    expect(screen.queryByText(/Meetings are stored in/)).toBeNull();
  });
  it("the Account row shows it signed out and signed in, and not when storage is null", () => {
    const dest = (s: typeof storage | null) => ({ state: "ready" as const, reason: null, destination: { ...azure, storage: s } });
    const cbs = { t, onSignIn: vi.fn(), onCancel: vi.fn(), onSignOut: vi.fn(), onCheck: vi.fn(), onSave: vi.fn() };
    const { rerender } = mount(direct({ setup: dest(storage) }));
    expect(screen.getByText(LINE)).not.toBeNull();
    rerender(<LoginSection view={direct({ status: "signedIn", name: "Kari", email: "kari@example.com", setup: dest(storage) })} {...cbs} />);
    expect(screen.getByText(LINE)).not.toBeNull();
    rerender(<LoginSection view={direct({ status: "signedIn", name: "Kari", email: "kari@example.com", setup: dest(null) })} {...cbs} />);
    expect(screen.queryByText(/Meetings are stored in/)).toBeNull();
  });
});
