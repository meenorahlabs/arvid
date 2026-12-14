// @vitest-environment jsdom
// A Disconnect the Keychain refused, in the Arvid account's card (Settings →
// Account). Rust answers a fixed form with the class, the Keychain's code and
// the build's own service name: `keychain-remove:refused:<code>:<service>`
// (the codes an item saved by an earlier, differently signed Arvid build
// gets), `keychain-remove:other:<code>:<service>` (any other code) or
// `keychain-remove:none` (no code: Windows, a failed thread). The card draws
// it in words, with no code number (the code goes to the log with the form,
// connect-error.test.tsx): the one Terminal line that removes the item, then
// "press Disconnect again"; with no code, the plain sentence. No line of the
// card starts with "Last error:". The service here is made up; the real one
// comes from the build.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { makeT, type Translate } from "@/shell/i18n";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import type { ArvidConnect, ArvidConnectView } from "@/shell/login/useArvidConnect";
import { ArvidConnectRow } from "@/shell/login/ArvidConnectRow";
import { readRemoveKeyError } from "@/shell/login/removeKeyError";

afterEach(() => { cleanup(); });

const SERVICE = "svc.test";
const COMMAND = "security delete-generic-password -s svc.test -a arvid-account";
const connected: ArvidConnectView = { site: "account.example.test", connected: true, connecting: false };
const handle = (error: string): ArvidConnect => ({
  view: connected, connecting: false, pending: false, error, failed: "disconnect", connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), openUrl: vi.fn(),
});
const card = () => screen.getByRole("group", { name: "Arvid" });
/** The card's text, and the command in its own code element (or null). */
const errorLine = () => ({ text: card().textContent ?? "", command: card().querySelector("code")?.textContent ?? null });
const nbT: Translate = (key: MessageKey, params?: Record<string, string | number>) =>
  (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));

const REFUSED_EN = "Arvid could not remove its key from the Keychain. An earlier Arvid build probably saved it. Open Terminal, run this line, then press Disconnect again:";
const OTHER_EN = "Arvid could not remove its key from the Keychain. Open Terminal, run this line, then press Disconnect again:";
const NONE_EN = "The key could not be removed from this computer. Press Disconnect again.";
const REFUSED_NB = "Arvid fikk ikke fjernet nøkkelen sin fra nøkkelringen. En tidligere Arvid-versjon har trolig lagret den. Åpne Terminal, kjør denne linjen, og trykk Koble fra igjen:";
const OTHER_NB = "Arvid fikk ikke fjernet nøkkelen sin fra nøkkelringen. Åpne Terminal, kjør denne linjen, og trykk Koble fra igjen:";
const NONE_NB = "Nøkkelen kunne ikke fjernes fra denne datamaskinen. Trykk Koble fra igjen.";
/** A code number on the card, in any form. */
const CODE = /\(code|\(kode|-?\d{2,}|−\d/;

describe("readRemoveKeyError: Rust's form, read strictly", () => {
  const ROWS: Array<[string, unknown]> = [
    ["keychain-remove:refused:-25293:svc.test", { kind: "refused", code: "-25293", service: SERVICE }],
    ["keychain-remove:refused:-25244:svc.test", { kind: "refused", code: "-25244", service: SERVICE }],
    ["keychain-remove:other:-61:svc.test", { kind: "other", code: "-61", service: SERVICE }],
    ["keychain-remove:other:-2147483648:svc.test.dev", { kind: "other", code: "-2147483648", service: "svc.test.dev" }],
    ["keychain-remove:none", { kind: "none" }],
    ["The key could not be removed from this computer", null],
    ["keychain-remove:refused:abc:svc.test", null],
    ["keychain-remove:refused:-25293:", null],
    ["keychain-remove:refused:-25293:svc test", null],
    ["keychain-remove:refused:-25293:svc.test;x", null],
    ["keychain-remove:other:-61:$(x)", null],
    ["keychain-remove:other:-61:svc.test:more", null],
    ["keychain-remove:bogus:-1:svc.test", null],
    ["keychain-remove:none:-1", null],
    [" keychain-remove:none", null],
    ["keychain-remove:refused:−25293:svc.test", null],
  ];
  for (const [error, want] of ROWS) {
    it(JSON.stringify(error), () => { expect(readRemoveKeyError(error)).toEqual(want); });
  }
  it("a code of 10 digits reads, 11 do not; a service of 200 characters reads, 201 do not", () => {
    expect(readRemoveKeyError("keychain-remove:other:-2147483648:svc.test")).toEqual({ kind: "other", code: "-2147483648", service: "svc.test" });
    expect(readRemoveKeyError("keychain-remove:other:-21474836480:svc.test")).toBeNull();
    expect(readRemoveKeyError(`keychain-remove:refused:-25293:${"s".repeat(200)}`)).toEqual({ kind: "refused", code: "-25293", service: "s".repeat(200) });
    expect(readRemoveKeyError(`keychain-remove:refused:-25293:${"s".repeat(201)}`)).toBeNull();
  });
});

describe("the card draws Rust's form in words, with no code number (en)", () => {
  it("refused: why, the Terminal line in its own code element, then Disconnect again", () => {
    render(<ArvidConnectRow t={makeT("en")} connect={handle("keychain-remove:refused:-25293:svc.test")} />);
    const line = errorLine();
    expect(line.text).toContain(REFUSED_EN);
    expect(line.command).toBe(COMMAND);
    expect(line.text).not.toContain("keychain-remove");
    expect(line.text).not.toContain("Last error");
  });

  it("other: the same Terminal line, without the earlier-build sentence (every Mac code has a way out)", () => {
    render(<ArvidConnectRow t={makeT("en")} connect={handle("keychain-remove:other:-61:svc.test")} />);
    const line = errorLine();
    expect(line.text).toContain(OTHER_EN);
    expect(line.command).toBe(COMMAND);
    expect(line.text).not.toContain("earlier Arvid build");
    expect(line.text).not.toContain("Last error");
  });

  it("none: the plain sentence and no Terminal line", () => {
    render(<ArvidConnectRow t={makeT("en")} connect={handle("keychain-remove:none")} />);
    const line = errorLine();
    expect(line.text).toContain(NONE_EN);
    expect(line.command).toBeNull();
    expect(line.text).not.toContain("Terminal");
    expect(line.text).not.toContain("Last error");
  });

  it("the code is nowhere on the card, for the code the look met and any other", () => {
    for (const form of ["keychain-remove:refused:-25244:svc.test", "keychain-remove:refused:-25293:svc.test", "keychain-remove:other:-61:svc.test", "keychain-remove:other:-2147483648:svc.test"]) {
      const { unmount } = render(<ArvidConnectRow t={makeT("en")} connect={handle(form)} />);
      const text = (card().textContent ?? "").replace(COMMAND, "");
      expect(text, form).not.toMatch(CODE);
      unmount();
    }
  });

  it("a Connect line Rust writes is shown as it is; a form that does not read is the Disconnect line", () => {
    const sentence = "The Arvid account did not accept this computer. Press Connect again";
    const { unmount } = render(<ArvidConnectRow t={makeT("en")} connect={handle(sentence)} />);
    expect(errorLine().text).toContain(sentence);
    expect(errorLine().command).toBeNull();
    unmount();
    render(<ArvidConnectRow t={makeT("en")} connect={handle("keychain-remove:refused:abc:svc.test")} />);
    expect(errorLine().text).toContain("Arvid could not disconnect. Press Disconnect again.");
    expect(errorLine().text).not.toContain("keychain-remove");
    expect(errorLine().command).toBeNull();
  });

  it("the card stays connected with its Disconnect: nothing is forgotten while the key is on the computer", () => {
    render(<ArvidConnectRow t={makeT("en")} connect={handle("keychain-remove:refused:-25293:svc.test")} />);
    expect(within(card()).getByText("Connected")).toBeTruthy();
    expect(within(card()).getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });
});

describe("nb (authored, not registered)", () => {
  it("each form in Norwegian, with the same Terminal line and no code", () => {
    const rows: Array<[string, string, string | null]> = [
      ["keychain-remove:refused:-25293:svc.test", REFUSED_NB, COMMAND],
      ["keychain-remove:other:-61:svc.test", OTHER_NB, COMMAND],
      ["keychain-remove:none", NONE_NB, null],
    ];
    for (const [error, words, command] of rows) {
      const { unmount } = render(<ArvidConnectRow t={nbT} connect={handle(error)} />);
      expect(errorLine().text, error).toContain(words);
      expect(errorLine().command, error).toBe(command);
      expect(errorLine().text.replace(COMMAND, ""), error).not.toMatch(CODE);
      unmount();
    }
  });

  it("nb uses the Disconnect button's own label, never a second spelling", () => {
    const label = nb["shell.settings.arvidDisconnect"];
    expect(label).toBe("Koble fra");
    for (const key of ["shell.settings.arvidRemoveRefused", "shell.settings.arvidRemoveOther", "shell.settings.arvidRemoveNone"] as MessageKey[]) {
      expect(nb[key], key).toMatch(new RegExp(`[Tt]rykk ${label} igjen`));
    }
  });

  it("en.ts and nb.ts hold the words, key for key, with no {code}", () => {
    const EN: Array<[string, string]> = [
      ["shell.settings.arvidRemoveRefused", REFUSED_EN],
      ["shell.settings.arvidRemoveOther", OTHER_EN],
      ["shell.settings.arvidRemoveCommand", "security delete-generic-password -s {service} -a arvid-account"],
      ["shell.settings.arvidRemoveNone", NONE_EN],
    ];
    const NB: Array<[string, string]> = [
      ["shell.settings.arvidRemoveRefused", REFUSED_NB],
      ["shell.settings.arvidRemoveOther", OTHER_NB],
      ["shell.settings.arvidRemoveCommand", "security delete-generic-password -s {service} -a arvid-account"],
      ["shell.settings.arvidRemoveNone", NONE_NB],
    ];
    for (const [key, words] of EN) expect(en[key as MessageKey], key).toBe(words);
    for (const [key, words] of NB) expect(nb[key as MessageKey], key).toBe(words);
    for (const [key] of EN) expect(`${en[key as MessageKey]} ${nb[key as MessageKey]}`, key).not.toContain("{code}");
  });
});
