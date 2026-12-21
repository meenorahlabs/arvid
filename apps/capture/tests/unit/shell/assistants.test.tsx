// @vitest-environment jsdom
// Settings' "Use your meetings in Claude and Codex" part: the steps and the lines right in Settings. On a Mac with this
// build's Arvid in Applications (Rust's copy_needed false) and a marketplace name in the build: the Claude app (Cowork)
// block with its four steps and the marketplace line, then the Codex block with this computer's line, then The full
// guide. Where the Claude app's plugin cannot start this Arvid (copy_needed true: Windows, an Arvid elsewhere, the team
// build): the Claude Code block in its place, never the Claude app's steps. Without a marketplace name (a build without
// the owner, or a mock without the member) no Claude app block. The marketplace name is shown whole; a line to run is
// shown on one line, cut with an ellipsis, whole in its text and on hover. Each button puts exactly its own line on the
// clipboard and says Copied beside itself for about 2 s. English and Norwegian, with made-up names (example/arvid-plugin,
// Kari's own paths). The Tauri modules and the build's plugin are mocked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fakes = vi.hoisted(() => ({
  invoke: vi.fn(),
  writeText: vi.fn(async () => {}),
  openUrl: vi.fn(async () => {}),
}));
const build = vi.hoisted(() => ({
  PLUGIN: { page: "https://arvid.help/plugin", name: "Arvid", marketplace: "example/arvid-plugin" } as { page: string; name: string; marketplace?: string },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fakes.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: fakes.writeText }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: fakes.openUrl, openPath: vi.fn() }));
vi.mock("@/components/blocks/plugin-page", () => build);

import { makeT } from "@/shell/i18n";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { SettingsModal } from "@/shell/settings/SettingsModal";
import { AssistantsSection } from "@/shell/settings/AssistantsSection";
import {
  ASSISTANTS_COMMAND,
  ASSISTANTS_HELP_URL,
  useAssistants,
  type AssistantsView,
} from "@/shell/settings/assistants";

const PRODUCTION = { page: "https://arvid.help/plugin", name: "Arvid", marketplace: "example/arvid-plugin" };
const STAGING = { page: "https://staging.arvid.help/plugin", name: "Arvid Staging", marketplace: "example/arvid-plugin-staging" };
/** The build's plugin as the section reads it, changed in place. */
function as(plugin: { page: string; name: string; marketplace?: string }) {
  for (const k of Object.keys(build.PLUGIN)) delete (build.PLUGIN as Record<string, unknown>)[k];
  Object.assign(build.PLUGIN, plugin);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  as(PRODUCTION);
});

const t = makeT("en");
const MAC_CLAUDE =
  "claude mcp add --scope user arvid-meetings -- /Applications/Arvid.app/Contents/MacOS/arvid-index mcp --index '/Users/kari/Library/Application Support/com.meenorah.arvid.open/index/meetings.sqlite'";
const MAC_CODEX =
  "codex mcp add arvid-meetings -- /Applications/Arvid.app/Contents/MacOS/arvid-index mcp --index '/Users/kari/Library/Application Support/com.meenorah.arvid.open/index/meetings.sqlite'";
const WIN_CLAUDE = String.raw`claude mcp add --scope user arvid-meetings '--' 'C:\Users\Kari Nordmann\AppData\Local\Arvid\arvid-index.exe' mcp --index 'C:\Users\Kari Nordmann\AppData\Local\com.meenorah.arvid.open\index\meetings.sqlite'`;
const WIN_CODEX = String.raw`codex mcp add arvid-meetings '--' 'C:\Users\Kari Nordmann\AppData\Local\Arvid\arvid-index.exe' mcp --index 'C:\Users\Kari Nordmann\AppData\Local\com.meenorah.arvid.open\index\meetings.sqlite'`;
const MAC: AssistantsView = { claude: MAC_CLAUDE, codex: MAC_CODEX, copy_needed: false, plugin_old: false };
const WINDOWS: AssistantsView = { claude: WIN_CLAUDE, codex: WIN_CODEX, copy_needed: true, plugin_old: false };
/** The same, when the plugin on this computer last started Arvid's tools at an older version. */
const MAC_OLD: AssistantsView = { ...MAC, plugin_old: true };
const WINDOWS_OLD: AssistantsView = { ...WINDOWS, plugin_old: true };

const TITLE = "Use your meetings in Claude and Codex";
const SENTENCE = "Add the Arvid plugin to search and read your meetings there. What they read is sent to Anthropic or OpenAI.";

const section = (v: AssistantsView | null, lang: "en" | "nb" = "en") => {
  const onCopy = vi.fn(async (_which: "claude" | "codex" | "marketplace") => true);
  const onOpenHelp = vi.fn();
  const { container } = render(<AssistantsSection view={v} t={makeT(lang)} onCopy={onCopy} onOpenHelp={onOpenHelp} />);
  return { onCopy, onOpenHelp, container };
};
const heads = (c: HTMLElement) => [...c.querySelectorAll("h4")].map((h) => h.textContent);
const lines = (c: HTMLElement) => [...c.querySelectorAll("code")].map((x) => x.textContent);
const names = () => screen.getAllByRole("button").map((b) => b.textContent);
const after = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

const modalProps = () => ({
  serverUrl: "", token: "", gatewayLocked: false, t, onServerUrl: vi.fn(), onToken: vi.fn(), onClose: vi.fn(),
  detect: null, onDetect: vi.fn(), onUnmute: vi.fn(),
  calendar: null, onCalendarConnect: vi.fn(), onCalendarCancel: vi.fn(), onCalendarDisconnect: vi.fn(), onCalendar: vi.fn(),
  login: null, onLoginSignIn: vi.fn(), onLoginCancel: vi.fn(), onLoginSignOut: vi.fn(),
});

describe("the part's forms", () => {
  it("while Arvid cannot answer: the title, the text and The full guide, and nothing to copy", () => {
    const { container } = section(null);
    expect(screen.getByRole("region", { name: TITLE })).not.toBeNull();
    expect(screen.getByText(SENTENCE)).not.toBeNull();
    expect(names()).toEqual(["The full guide"]);
    expect(container.querySelector("code")).toBeNull();
    expect(heads(container)).toEqual([]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("form A on a Mac with Arvid in Applications: the Claude app's five steps with the marketplace line and Sync automatically, then Codex with this computer's line, then The full guide", () => {
    const { container } = section(MAC);
    expect(heads(container)).toEqual(["In the Claude app (Cowork)", "In Codex"]);
    const cowork = container.querySelector<HTMLElement>('[data-slot="cowork"]');
    const codex = container.querySelector<HTMLElement>('[data-slot="codex"]');
    expect(cowork).not.toBeNull();
    expect(codex).not.toBeNull();
    const ol = cowork!.querySelector("ol");
    expect(ol).not.toBeNull();
    const items = [...ol!.children] as HTMLElement[];
    expect(items.map((li) => li.tagName)).toEqual(["LI", "LI", "LI", "LI", "LI"]);
    expect(items[0].textContent).toBe("Open Customize › Plugins and choose Add marketplace.");
    expect(within(items[1]).getByText("Paste this:")).not.toBeNull();
    expect(items[1].querySelector("code")?.textContent).toBe("example/arvid-plugin");
    expect(within(items[1]).getByRole("button").textContent).toBe("Copy");
    expect(items[2].textContent).toBe("Install the plugin called Arvid. If Claude asks you to confirm, say yes.");
    expect(items[3].textContent, "while the person is still in Customize › Plugins").toBe(
      "In Customize › Plugins, turn on Sync automatically for this marketplace, so updates to the plugin come by themselves.",
    );
    expect(items[4].textContent, "the new task stays last").toBe("Start a new Cowork task on this computer and ask about your meetings.");
    expect(within(codex!).getByText("Run this line in a terminal:")).not.toBeNull();
    expect(codex!.querySelector("code")?.textContent).toBe(MAC_CODEX);
    expect(within(codex!).getByText("If Codex is open, start it again.")).not.toBeNull();
    expect(lines(container)).toEqual(["example/arvid-plugin", MAC_CODEX]);
    expect(names()).toEqual(["Copy", "Copy for Codex", "The full guide"]);
    expect(after(cowork!, codex!), "the Claude app first, then Codex").toBe(true);
    expect(after(codex!, screen.getByRole("button", { name: "The full guide" })), "the guide last").toBe(true);
  });

  it("form A has no Claude Code anywhere and no claude mcp line, on a Mac", () => {
    const { container } = section(MAC);
    expect(container.querySelector('[data-slot="codex"]'), "the Codex block is there").not.toBeNull();
    expect(container.querySelector('[data-slot="claude-code"]')).toBeNull();
    expect(container.textContent).not.toMatch(/Claude Code|claude mcp/);
    expect(container.innerHTML).not.toContain("claude mcp add");
  });

  it("form A in Norwegian, as Arvid Staging, word for word", () => {
    as(STAGING);
    const { container } = section(MAC, "nb");
    expect(screen.getByRole("region", { name: "Bruk møtene dine i Claude og Codex" })).not.toBeNull();
    expect(screen.getByText("Legg til Arvid Staging-tillegget for å søke i og lese møtene dine der. Det de leser, sendes til Anthropic eller OpenAI.")).not.toBeNull();
    expect(heads(container)).toEqual(["I Claude-appen (Cowork)", "I Codex"]);
    const items = [...container.querySelector('[data-slot="cowork"] ol')!.children] as HTMLElement[];
    expect(items).toHaveLength(5);
    expect(items[0].textContent).toBe("Åpne Customize › Plugins, og velg Add marketplace.");
    expect(within(items[1]).getByText("Lim inn dette:")).not.toBeNull();
    expect(items[2].textContent).toBe("Installer tillegget som heter Arvid Staging. Hvis Claude ber deg bekrefte, svarer du ja.");
    expect(items[3].textContent).toBe("Slå på Sync automatically for denne markedsplassen i Customize › Plugins, så oppdateres tillegget av seg selv.");
    expect(items[4].textContent).toBe("Start en ny Cowork-oppgave på denne datamaskinen, og spør om møtene dine.");
    expect(screen.getByText("Kjør denne linjen i en terminal:")).not.toBeNull();
    expect(screen.getByText("Hvis Codex er åpen, start den på nytt.")).not.toBeNull();
    expect(lines(container)).toEqual(["example/arvid-plugin-staging", MAC_CODEX]);
    expect(names()).toEqual(["Kopier", "Kopier for Codex", "Hele veiledningen"]);
  });

  it("without a marketplace name, or with none in the build at all, no Claude app block: Codex and The full guide", () => {
    for (const plugin of [{ ...PRODUCTION, marketplace: "" }, { page: PRODUCTION.page, name: PRODUCTION.name }]) {
      as(plugin);
      const { container } = section(MAC);
      const what = JSON.stringify(plugin);
      expect(container.querySelector('[data-slot="codex"]'), what).not.toBeNull();
      expect(container.querySelector('[data-slot="cowork"]'), what).toBeNull();
      expect(container.textContent, what).not.toMatch(/Cowork|Customize|marketplace|Claude Code/);
      expect(lines(container), what).toEqual([MAC_CODEX]);
      expect(names(), what).toEqual(["Copy for Codex", "The full guide"]);
      cleanup();
    }
  });

  it("form B where the Claude app's plugin cannot start this Arvid: Claude Code with this computer's line, then Codex, then The full guide, and never the Claude app's steps", () => {
    const { container } = section(WINDOWS);
    expect(heads(container)).toEqual(["In Claude Code", "In Codex"]);
    const code = container.querySelector<HTMLElement>('[data-slot="claude-code"]');
    const codex = container.querySelector<HTMLElement>('[data-slot="codex"]');
    expect(code).not.toBeNull();
    expect(codex).not.toBeNull();
    expect(within(code!).getByText("Run this line in a terminal:")).not.toBeNull();
    expect(code!.querySelector("code")?.textContent).toBe(WIN_CLAUDE);
    expect(within(code!).getByText("If Claude Code is open, start it again.")).not.toBeNull();
    expect(within(codex!).getByText("Run this line in a terminal:")).not.toBeNull();
    expect(codex!.querySelector("code")?.textContent).toBe(WIN_CODEX);
    expect(within(codex!).getByText("If Codex is open, start it again.")).not.toBeNull();
    expect(lines(container)).toEqual([WIN_CLAUDE, WIN_CODEX]);
    expect(names()).toEqual(["Copy for Claude Code", "Copy for Codex", "The full guide"]);
    expect(container.querySelector('[data-slot="cowork"]')).toBeNull();
    expect(container.textContent).not.toMatch(/Cowork|Customize|example\/arvid-plugin/);
    expect(after(code!, codex!), "Claude Code first, then Codex").toBe(true);
    expect(after(codex!, screen.getByRole("button", { name: "The full guide" })), "the guide last").toBe(true);
  });

  it("form B in Norwegian, word for word", () => {
    const { container } = section(WINDOWS, "nb");
    expect(heads(container)).toEqual(["I Claude Code", "I Codex"]);
    expect(screen.getAllByText("Kjør denne linjen i en terminal:")).toHaveLength(2);
    expect(screen.getByText("Hvis Claude Code er åpen, start den på nytt.")).not.toBeNull();
    expect(screen.getByText("Hvis Codex er åpen, start den på nytt.")).not.toBeNull();
    expect(names()).toEqual(["Kopier for Claude Code", "Kopier for Codex", "Hele veiledningen"]);
  });

  it("each line to run is on one line, cut with an ellipsis, whole in its text and on hover; the marketplace name is shown whole", () => {
    for (const [v, run] of [[MAC, [MAC_CODEX]], [WINDOWS, [WIN_CLAUDE, WIN_CODEX]]] as const) {
      const { container } = section(v);
      const boxes = [...container.querySelectorAll("code")].filter((c) => c.textContent !== "example/arvid-plugin");
      expect(boxes.map((c) => c.textContent)).toEqual(run);
      for (const c of boxes) {
        const what = c.textContent!.slice(0, 20);
        expect(c.getAttribute("title"), `${what}: the whole line on hover`).toBe(c.textContent);
        expect(c.className.split(/\s+/), what).toEqual(expect.arrayContaining(["truncate", "font-mono", "text-xs"]));
        expect(c.className, `${what}: never wrapped`).not.toMatch(/break-all|break-words|whitespace-normal|wrap-anywhere/);
      }
      const market = [...container.querySelectorAll("code")].find((c) => c.textContent === "example/arvid-plugin");
      if (!v.copy_needed) {
        expect(market, "the marketplace box").toBeDefined();
        expect(market!.className.split(/\s+/)).toEqual(expect.arrayContaining(["font-mono", "text-xs"]));
        expect(market!.className.split(/\s+/), "shown whole").not.toContain("truncate");
      }
      cleanup();
    }
  });
});

describe("Copy", () => {
  it("each button hands over its own line's name, once, and The full guide opens the guide", async () => {
    const a = section(MAC);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" }));
    expect(a.onCopy.mock.calls).toEqual([["marketplace"], ["codex"]]);
    fireEvent.click(screen.getByRole("button", { name: "The full guide" }));
    expect(a.onOpenHelp).toHaveBeenCalledTimes(1);
    await act(async () => {});
    cleanup();
    const b = section(WINDOWS);
    fireEvent.click(screen.getByRole("button", { name: "Copy for Claude Code" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" }));
    expect(b.onCopy.mock.calls).toEqual([["claude"], ["codex"]]);
    await act(async () => {});
  });

  it("Copied shows beside the pressed button only, once the write succeeded, for about 2 seconds; a press on another moves it", async () => {
    vi.useFakeTimers();
    try {
      section(MAC);
      const status = (name: string) => {
        const s = screen.getByRole("button", { name }).nextElementSibling;
        expect(s?.getAttribute("role"), `${name}: its own status right beside it`).toBe("status");
        return s!.textContent;
      };
      expect([status("Copy"), status("Copy for Codex")]).toEqual(["", ""]);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
      expect([status("Copy"), status("Copy for Codex")]).toEqual(["Copied", ""]);
      await act(async () => { vi.advanceTimersByTime(1500); });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" })); });
      expect([status("Copy"), status("Copy for Codex")]).toEqual(["", "Copied"]);
      await act(async () => { vi.advanceTimersByTime(1500); });
      expect([status("Copy"), status("Copy for Codex")]).toEqual(["", "Copied"]);
      await act(async () => { vi.advanceTimersByTime(600); });
      expect([status("Copy"), status("Copy for Codex")]).toEqual(["", ""]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("in form B Copied shows beside the pressed button only, and a failed write shows nothing beside any button", async () => {
    section(WINDOWS);
    const status = (name: string) => screen.getByRole("button", { name }).nextElementSibling?.textContent;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy for Claude Code" })); });
    expect([status("Copy for Claude Code"), status("Copy for Codex")], "a good write: Copied beside its own button").toEqual(["Copied", ""]);
    cleanup();
    const { onCopy } = section(WINDOWS);
    onCopy.mockResolvedValue(false);
    for (const name of ["Copy for Claude Code", "Copy for Codex"]) {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
      const s = screen.getByRole("button", { name }).nextElementSibling;
      expect(s?.getAttribute("role"), name).toBe("status");
      expect(s?.textContent, name).toBe("");
    }
  });

  it("leaving while Copied shows starts no later update (the timer is cleared)", async () => {
    vi.useFakeTimers();
    try {
      section(MAC);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
      expect(screen.getByRole("button", { name: "Copy" }).nextElementSibling?.textContent).toBe("Copied");
      cleanup();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useAssistants", () => {
  it("asks Rust once each time Settings opens, and holds nothing while it is closed", async () => {
    fakes.invoke.mockResolvedValue(MAC);
    const { result, rerender } = renderHook(({ open }) => useAssistants(open), { initialProps: { open: false } });
    expect(fakes.invoke).not.toHaveBeenCalled();
    expect(result.current.view).toBeNull();
    rerender({ open: true });
    await waitFor(() => expect(result.current.view).toEqual(MAC));
    expect(fakes.invoke).toHaveBeenCalledTimes(1);
    expect(fakes.invoke).toHaveBeenCalledWith(ASSISTANTS_COMMAND);
    expect(ASSISTANTS_COMMAND).toBe("index_assistants_get");
    rerender({ open: false });
    await waitFor(() => expect(result.current.view).toBeNull());
    rerender({ open: true });
    await waitFor(() => expect(fakes.invoke).toHaveBeenCalledTimes(2));
  });

  it("Copy puts exactly the line on the clipboard and says whether it worked; the marketplace line is the build's; the guide is the build's page", async () => {
    fakes.invoke.mockResolvedValue(MAC);
    const { result } = renderHook(() => useAssistants(true));
    await waitFor(() => expect(result.current.view).not.toBeNull());
    let done: boolean[] = [];
    await act(async () => { done = [await result.current.copy("claude"), await result.current.copy("codex"), await result.current.copy("marketplace")]; });
    expect(done).toEqual([true, true, true]);
    expect(fakes.writeText.mock.calls).toEqual([[MAC_CLAUDE], [MAC_CODEX], ["example/arvid-plugin"]]);
    act(() => result.current.openHelp());
    expect(fakes.openUrl).toHaveBeenCalledWith("https://arvid.help/plugin");
    expect(ASSISTANTS_HELP_URL).toBe("https://arvid.help/plugin");
  });

  it("with no marketplace name in the build, its Copy writes nothing and says so", async () => {
    for (const plugin of [{ ...PRODUCTION, marketplace: "" }, { page: PRODUCTION.page, name: PRODUCTION.name }]) {
      as(plugin);
      fakes.invoke.mockResolvedValue(MAC);
      const { result, unmount } = renderHook(() => useAssistants(true));
      await waitFor(() => expect(result.current.view).not.toBeNull());
      await act(async () => { expect(await result.current.copy("marketplace"), JSON.stringify(plugin)).toBe(false); });
      expect(fakes.writeText, JSON.stringify(plugin)).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("a refusal leaves no lines and Copy does nothing; a failing clipboard or opener throws nothing", async () => {
    fakes.invoke.mockRejectedValue({ code: -32009, message: "wrong_window" });
    const { result } = renderHook(() => useAssistants(true));
    await waitFor(() => expect(fakes.invoke).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(result.current.view).toBeNull();
    await act(async () => { expect(await result.current.copy("claude")).toBe(false); });
    expect(fakes.writeText).not.toHaveBeenCalled();
    fakes.invoke.mockResolvedValue(MAC);
    fakes.writeText.mockRejectedValueOnce(new Error("no clipboard"));
    fakes.openUrl.mockRejectedValueOnce(new Error("no opener"));
    const second = renderHook(() => useAssistants(true));
    await waitFor(() => expect(second.result.current.view).not.toBeNull());
    await act(async () => { expect(await second.result.current.copy("codex")).toBe(false); });
    expect(() => act(() => second.result.current.openHelp())).not.toThrow();
    await act(async () => {});
  });
});

describe("in Settings", () => {
  it("sits alone in the Assistants section, apart from the meetings folder and the modules' parts; none without the prop", () => {
    const assistants = { view: WINDOWS, copy: vi.fn(async () => true), openHelp: vi.fn() };
    render(
      <SettingsModal
        {...modalProps()}
        section="assistants"
        meetingsFolder={{ text: "~/Documents/Arvid", open: vi.fn() }}
        assistants={assistants}
        sections={{ meetings: <p>A module's section</p> }}
      />,
    );
    const panel = screen.getByRole("tabpanel", { name: "Assistants" });
    expect(panel.contains(screen.getByText(TITLE))).toBe(true);
    expect(panel.contains(screen.getByText("Meetings are saved in: ~/Documents/Arvid"))).toBe(false);
    expect(panel.contains(screen.getByText("A module's section"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" }));
    expect(assistants.copy).toHaveBeenCalledWith("codex");
    cleanup();
    render(<SettingsModal {...modalProps()} />);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("Settings shows exactly this computer's lines, and in form A no Claude Code and no claude mcp line", () => {
    for (const v of [MAC, WINDOWS]) {
      const assistants = { view: v, copy: vi.fn(async () => true), openHelp: vi.fn() };
      render(<SettingsModal {...modalProps()} section="assistants" assistants={assistants} />);
      const panel = screen.getByRole("tabpanel", { name: "Assistants" });
      expect([...panel.querySelectorAll("code")].map((c) => c.textContent)).toEqual(v.copy_needed ? [WIN_CLAUDE, WIN_CODEX] : ["example/arvid-plugin", MAC_CODEX]);
      if (!v.copy_needed) expect(panel.textContent).not.toMatch(/Claude Code|claude mcp/);
      cleanup();
    }
  });

  it("Shell reads it while Settings is open and hands it to Settings", () => {
    const shell = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/shell/Shell.tsx"), "utf8");
    expect(shell).toContain("const assistants = useAssistants(settingsOpen);");
    expect(shell).toContain("assistants={assistants}");
  });
});

const KEYS = ["Title", "Text", "PluginOld", "Help", "CopyClaude", "CopyCodex", "Copied", "Cowork", "CoworkStep1", "CoworkStep2", "CoworkStep3", "CoworkStepSync", "CoworkStep4", "ClaudeCode", "Codex", "RunLine", "RestartClaudeCode", "RestartCodex", "Copy"] as const;
const word = (table: Record<string, string>, k: string) => table[`shell.settings.assistants${k}`];

describe("the words", () => {
  it("the English and Norwegian words, word for word", () => {
    const want: Record<(typeof KEYS)[number], [string, string]> = {
      Title: [TITLE, "Bruk møtene dine i Claude og Codex"],
      Text: ["Add the {plugin} plugin to search and read your meetings there. What they read is sent to Anthropic or OpenAI.", "Legg til {plugin}-tillegget for å søke i og lese møtene dine der. Det de leser, sendes til Anthropic eller OpenAI."],
      Help: ["The full guide", "Hele veiledningen"],
      CopyClaude: ["Copy for Claude Code", "Kopier for Claude Code"],
      CopyCodex: ["Copy for Codex", "Kopier for Codex"],
      Copied: ["Copied", "Kopiert"],
      Cowork: ["In the Claude app (Cowork)", "I Claude-appen (Cowork)"],
      CoworkStep1: ["Open Customize › Plugins and choose Add marketplace.", "Åpne Customize › Plugins, og velg Add marketplace."],
      CoworkStep2: ["Paste this:", "Lim inn dette:"],
      CoworkStep3: ["Install the plugin called {plugin}. If Claude asks you to confirm, say yes.", "Installer tillegget som heter {plugin}. Hvis Claude ber deg bekrefte, svarer du ja."],
      CoworkStepSync: [
        "In Customize › Plugins, turn on Sync automatically for this marketplace, so updates to the plugin come by themselves.",
        "Slå på Sync automatically for denne markedsplassen i Customize › Plugins, så oppdateres tillegget av seg selv.",
      ],
      CoworkStep4: ["Start a new Cowork task on this computer and ask about your meetings.", "Start en ny Cowork-oppgave på denne datamaskinen, og spør om møtene dine."],
      PluginOld: [
        "Update the {plugin} plugin. In the Claude app, open Customize › Plugins and choose Check for updates, then start a new Cowork task.",
        "Oppdater {plugin}-tillegget. Åpne Customize › Plugins i Claude-appen, velg Check for updates, og start en ny Cowork-oppgave.",
      ],
      ClaudeCode: ["In Claude Code", "I Claude Code"],
      Codex: ["In Codex", "I Codex"],
      RunLine: ["Run this line in a terminal:", "Kjør denne linjen i en terminal:"],
      RestartClaudeCode: ["If Claude Code is open, start it again.", "Hvis Claude Code er åpen, start den på nytt."],
      RestartCodex: ["If Codex is open, start it again.", "Hvis Codex er åpen, start den på nytt."],
      Copy: ["Copy", "Kopier"],
    };
    for (const k of KEYS) expect([word(en, k), word(nb, k)], k).toEqual(want[k]);
  });

  it("our own sentences say marketplace only where they point at the Claude app's own marketplace; the Claude app's menu names stay in English in both languages", () => {
    for (const table of [en, nb] as Record<string, string>[]) {
      expect(word(table, "CoworkStepSync")).toMatch(/Customize › Plugins/);
      expect(word(table, "CoworkStepSync")).toContain("Sync automatically");
      expect(word(table, "PluginOld")).toContain("Customize › Plugins");
      expect(word(table, "PluginOld")).toContain("Check for updates");
      for (const k of KEYS.filter((x) => x !== "CoworkStep1" && x !== "CoworkStepSync")) {
        expect(typeof word(table, k), k).toBe("string");
        expect(word(table, k), k).not.toMatch(/marketplace|markedsplass/i);
      }
      expect(word(table, "CoworkStep1")).toMatch(/Customize › Plugins.*Add marketplace\.$/);
    }
  });

  it("the texts that left are gone from both languages", () => {
    for (const key of ["Updated", "NotYet", "Off", "Fallback", "Privacy"]) {
      expect(`shell.settings.assistants${key}` in en, key).toBe(false);
      expect(`shell.settings.assistants${key}` in nb, key).toBe(false);
    }
  });

  it("every key has its Norwegian words", () => {
    for (const k of KEYS) {
      expect(word(nb, k), k).toBeTruthy();
      expect(word(nb, k), k).not.toBe(word(en, k));
    }
  });
});

describe("the update line", () => {
  const LINE_EN = "Update the Arvid plugin. In the Claude app, open Customize › Plugins and choose Check for updates, then start a new Cowork task.";
  const LINE_NB = "Oppdater Arvid Staging-tillegget. Åpne Customize › Plugins i Claude-appen, velg Check for updates, og start en ny Cowork-oppgave.";

  it("while the plugin is old: one quiet line first under the title, before the text, in both forms", () => {
    for (const v of [MAC_OLD, WINDOWS_OLD]) {
      section(v);
      const what = v.copy_needed ? "form B" : "form A";
      const title = screen.getByRole("heading", { name: TITLE });
      const line = screen.getByText(LINE_EN).closest("p");
      expect(line, `${what}: a paragraph holds the words`).not.toBeNull();
      expect(line!.getAttribute("role"), `${what}: it appears without the person doing anything`).toBe("status");
      expect(title.nextElementSibling, `${what}: the first thing under the part's title`).toBe(line);
      expect(after(line!, screen.getByText(SENTENCE)), `${what}: before the text`).toBe(true);
      expect(line!.className.split(/\s+/), what).toEqual(expect.arrayContaining(["text-sm", "border-l-2", "border-[#314753]", "text-[#1F3440]"]));
      expect(line!.className, `${what}: no box and no warning colour`).not.toMatch(/\bbg-|amber|red-|yellow|orange|destructive|rounded|shadow/);
      const mark = line!.querySelector("svg");
      expect(mark?.getAttribute("aria-hidden"), `${what}: a small mark, not read aloud`).toBe("true");
      expect(line!.querySelectorAll("button, a"), `${what}: nothing to press on the line`).toHaveLength(0);
      cleanup();
    }
  });

  it("in Norwegian, with Arvid Staging's name, word for word", () => {
    as(STAGING);
    section(MAC_OLD, "nb");
    const line = screen.getByText(LINE_NB).closest("p");
    expect(line?.getAttribute("role")).toBe("status");
    expect(screen.getByRole("heading", { name: "Bruk møtene dine i Claude og Codex" }).nextElementSibling).toBe(line);
  });

  it("no line while the plugin is new enough, or while Arvid has not answered", () => {
    for (const v of [MAC, WINDOWS, null]) {
      const { container } = section(v);
      const what = JSON.stringify(v);
      expect(container.textContent, what).not.toMatch(/Check for updates|Update the/);
      expect(container.querySelector("p[role='status']"), what).toBeNull();
      cleanup();
    }
  });

  it("the line and the new step hold no number and no technical word, in either language", () => {
    for (const table of [en, nb] as Record<string, string>[]) {
      for (const k of ["PluginOld", "CoworkStepSync"]) {
        expect(word(table, k), k).not.toMatch(/\d|server|MCP|\benv\b|helper|version|plugin_update|ARVID_|stdio/i);
      }
    }
  });

  it("useAssistants hands over Rust's plugin_old as it came", async () => {
    fakes.invoke.mockResolvedValue(MAC_OLD);
    const { result } = renderHook(() => useAssistants(true));
    await waitFor(() => expect(result.current.view).toEqual(MAC_OLD));
    expect(result.current.view?.plugin_old).toBe(true);
  });
});
