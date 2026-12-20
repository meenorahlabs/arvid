// @vitest-environment jsdom
// Settings → Meetings in Arvid Staging: "Copy my meetings from Arvid" with the choice "Copy: The last 30 days / All".
// Rust offers it only in Arvid Staging with its settings line on (`arvid_copy_offered`); a press asks `arvid_copy_run`
// with the choice and shows Rust's answer in one line under the button, with the choice the press was made with. The
// choice starts on The last 30 days each time Settings opens. While a meeting runs (a module reports busy) the button
// is disabled and the line says to wait. A copy's running state is a promise the test settles; nothing waits on a
// real timer. The Tauri modules are mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const fakes = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fakes.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { makeT } from "@/shell/i18n";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { SettingsModal } from "@/shell/settings/SettingsModal";
import { ARVID_COPY_OFFERED, ARVID_COPY_RUN, useArvidCopy, type ArvidCopy, type CopyResult } from "@/shell/settings/arvidCopy";
import { settingsProps } from "../../helpers/renderSettings";

beforeEach(() => { fakes.invoke.mockReset(); });
afterEach(() => { cleanup(); });

const FOLDER = { text: "~/Documents/Arvid Staging", open: vi.fn() };
const panel = () => document.getElementById("settings-panel-meetings") as HTMLElement;
const idle = (over: Partial<ArvidCopy> = {}): ArvidCopy => ({ copying: false, result: null, run: vi.fn(), ...over });
const modal = (arvidCopy: ArvidCopy | null | undefined, over: Record<string, unknown> = {}) => (
  <SettingsModal {...settingsProps({ section: "meetings", meetingsFolder: FOLDER, arvidCopy, ...over })} />
);
const group = () => within(panel()).getByRole("radiogroup", { name: "Copy:" });
const checked = () => (within(group()).getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked);
const disabled = () => (within(group()).getAllByRole("radio") as HTMLInputElement[]).map((r) => r.disabled);
const status = () => within(panel()).getByRole("status");
const copyButton = () => within(panel()).getByRole("button", { name: /^(Copy my meetings from Arvid|Copying…)$/ }) as HTMLButtonElement;
const runs = () => fakes.invoke.mock.calls.filter(([c]) => c === ARVID_COPY_RUN).map(([, a]) => a);

/** The shell's side: the hook as Shell holds it, and Settings drawn only while it is open. */
function Harness({ open, busy = false }: { open: boolean; busy?: boolean }) {
  const copy = useArvidCopy(open);
  return open ? modal(copy, { busy }) : null;
}

/** Rust: `arvid_copy_offered` answers `offered`; each `arvid_copy_run` waits until the test settles it. */
function rust(offered: unknown = true) {
  let settle: (answer: unknown) => void = () => {};
  fakes.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === ARVID_COPY_OFFERED) return offered;
    if (cmd === ARVID_COPY_RUN) return new Promise((r) => { settle = r; });
    throw new Error(`no such command in this test: ${cmd}`);
  });
  return { settle: (answer: unknown) => act(async () => { settle(answer); }) };
}

const LINES: Record<"en" | "nb", [CopyResult, string][]> = {
  en: [
    [{ since: "all", answer: { copied: 42, here: 0, failed: 0 } }, "Copied 42 meetings."],
    [{ since: "30d", answer: { copied: 1, here: 0, failed: 0 } }, "Copied 1 meeting."],
    [{ since: "30d", answer: { copied: 3, here: 9, failed: 1 } }, "Copied 3 meetings. 9 were already here. 1 could not be copied."],
    [{ since: "all", answer: { copied: 1, here: 1, failed: 2 } }, "Copied 1 meeting. 1 was already here. 2 could not be copied."],
    [{ since: "all", answer: { copied: 0, here: 5, failed: 1 } }, "5 were already here. 1 could not be copied."],
    [{ since: "all", answer: { copied: 0, here: 0, failed: 1 } }, "1 could not be copied."],
    [{ since: "all", answer: { copied: 0, here: 42, failed: 0 } }, "All of Arvid's meetings are already here."],
    [{ since: "30d", answer: { copied: 0, here: 12, failed: 0 } }, "All of Arvid's meetings from the last 30 days are already here."],
    [{ since: "30d", answer: "none" }, "Arvid has no meetings on this computer."],
    [{ since: "all", answer: "none" }, "Arvid has no meetings on this computer."],
    [{ since: "30d", answer: "noneRecent" }, "Arvid has no meetings from the last 30 days."],
    [{ since: "all", answer: "busy" }, "Wait until the meeting is done, then copy."],
    [{ since: "all", answer: "unreadable" }, "Arvid's meetings could not be read. Try again."],
    [{ since: "all", answer: "failed" }, "Arvid's meetings could not be read. Try again."],
  ],
  nb: [
    [{ since: "all", answer: { copied: 42, here: 0, failed: 0 } }, "Kopierte 42 møter."],
    [{ since: "30d", answer: { copied: 1, here: 0, failed: 0 } }, "Kopierte 1 møte."],
    [{ since: "30d", answer: { copied: 3, here: 9, failed: 1 } }, "Kopierte 3 møter. 9 var her fra før. 1 kunne ikke kopieres."],
    [{ since: "all", answer: { copied: 1, here: 1, failed: 2 } }, "Kopierte 1 møte. 1 var her fra før. 2 kunne ikke kopieres."],
    [{ since: "all", answer: { copied: 0, here: 5, failed: 1 } }, "5 var her fra før. 1 kunne ikke kopieres."],
    [{ since: "all", answer: { copied: 0, here: 0, failed: 1 } }, "1 kunne ikke kopieres."],
    [{ since: "all", answer: { copied: 0, here: 42, failed: 0 } }, "Alle møtene i Arvid er her allerede."],
    [{ since: "30d", answer: { copied: 0, here: 12, failed: 0 } }, "Alle møtene i Arvid fra de siste 30 dagene er her allerede."],
    [{ since: "30d", answer: "none" }, "Arvid har ingen møter på denne datamaskinen."],
    [{ since: "all", answer: "none" }, "Arvid har ingen møter på denne datamaskinen."],
    [{ since: "30d", answer: "noneRecent" }, "Arvid har ingen møter fra de siste 30 dagene."],
    [{ since: "all", answer: "busy" }, "Vent til møtet er ferdig, og kopier så."],
    [{ since: "all", answer: "unreadable" }, "Møtene i Arvid kunne ikke leses. Prøv igjen."],
    [{ since: "all", answer: "failed" }, "Møtene i Arvid kunne ikke leses. Prøv igjen."],
  ],
};
/** The two lines that ask the person to do something: amber. */
const ASKS = new Set([
  "Wait until the meeting is done, then copy.",
  "Arvid's meetings could not be read. Try again.",
  "Vent til møtet er ferdig, og kopier så.",
  "Møtene i Arvid kunne ikke leses. Prøv igjen.",
]);

describe("Settings → Meetings: Copy my meetings from Arvid", () => {
  it("draws nothing when Rust does not offer the copy, in a Meetings section that is drawn", () => {
    for (const arvidCopy of [null, undefined]) {
      const { unmount } = render(modal(arvidCopy));
      expect(within(panel()).getByText("Meetings are saved in: ~/Documents/Arvid Staging")).not.toBeNull();
      expect(within(panel()).queryByRole("button", { name: "Copy my meetings from Arvid" })).toBeNull();
      expect(within(panel()).queryByRole("radiogroup")).toBeNull();
      expect(within(panel()).queryByRole("status")).toBeNull();
      expect(panel().textContent).not.toMatch(/Copies the meetings from Arvid/);
      unmount();
    }
  });

  it("sits under 'Meetings are saved in' behind the same thin line: its line, Copy: with two round choices, the button as Open folder, one empty status line", () => {
    render(modal(idle()));
    const p = panel();
    const after = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const folder = within(p).getByText("Meetings are saved in: ~/Documents/Arvid Staging");
    const line = within(p).getByText("Copies the meetings from Arvid on this computer into this folder, so you can try them here. Arvid's own meetings stay as they are.");
    const part = line.parentElement as HTMLElement;
    expect(part.firstElementChild).toBe(line);
    expect(part.contains(folder)).toBe(false);
    expect(after(folder, part)).toBe(true);
    for (const c of ["border-t", "border-border/70", "pt-4"]) expect(part.classList.contains(c), c).toBe(true);
    expect(line.classList.contains("text-sm")).toBe(true);
    const g = within(part).getByRole("radiogroup", { name: "Copy:" });
    const radios = within(g).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.labels?.[0]?.textContent)).toEqual(["The last 30 days", "All"]);
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    expect(radios.every((r) => r.classList.contains("accent-foreground") && r.name !== "" && r.name === radios[0].name)).toBe(true);
    const button = within(part).getByRole("button", { name: "Copy my meetings from Arvid" });
    const open = within(p).getByRole("button", { name: "Open folder" });
    expect(button.className).toBe(open.className);
    expect(after(line, g) && after(g, button)).toBe(true);
    const s = within(part).getByRole("status");
    expect(after(button, s)).toBe(true);
    expect(s.textContent).toBe("");
    expect(s.classList.contains("text-sm")).toBe(true);
    expect(s.classList.contains("text-amber-700")).toBe(false);
  });

  it("starts on The last 30 days, sends the choice shown, and starts there again each time Settings opens", async () => {
    rust();
    const { rerender } = render(<Harness open />);
    await screen.findByRole("button", { name: "Copy my meetings from Arvid" });
    expect(checked()).toEqual([true, false]);
    fireEvent.click(within(group()).getByRole("radio", { name: "All" }));
    expect(checked()).toEqual([false, true]);
    rerender(<Harness open={false} />);
    rerender(<Harness open />);
    expect(checked()).toEqual([true, false]);
    await act(async () => { fireEvent.click(copyButton()); });
    expect(runs()).toEqual([{ since: "30d" }]);
  });

  it("a press: Copying…, the button and both choices disabled until Rust answers, then the line; All goes with the ask", async () => {
    const r = rust();
    render(<Harness open />);
    await screen.findByRole("button", { name: "Copy my meetings from Arvid" });
    fireEvent.click(within(group()).getByRole("radio", { name: "All" }));
    await act(async () => { fireEvent.click(copyButton()); });
    expect(runs()).toEqual([{ since: "all" }]);
    expect(copyButton().textContent).toBe("Copying…");
    expect(copyButton().disabled).toBe(true);
    expect(disabled()).toEqual([true, true]);
    expect(status().textContent).toBe("");
    fireEvent.click(copyButton());
    expect(runs()).toHaveLength(1);
    await r.settle({ copied: 42, here: 0, failed: 0 });
    expect(status().textContent).toBe("Copied 42 meetings.");
    expect(copyButton().textContent).toBe("Copy my meetings from Arvid");
    expect(copyButton().disabled).toBe(false);
    expect(disabled()).toEqual([false, false]);
    expect(checked()).toEqual([false, true]);
    expect([ARVID_COPY_OFFERED, ARVID_COPY_RUN]).toEqual(["arvid_copy_offered", "arvid_copy_run"]);
  });

  it("the line under the button is built from Rust's answer, in English and Norwegian; only the two that ask something are amber", () => {
    for (const lang of ["en", "nb"] as const) {
      for (const [result, want] of LINES[lang]) {
        const { unmount } = render(modal(idle({ result }), { t: makeT(lang) }));
        const s = status();
        expect(s.textContent, `${lang} ${JSON.stringify(result)}`).toBe(want);
        expect(s.classList.contains("text-amber-700"), want).toBe(ASKS.has(want));
        expect(s.classList.contains("text-sm"), want).toBe(true);
        unmount();
      }
    }
  });

  it("off and running draw no line", () => {
    for (const answer of ["off", "running"] as const) {
      const { unmount } = render(modal(idle({ result: { since: "all", answer } })));
      expect(status().textContent, answer).toBe("");
      unmount();
    }
  });

  it("the line keeps the choice the press was made with when the choice changes afterwards", () => {
    render(modal(idle({ result: { since: "30d", answer: { copied: 0, here: 12, failed: 0 } } })));
    fireEvent.click(within(group()).getByRole("radio", { name: "All" }));
    expect(checked()).toEqual([false, true]);
    expect(status().textContent).toBe("All of Arvid's meetings from the last 30 days are already here.");
  });

  it("while a meeting runs: the button is disabled and the wait line shows without a press, in amber; the choices stay usable; then both come back", () => {
    const copy = idle();
    const { rerender } = render(modal(copy, { busy: true }));
    expect(copyButton().textContent).toBe("Copy my meetings from Arvid");
    expect(copyButton().disabled).toBe(true);
    expect(status().textContent).toBe("Wait until the meeting is done, then copy.");
    expect(status().classList.contains("text-amber-700")).toBe(true);
    expect(disabled()).toEqual([false, false]);
    fireEvent.click(within(group()).getByRole("radio", { name: "All" }));
    expect(checked()).toEqual([false, true]);
    fireEvent.click(copyButton());
    expect(copy.run).not.toHaveBeenCalled();
    rerender(modal(copy, { busy: false }));
    expect(copyButton().disabled).toBe(false);
    expect(status().textContent).toBe("");
    expect(checked()).toEqual([false, true]);
    fireEvent.click(copyButton());
    expect(vi.mocked(copy.run).mock.calls).toEqual([["all"]]);
  });
});

describe("useArvidCopy", () => {
  it("asks Rust once, when the shell mounts, whether to offer it, and gives nothing unless Rust says exactly true", async () => {
    const cases: [unknown, boolean][] = [[true, true], [false, false], ["true", false], [1, false], [undefined, false], [new Error("wrong_window"), false]];
    for (const [answer, offered] of cases) {
      fakes.invoke.mockReset();
      fakes.invoke.mockImplementation(async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      });
      const { result, rerender, unmount } = renderHook(({ open }) => useArvidCopy(open), { initialProps: { open: false } });
      await act(async () => {});
      rerender({ open: true });
      await act(async () => {});
      rerender({ open: false });
      await act(async () => {});
      expect(fakes.invoke.mock.calls, String(answer)).toEqual([[ARVID_COPY_OFFERED]]);
      expect(result.current !== null, String(answer)).toBe(offered);
      unmount();
    }
  });

  it("holds Rust's answer with the choice it was asked with until Settings closes; a new press clears the last line first", async () => {
    const r = rust();
    const { result, rerender } = renderHook(({ open }) => useArvidCopy(open), { initialProps: { open: true } });
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current).toMatchObject({ copying: false, result: null });
    act(() => { result.current!.run("30d"); });
    expect(result.current).toMatchObject({ copying: true, result: null });
    act(() => { result.current!.run("all"); });
    expect(runs()).toEqual([{ since: "30d" }]);
    expect(result.current).toMatchObject({ copying: true, result: null });
    await r.settle({ copied: 3, here: 9, failed: 1 });
    expect(result.current).toMatchObject({ copying: false, result: { since: "30d", answer: { copied: 3, here: 9, failed: 1 } } });
    act(() => { result.current!.run("all"); });
    expect(result.current).toMatchObject({ copying: true, result: null });
    await r.settle("noneRecent");
    expect(result.current!.result).toEqual({ since: "all", answer: "noneRecent" });
    rerender({ open: false });
    await act(async () => {});
    expect(result.current!.result).toBeNull();
    expect(runs()).toEqual([{ since: "30d" }, { since: "all" }]);
  });

  it("an answer that is no word Rust gives and no counts, or a failed ask, ends the copy as failed; an answer after Settings closed is not kept", async () => {
    for (const odd of [{ copied: "3", here: 0, failed: 0 }, { copied: 3 }, { copied: 1.5, here: 0, failed: 0 }, "maybe", null, 7]) {
      const r = rust();
      const { result, unmount } = renderHook(() => useArvidCopy(true));
      await waitFor(() => expect(result.current).not.toBeNull());
      act(() => { result.current!.run("all"); });
      await r.settle(odd);
      expect(result.current, JSON.stringify(odd)).toMatchObject({ copying: false, result: { since: "all", answer: "failed" } });
      unmount();
    }
    fakes.invoke.mockReset();
    fakes.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === ARVID_COPY_OFFERED) return true;
      throw new Error("wrong_since");
    });
    const failing = renderHook(() => useArvidCopy(true));
    await waitFor(() => expect(failing.result.current).not.toBeNull());
    await act(async () => { failing.result.current!.run("30d"); });
    expect(failing.result.current).toMatchObject({ copying: false, result: { since: "30d", answer: "failed" } });
    failing.unmount();
    const r = rust();
    const late = renderHook(({ open }) => useArvidCopy(open), { initialProps: { open: true } });
    await waitFor(() => expect(late.result.current).not.toBeNull());
    act(() => { late.result.current!.run("all"); });
    late.rerender({ open: false });
    await r.settle({ copied: 2, here: 0, failed: 0 });
    expect(late.result.current).toMatchObject({ copying: false, result: null });
  });
});

describe("the shell and the words", () => {
  it("Shell asks through the hook and hands Settings the copy and whether a meeting runs", () => {
    const shell = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/shell/Shell.tsx"), "utf8");
    expect(shell).toContain("const arvidCopy = useArvidCopy(settingsOpen);");
    const at = shell.indexOf("<SettingsModal");
    expect(at).toBeGreaterThan(0);
    const props = shell.slice(at, shell.indexOf("/>", at));
    expect(props).toContain("arvidCopy={arvidCopy}");
    expect(props).toContain("busy={anyBusy}");
  });

  it("every new word has its Norwegian word in the same order, and none is half-technical", () => {
    const keys = Object.keys(en).filter((k) => k.startsWith("shell.settings.arvidCopy"));
    expect(keys).toEqual([
      "shell.settings.arvidCopyText", "shell.settings.arvidCopyLabel", "shell.settings.arvidCopyRecent", "shell.settings.arvidCopyAll",
      "shell.settings.arvidCopyButton", "shell.settings.arvidCopyCopying", "shell.settings.arvidCopyCopiedOne", "shell.settings.arvidCopyCopiedMany",
      "shell.settings.arvidCopyHereOne", "shell.settings.arvidCopyHereMany", "shell.settings.arvidCopyFailedOne", "shell.settings.arvidCopyFailedMany",
      "shell.settings.arvidCopyNothingAll", "shell.settings.arvidCopyNothingRecent", "shell.settings.arvidCopyNone", "shell.settings.arvidCopyNoneRecent",
      "shell.settings.arvidCopyWait", "shell.settings.arvidCopyUnreadable",
    ]);
    expect(Object.keys(nb).filter((k) => k.startsWith("shell.settings.arvidCopy"))).toEqual(keys);
    const table = { en: en as Record<string, string>, nb: nb as Record<string, string> };
    for (const k of keys) {
      expect(table.nb[k], k).toBeTruthy();
      expect(table.nb[k], k).not.toBe(table.en[k]);
    }
    expect([table.en["shell.settings.arvidCopyLabel"], table.nb["shell.settings.arvidCopyLabel"]]).toEqual(["Copy:", "Kopier:"]);
    expect([table.en["shell.settings.arvidCopyCopying"], table.nb["shell.settings.arvidCopyCopying"]]).toEqual(["Copying…", "Kopierer …"]);
    expect([table.en["shell.settings.arvidCopyButton"], table.nb["shell.settings.arvidCopyButton"]]).toEqual(["Copy my meetings from Arvid", "Kopier møtene mine fra Arvid"]);
    const words = keys.flatMap((k) => [table.en[k], table.nb[k]]).join(" ");
    expect(words).not.toMatch(/staging|production|produksjon|visibility|\bevents\b|\bindex|indeks|\bsync|json|\.part|storage|lagring|\bfiles?\b|\bfil(er)?\b/i);
  });
});
