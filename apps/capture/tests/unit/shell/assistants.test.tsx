// @vitest-environment jsdom
// Settings' "Use your meetings in Claude and Codex" part: the one text and the arvid.help link; the two Copy
// buttons only when Rust says a copy is needed, with a short "Copied" after the clipboard took it; no command in the
// page; in English and Norwegian. Arvid runs neither program: Copy puts the line on the clipboard and nothing more.
// The Tauri modules are mocked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fakes = vi.hoisted(() => ({
  invoke: vi.fn(),
  writeText: vi.fn(async () => {}),
  openUrl: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fakes.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: fakes.writeText }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: fakes.openUrl, openPath: vi.fn() }));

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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const t = makeT("en");
const CLAUDE =
  "claude mcp add --scope user arvid-meetings -- /Applications/Arvid.app/Contents/MacOS/arvid-index mcp --index '/Users/kari/Library/Application Support/com.meenorah.arvid.open/index/meetings.sqlite'";
const CODEX =
  "codex mcp add arvid-meetings -- /Applications/Arvid.app/Contents/MacOS/arvid-index mcp --index '/Users/kari/Library/Application Support/com.meenorah.arvid.open/index/meetings.sqlite'";
const view = (over: Partial<AssistantsView> = {}): AssistantsView => ({ claude: CLAUDE, codex: CODEX, copy_needed: false, ...over });

const TITLE = "Use your meetings in Claude and Codex";
const SENTENCE = "Add the Arvid plugin to search and read your meetings there. What they read is sent to Anthropic or OpenAI.";

const section = (v: AssistantsView | null) => {
  const onCopy = vi.fn(async (_which: "claude" | "codex") => true);
  const onOpenHelp = vi.fn();
  render(<AssistantsSection view={v} t={t} onCopy={onCopy} onOpenHelp={onOpenHelp} />);
  return { onCopy, onOpenHelp };
};

const modalProps = () => ({
  serverUrl: "", token: "", gatewayLocked: false, t, onServerUrl: vi.fn(), onToken: vi.fn(), onClose: vi.fn(),
  detect: null, onDetect: vi.fn(), onUnmute: vi.fn(),
  calendar: null, onCalendarConnect: vi.fn(), onCalendarCancel: vi.fn(), onCalendarDisconnect: vi.fn(), onCalendar: vi.fn(),
  login: null, onLoginSignIn: vi.fn(), onLoginCancel: vi.fn(), onLoginSignOut: vi.fn(),
});

describe("the part's words and buttons", () => {
  it("shows the title, the one text and How to add it; no lines, no freshness, no privacy paragraph", () => {
    section(view());
    expect(screen.getByRole("region", { name: TITLE })).not.toBeNull();
    for (const text of [TITLE, SENTENCE]) expect(screen.getByText(text), text).not.toBeNull();
    expect(screen.getByRole("button", { name: "How to add it" })).not.toBeNull();
    expect(screen.queryByText(/Index last updated|not been updated|Indexing is off|cannot find Arvid|Arvid itself sends nothing/)).toBeNull();
  });

  it("the copy buttons show only when Rust says a copy is needed", () => {
    section(view());
    expect(screen.queryByRole("button", { name: /^Copy for/ })).toBeNull();
    cleanup();
    section(view({ copy_needed: true }));
    expect(screen.getByRole("button", { name: "Copy for Claude Code" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Copy for Codex" })).not.toBeNull();
    cleanup();
    section(null);
    expect(screen.queryByRole("button", { name: /^Copy for/ })).toBeNull();
    expect(screen.getByRole("button", { name: "How to add it" })).not.toBeNull();
  });

  it("the two copy buttons sit on one row that may wrap", () => {
    section(view({ copy_needed: true }));
    const row = screen.getByRole("button", { name: "Copy for Claude Code" }).parentElement as HTMLElement;
    expect(row.contains(screen.getByRole("button", { name: "Copy for Codex" }))).toBe(true);
    expect(row.className.split(/\s+/)).toEqual(expect.arrayContaining(["flex", "flex-wrap"]));
  });

  it("each Copy button hands over its own name, and How to add it opens the help page, once each", async () => {
    const { onCopy, onOpenHelp } = section(view({ copy_needed: true }));
    fireEvent.click(screen.getByRole("button", { name: "Copy for Claude Code" }));
    expect(onCopy).toHaveBeenLastCalledWith("claude");
    fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" }));
    expect(onCopy).toHaveBeenLastCalledWith("codex");
    expect(onCopy).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "How to add it" }));
    expect(onOpenHelp).toHaveBeenCalledTimes(1);
    await act(async () => {});
  });

  it("Copied shows only after the write succeeded, as a status, and goes away after about 2 seconds; a second press starts it again", async () => {
    vi.useFakeTimers();
    try {
      const { onCopy } = section(view({ copy_needed: true }));
      onCopy.mockResolvedValue(true);
      expect(screen.getByRole("status").textContent).toBe("");
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" })); });
      expect(screen.getByRole("status").textContent).toBe("Copied");
      await act(async () => { vi.advanceTimersByTime(1500); });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy for Claude Code" })); });
      await act(async () => { vi.advanceTimersByTime(1500); });
      expect(screen.getByRole("status").textContent).toBe("Copied");
      await act(async () => { vi.advanceTimersByTime(600); });
      expect(screen.getByRole("status").textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the status element exists with the copy buttons and not without them", () => {
    section(view());
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    section(view({ copy_needed: true }));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a failed write shows nothing", async () => {
    const { onCopy } = section(view({ copy_needed: true }));
    onCopy.mockResolvedValue(false);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" })); });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("leaving while Copied shows starts no later update (the timer is cleared)", async () => {
    vi.useFakeTimers();
    try {
      const { onCopy } = section(view({ copy_needed: true }));
      onCopy.mockResolvedValue(true);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" })); });
      cleanup();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("no command reaches the page after a press on either Copy button, while Copied shows", async () => {
    const { onCopy } = section(view({ copy_needed: true }));
    onCopy.mockResolvedValue(true);
    for (const name of ["Copy for Claude Code", "Copy for Codex"]) {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
      expect(screen.getByRole("status").textContent).toBe("Copied");
      expect(document.body.innerHTML).not.toMatch(/mcp add|arvid-index|\.sqlite/);
    }
  });

  it("no command reaches the page in any form, with or without a needed copy", () => {
    for (const copy_needed of [false, true]) {
      const { container } = render(<AssistantsSection view={view({ copy_needed })} t={t} onCopy={vi.fn()} onOpenHelp={vi.fn()} />);
      expect(container.querySelector("code")).toBeNull();
      expect(container.innerHTML).not.toMatch(/mcp add|arvid-index|\.sqlite|title=/);
      cleanup();
    }
  });
});

describe("useAssistants", () => {
  it("asks Rust once each time Settings opens, and holds nothing while it is closed", async () => {
    fakes.invoke.mockResolvedValue(view());
    const { result, rerender } = renderHook(({ open }) => useAssistants(open), { initialProps: { open: false } });
    expect(fakes.invoke).not.toHaveBeenCalled();
    expect(result.current.view).toBeNull();
    rerender({ open: true });
    await waitFor(() => expect(result.current.view).toEqual(view()));
    expect(fakes.invoke).toHaveBeenCalledTimes(1);
    expect(fakes.invoke).toHaveBeenCalledWith(ASSISTANTS_COMMAND);
    expect(ASSISTANTS_COMMAND).toBe("index_assistants_get");
    rerender({ open: false });
    await waitFor(() => expect(result.current.view).toBeNull());
    rerender({ open: true });
    await waitFor(() => expect(fakes.invoke).toHaveBeenCalledTimes(2));
  });

  it("Copy puts exactly the line on the clipboard and says whether it worked, and the help page is arvid.help's", async () => {
    fakes.invoke.mockResolvedValue(view());
    const { result } = renderHook(() => useAssistants(true));
    await waitFor(() => expect(result.current.view).not.toBeNull());
    let done: boolean[] = [];
    await act(async () => { done = [await result.current.copy("claude"), await result.current.copy("codex")]; });
    expect(done).toEqual([true, true]);
    expect(fakes.writeText.mock.calls).toEqual([[CLAUDE], [CODEX]]);
    act(() => result.current.openHelp());
    expect(fakes.openUrl).toHaveBeenCalledWith("https://arvid.help/plugin");
    expect(ASSISTANTS_HELP_URL).toBe("https://arvid.help/plugin");
  });

  it("a refusal leaves no lines and Copy does nothing; a failing clipboard or opener throws nothing", async () => {
    fakes.invoke.mockRejectedValue({ code: -32009, message: "wrong_window" });
    const { result } = renderHook(() => useAssistants(true));
    await waitFor(() => expect(fakes.invoke).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(result.current.view).toBeNull();
    await act(async () => { expect(await result.current.copy("claude")).toBe(false); });
    expect(fakes.writeText).not.toHaveBeenCalled();
    fakes.invoke.mockResolvedValue(view());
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
  it("sits right after the meetings folder line and before the modules' sections; none without the prop", () => {
    const assistants = { view: view({ copy_needed: true }), copy: vi.fn(async () => true), openHelp: vi.fn() };
    render(
      <SettingsModal
        {...modalProps()}
        meetingsFolder={{ text: "~/Documents/Arvid", open: vi.fn() }}
        assistants={assistants}
        sections={<p>A module's section</p>}
      />,
    );
    const folder = screen.getByText("Meetings are saved in: ~/Documents/Arvid");
    const title = screen.getByText(TITLE);
    const module = screen.getByText("A module's section");
    expect(folder.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(module) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy for Codex" }));
    expect(assistants.copy).toHaveBeenCalledWith("codex");
    cleanup();
    render(<SettingsModal {...modalProps()} />);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("no mcp add, arvid-index or .sqlite anywhere in Settings with a full view, with and without a needed copy", () => {
    for (const copy_needed of [false, true]) {
      const assistants = { view: view({ copy_needed }), copy: vi.fn(async () => true), openHelp: vi.fn() };
      const { container } = render(
        <SettingsModal {...modalProps()} meetingsFolder={{ text: "~/Documents/Arvid", open: vi.fn() }} assistants={assistants} />,
      );
      expect(container.innerHTML).not.toMatch(/mcp add|arvid-index|\.sqlite/);
      expect(container.textContent).not.toMatch(/mcp add|arvid-index|\.sqlite/);
      cleanup();
    }
  });

  it("Shell reads it while Settings is open and hands it to Settings", () => {
    const shell = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/shell/Shell.tsx"), "utf8");
    expect(shell).toContain("const assistants = useAssistants(settingsOpen);");
    expect(shell).toContain("assistants={assistants}");
  });
});

describe("the words", () => {
  it("the English and Norwegian words, word for word", () => {
    expect(en["shell.settings.assistantsText"]).toBe("Add the {plugin} plugin to search and read your meetings there. What they read is sent to Anthropic or OpenAI.");
    expect(nb["shell.settings.assistantsText"]).toBe("Legg til {plugin}-tillegget for å søke i og lese møtene dine der. Det de leser, sendes til Anthropic eller OpenAI.");
    expect(en["shell.settings.assistantsCopied"]).toBe("Copied");
    expect(nb["shell.settings.assistantsCopied"]).toBe("Kopiert");
    expect(en["shell.settings.assistantsTitle"]).toBe(TITLE);
    expect(nb["shell.settings.assistantsTitle"]).toBe("Bruk møtene dine i Claude og Codex");
    expect(en["shell.settings.assistantsHelp"]).toBe("How to add it");
    expect(en["shell.settings.assistantsCopyClaude"]).toBe("Copy for Claude Code");
    expect(en["shell.settings.assistantsCopyCodex"]).toBe("Copy for Codex");
  });

  it("the texts that left are gone from both languages", () => {
    for (const key of ["Updated", "NotYet", "Off", "Fallback", "Privacy"]) {
      expect(`shell.settings.assistants${key}` in en, key).toBe(false);
      expect(`shell.settings.assistants${key}` in nb, key).toBe(false);
    }
  });
});

describe("Settings' words in the Norwegian part", () => {
  it("every key that is left has its Norwegian words", () => {
    for (const key of ["Title", "Text", "Help", "CopyClaude", "CopyCodex", "Copied"]) {
      const k = `shell.settings.assistants${key}` as keyof typeof en;
      expect(nb[k], key).toBeTruthy();
      expect(nb[k], key).not.toBe(en[k]);
    }
  });
});
