// @vitest-environment jsdom
// Nothing on the notes page moves (the part jsdom can hold; the pixels are the build's pixel check). Opening and
// closing the "Open in…" list adds or removes only the list's own layer, an absolutely placed element in the button's
// wrapper: every other element of the notes card, with and without the assistants' boxes, and of the panel (its header
// rows, the notice, its Notes tab) keeps its place in the tree and its classes. Boxes arriving at go-live and going at
// Clear change nothing above the scroll area, nothing of the title, the byline, the divider or the lines, and nothing
// of the bar.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
  emit: vi.fn(async () => {}),
}));
import { renderInShell } from "../../../../helpers/renderInShell";
import { NotesSection } from "@/modules/capture/views/notes";
import { OpenInMenu, PluginWords } from "@/components/blocks/open-in-menu";
import { PanelView } from "@/modules/capture/panel/PanelView";
import type { PanelSnapshot } from "@/modules/capture/lib/panelBridge";
import type { SheetEntry } from "@/modules/capture/lib/noteSheet";
import { makeT } from "@/shell/services";

afterEach(() => { cleanup(); });

const t = makeT("en");
const ENTRY: SheetEntry = {
  source: "assistant", key: "assistant:0", at: new Date(2026, 11, 17, 10, 14).getTime(), precision: "minute",
  name: "Claude", heading: "Price agreed", text: "Fjordlys pays.", refs: "transcript 10:12",
};

/** Every element under `root` but the list's layer and drawn icons: its depth, its tag, its classes. */
function shape(root: Element): string[] {
  const out: string[] = [];
  const walk = (el: Element, depth: number) => {
    if (el.getAttribute("role") === "menu" || el instanceof SVGElement) return;
    out.push(`${depth} ${el.tagName} ${el.getAttribute("class") ?? ""}`);
    for (const child of Array.from(el.children)) walk(child, depth + 1);
  };
  walk(root, 0);
  return out;
}

function card(sheet: SheetEntry[] | null) {
  const barEnd = (
    <>
      <PluginWords t={t} onHowTo={vi.fn()} />
      <OpenInMenu t={t} assistants={["claude", "cowork", "codex"]} chosen={null} onOpen={vi.fn()} onHowTo={vi.fn()} />
    </>
  );
  const el = (entries: SheetEntry[] | null) => (
    <NotesSection details={{ name: "Kundemøte Fjordlys", participants: "", topic: "", references: "" }} onDetails={vi.fn()}
      titleLocked={false} notes={[{ id: "a", at: new Date(2026, 11, 17, 10, 5), text: "Agenda." }]} onNotes={vi.fn()}
      onFlush={vi.fn()} statusLine="Notes saved" barEnd={barEnd} sheet={entries} />
  );
  const r = renderInShell(el(sheet));
  return { section: () => r.container.querySelector("section")!, rerender: (entries: SheetEntry[] | null) => r.rerender(el(entries)) };
}

describe("nothing on the notes page moves", () => {
  it("opening and closing the list in the main window changes only its own layer, with and without a box", () => {
    for (const notes of [null, [ENTRY]]) {
      const c = card(notes);
      const before = shape(c.section());
      fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
      const menu = screen.getByRole("menu");
      expect(c.section().contains(menu)).toBe(true);
      expect(menu.className.split(/\s+/)).toContain("absolute");
      expect(shape(c.section())).toEqual(before);
      fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
      expect(screen.queryByRole("menu")).toBeNull();
      expect(shape(c.section())).toEqual(before);
      cleanup();
    }
  });

  it("boxes arriving at go-live and going at Clear change nothing above the scroll area, nothing of the title, the byline, the divider or the line, and nothing of the bar", () => {
    const c = card(null);
    const area = () => c.section().firstElementChild!;
    const kept = () => [
      area().getAttribute("class"),
      ...Array.from(area().children).slice(0, 3).map((el) => shape(el).join("\n")),
      shape(screen.getByRole("textbox", { name: "Note at 10:05" }).parentElement!).join("\n"),
      shape(c.section().lastElementChild!).join("\n"),
    ];
    const without = shape(c.section());
    const parts = kept();
    c.rerender([ENTRY]);
    expect(screen.getByRole("note")).not.toBeNull();
    expect(kept()).toEqual(parts);
    c.rerender(null);
    expect(shape(c.section())).toEqual(without);
  });

  it("opening and closing the list in the panel changes nothing of its header, its notice or its Notes tab with a box", () => {
    const snapshot: PanelSnapshot = {
      v: 1, origin: "o", seq: 1, sentAt: 0, phase: "live",
      legStatus: { you: true, them: true }, degradedLegs: { you: false, them: false, unattributed: false },
      micMuted: false, dual: false, startedAt: null, name: "Kundemøte Fjordlys", eventId: "e1", interim: null,
      tail: [], notes: [], visuals: [], visualsTotal: 0, imagesOpen: true, assistEnabled: true, assists: [], screenshotsRead: false,
      hideKey: null, assistants: ["claude", "cowork"], assistantChosen: null, sheet: [ENTRY],
    };
    const { container } = render(
      <PanelView snapshot={snapshot} stale={false} elapsedSeconds={0} t={t} onStop={vi.fn()} onNote={vi.fn()}
        onVisual={vi.fn(async () => "ok" as const)} onCamera={vi.fn()} onScreenshot={vi.fn()} onOpenImages={vi.fn()} onAsk={vi.fn()}
        onOpenAssist={vi.fn()} onHide={vi.fn()} onShowMain={vi.fn()} onMoveDisplay={vi.fn()} onKeyboard={vi.fn()} onOpenInAssistant={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
    expect(screen.getByRole("note", { name: "Note from Claude, 10:14" })).not.toBeNull();
    const root = container.firstElementChild!;
    const before = shape(root);
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    expect(screen.getByRole("menu").className.split(/\s+/)).toContain("absolute");
    expect(shape(root)).toEqual(before);
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    expect(shape(root)).toEqual(before);
  });
});
