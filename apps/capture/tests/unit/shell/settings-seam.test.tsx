// @vitest-environment jsdom
// The modules' parts of Settings: each module's part names one of the shell's sections (contract.ts,
// `settings.section`), and the shell draws it in that section's panel, in registry order, after the section's own
// parts, inside the module's own services provider, and only while Settings is open. Tauri is mocked: every command
// answers nothing, and the native menu's events are kept so a test can fire ⌘,.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MicIcon } from "lucide-react";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));
const menu = vi.hoisted(() => {
  const handlers = new Map<string, (e: { payload: unknown }) => void>();
  return { handlers, fire: (name: string) => handlers.get(name)?.({ payload: null }) };
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    menu.handlers.set(name, cb);
    return () => menu.handlers.delete(name);
  }),
}));

import { Shell } from "@/shell/Shell";
import type { ModuleDefinition } from "@/shell/contract";
import { useShell } from "@/shell/services";

afterEach(() => { cleanup(); menu.handlers.clear(); });

const settle = async () => { for (let i = 0; i < 5; i += 1) await act(async () => {}); };
const openSettings = async () => { await act(async () => { menu.fire("menu:settings"); }); await settle(); };
// A part reads its words through its own services provider, so a part drawn outside it would throw.
const part = (word: string) => function Part() {
  const { t } = useShell();
  return <p>{`${word} · ${t("shell.settings.done")}`}</p>;
};
const mod = (id: string, section: string, word: string) =>
  ({ id, title: "capture.title", icon: MicIcon, settings: { Section: part(word), section } }) as unknown as ModuleDefinition;
const panel = (id: string) => document.getElementById(`settings-panel-${id}`);

describe("the modules' parts of Settings", () => {
  it("draws each module's part in the section it names, in registry order, after the section's own parts", async () => {
    render(<Shell modules={[mod("x", "meetings", "First"), mod("y", "language", "Second"), mod("z", "meetings", "Third")]} />);
    await settle();
    await openSettings();
    const first = screen.getByText("First · Done");
    const second = screen.getByText("Second · Done");
    const third = screen.getByText("Third · Done");
    expect([panel("meetings")?.contains(first), panel("meetings")?.contains(third), panel("language")?.contains(second)]).toEqual([true, true, true]);
    expect(panel("meetings")?.contains(second)).toBe(false);
    expect(first.compareDocumentPosition(third) & Node.DOCUMENT_POSITION_FOLLOWING, "registry order").toBeTruthy();
    const select = panel("language")?.querySelector("select");
    expect(select, "the language part").toBeTruthy();
    expect(select!.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING, "after the section's own part").toBeTruthy();
  });

  it("is mounted only while Settings is open", async () => {
    render(<Shell modules={[mod("x", "language", "First")]} />);
    await settle();
    expect(screen.queryByText("First · Done")).toBeNull();
    await openSettings();
    expect(panel("language")?.contains(screen.getByText("First · Done"))).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Done" })); });
    expect(screen.queryByText("First · Done")).toBeNull();
  });
});
