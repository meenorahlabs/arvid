// @vitest-environment jsdom
// The meeting panel's Notes tab as one list (panel/PanelNotes.tsx in PanelView). It weaves the newest lines main sends
// with the snapshot's `sheet` (the last 20 entries of every writer, cut by main) by the main window's rule: each entry
// right under the last line opened in its minute or earlier. A box is read-only text in the same colours, its head line
// "◆ <name> · <HH:MM> · <heading>", at most three lines of its text shown, a blank line taking none of them (the whole
// text and "Sources: …" stay in the page for a screen reader). A note that arrives gets the ring for 1.2 s, worked out
// from the keys of successive snapshots (none on the first, none when the meeting changes, none on the first after
// null, none for a moved box), and a new box alone comes into view. The panel says nothing aloud, asks for no keyboard and sends nothing to main. There are no switches; the
// transcript tab and the panel's tab bar are untouched.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
  emit: vi.fn(async () => {}),
}));
import { emit, emitTo } from "@tauri-apps/api/event";
import { PanelView } from "@/modules/capture/panel/PanelView";
import { SHEET_BOX } from "@/modules/capture/views/sheet-entry";
import { makeT, type Locale } from "@/shell/services";
import type { PanelSnapshot } from "@/modules/capture/lib/panelBridge";
import type { SheetEntry } from "@/modules/capture/lib/noteSheet";

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

const at = (h: number, m: number) => new Date(2026, 11, 17, h, m);
const LONG = `https://example.test/${"x".repeat(279)}`;
function box(n: number, h: number | null, m = 0, over: Partial<SheetEntry> = {}): SheetEntry {
  return {
    source: "assistant", key: `assistant:${n}`, at: h === null ? null : at(h, m).getTime(), precision: "minute",
    name: "Claude", heading: "Research: prices for a two-year term",
    text: "Two similar suppliers charge 3 900–4 600 kr a month for a two-year term.\nBoth add a start fee.",
    refs: "the two suppliers' price pages", ...over,
  };
}
const LINES = [
  { id: "n1", at: at(10, 4).toISOString(), text: "Price still open" },
  { id: "n2", at: at(10, 7).toISOString(), text: "Send the contract on Friday" },
];

function snap(over: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    v: 1, origin: "o", seq: 1, sentAt: 0, phase: "live",
    legStatus: { you: true, them: true }, degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false, dual: false, startedAt: at(10, 0).toISOString(), name: "Kundemøte Fjordlys", eventId: "e1", interim: null,
    tail: [], notes: LINES, visuals: [], visualsTotal: 0,
    imagesOpen: true, assistEnabled: true, assists: [], screenshotsRead: false, hideKey: null, assistants: ["claude", "cowork"],
    assistantChosen: null, sheet: [box(0, 10, 6)], ...over,
  };
}
type Over = { snapshot?: Partial<PanelSnapshot>; locale?: Locale };
function view(over: Over = {}) {
  const onKeyboard = vi.fn();
  const el = (o: Over) => (
    <PanelView snapshot={snap(o.snapshot)} stale={false} elapsedSeconds={0} t={makeT(o.locale ?? "en")}
      onStop={vi.fn()} onNote={vi.fn()} onVisual={vi.fn(async () => "ok" as const)} onCamera={vi.fn()} onScreenshot={vi.fn()}
      onOpenImages={vi.fn()} onAsk={vi.fn()} onOpenAssist={vi.fn()} onHide={vi.fn()} onShowMain={vi.fn()} onMoveDisplay={vi.fn()}
      onKeyboard={onKeyboard} onOpenInAssistant={vi.fn()} />
  );
  const r = render(el(over));
  return { onKeyboard, rerender: (o: Over) => r.rerender(el({ ...over, ...o })) };
}
const toNotes = (name = "Notes") => fireEvent.click(screen.getByRole("tab", { name }));
const body = () => screen.getByRole("tabpanel");
const classes = (el: Element) => el.className.split(/\s+/).filter(Boolean);

describe("the panel's one list", () => {
  it("has no switches and leaves the tab bar as it is; a box sits between the lines by its time", () => {
    view();
    expect(screen.getAllByRole("tab").every((tab) => !(tab.textContent ?? "").includes("·"))).toBe(true);
    toNotes();
    expect(screen.queryByRole("group", { name: "Which notes" })).toBeNull();
    expect(within(body()).queryByRole("button", { name: /notes/i })).toBeNull();
    const text = body().textContent ?? "";
    expect(text.indexOf("Price still open")).toBeLessThan(text.indexOf("Research: prices"));
    expect(text.indexOf("Research: prices")).toBeLessThan(text.indexOf("Send the contract on Friday"));
  });

  it("a box: its head line, then one text element with the text's lines and Sources at its end, each dir=auto, a note named for its writer and time, the one constant's colours, never focusable", () => {
    view();
    toNotes();
    const note = screen.getByRole("note", { name: "Note from Claude, 10:06" }) as HTMLElement;
    const lines = Array.from(note.querySelectorAll("p"));
    expect(lines.map((p) => p.textContent)).toEqual([
      "◆ Claude · 10:06 · Research: prices for a two-year term",
      "Two similar suppliers charge 3 900–4 600 kr a month for a two-year term.\nBoth add a start fee.\nSources: the two suppliers' price pages",
    ]);
    for (const p of lines) expect(p.getAttribute("dir")).toBe("auto");
    // The three-line cut sits on that one element, whose lines are one text broken at "\n"; Sources is an inline span at its end.
    expect(classes(lines[1])).toEqual(expect.arrayContaining(["line-clamp-3", "whitespace-pre-line"]));
    expect(note.querySelectorAll(".line-clamp-3")).toHaveLength(1);
    expect(Array.from(lines[1].children).map((el) => [el.tagName, el.textContent])).toEqual([["SPAN", "Sources: the two suppliers' price pages"]]);
    const probe = document.createElement("div");
    probe.style.backgroundColor = SHEET_BOX.fill;
    probe.style.borderColor = SHEET_BOX.line;
    expect([note.style.backgroundColor, note.style.borderColor]).toEqual([probe.style.backgroundColor, probe.style.borderColor]);
    expect(note.hasAttribute("tabindex")).toBe(false);
    expect(note.querySelectorAll("textarea, input, button, a, [tabindex], [contenteditable]")).toHaveLength(0);
  });

  it("a long note shows its head line and at most three lines of text; the whole text and Sources stay in the page", () => {
    const text = `${"t".repeat(800)}…`;
    view({ snapshot: { sheet: [box(0, 10, 6, { text })] } });
    toNotes();
    const note = screen.getByRole("note");
    const clamp = note.querySelector(".line-clamp-3");
    expect(clamp).not.toBeNull();
    expect(clamp!.contains(note.querySelector("p"))).toBe(false);
    expect(clamp!.textContent).toBe(`${text}\nSources: the two suppliers' price pages`);
  });

  it("a blank line in a note's text takes none of its three lines in the panel", () => {
    view({ snapshot: { sheet: [box(0, 10, 6, { text: "First point.\n\n   \nSecond point.\n" }), box(1, 10, 30, { text: "\nOnly line.", refs: null })] } });
    toNotes();
    expect(screen.getAllByRole("note").map((n) => n.querySelector(".line-clamp-3")!.textContent))
      .toEqual(["First point.\nSecond point.\nSources: the two suppliers' price pages", "Only line."]);
  });

  it("markup and addresses a note holds are text: no link and no tag, the sources too", () => {
    view({ snapshot: { sheet: [box(0, 10, 6, { name: "Codex", heading: "<b>Bold</b>", text: "<script>alert(1)</script>", refs: "javascript:alert(1), https://example.test/a?b=1" })] } });
    toNotes();
    const note = screen.getByRole("note");
    expect(note.querySelector("a, b, script")).toBeNull();
    expect(within(note).queryByRole("link")).toBeNull();
    expect(note.textContent).toContain("◆ Codex · 10:06 · <b>Bold</b>");
    expect(note.textContent).toContain("<script>alert(1)</script>\nSources: javascript:alert(1), https://example.test/a?b=1");
  });

  it("a 300-character word breaks inside the 240-px list and widens nothing", () => {
    view({ snapshot: { sheet: [box(0, 10, 6, { refs: LONG })] } });
    toNotes();
    const note = screen.getByRole("note");
    expect(classes(note)).toEqual(expect.arrayContaining(["min-w-0", "[overflow-wrap:anywhere]"]));
    expect(note.textContent).toContain(LONG);
  });

  it("a note that arrives gets the ring for 1.2 s; none on the first snapshot, none for a moved box, none when the meeting changes, none on the first answer after null", () => {
    vi.useFakeTimers();
    const v = view();
    toNotes();
    expect(screen.getByRole("note").hasAttribute("data-arrived")).toBe(false);
    v.rerender({ snapshot: { sheet: [box(0, 10, 6), box(1, 10, 8)] } });
    const fresh = screen.getByRole("note", { name: "Note from Claude, 10:08" });
    expect(fresh.getAttribute("data-arrived")).toBe("fade");
    expect(screen.getByRole("note", { name: "Note from Claude, 10:06" }).hasAttribute("data-arrived")).toBe(false);
    act(() => { vi.advanceTimersByTime(1199); });
    expect(fresh.getAttribute("data-arrived")).toBe("fade");
    act(() => { vi.advanceTimersByTime(1); });
    expect(fresh.hasAttribute("data-arrived")).toBe(false);
    v.rerender({ snapshot: { sheet: [box(0, 10, 9), box(1, 10, 8)] } });
    expect(screen.getAllByRole("note").some((n) => n.hasAttribute("data-arrived"))).toBe(false);
    v.rerender({ snapshot: { startedAt: at(11, 0).toISOString(), sheet: [box(0, 10, 9), box(1, 10, 8), box(2, 10, 10)] } });
    expect(screen.getAllByRole("note").some((n) => n.hasAttribute("data-arrived"))).toBe(false);
    // The same meeting: the read goes to null (Clear, or the notes switched off) and its first answer reaches the open panel.
    v.rerender({ snapshot: { startedAt: at(11, 0).toISOString(), sheet: null } });
    expect(screen.queryAllByRole("note")).toEqual([]);
    v.rerender({ snapshot: { startedAt: at(11, 0).toISOString(), sheet: [box(0, 10, 9), box(1, 10, 8), box(2, 10, 10), box(3, 10, 12)] } });
    expect(screen.getAllByRole("note")).toHaveLength(4);
    expect(screen.getAllByRole("note").some((n) => n.hasAttribute("data-arrived"))).toBe(false);
  });

  it("the newest is kept in view when only a new box comes; an old one dropped by the cut or a moved box leaves the list where it is", () => {
    const v = view({ snapshot: { sheet: [box(0, 10, 6), box(1, 10, 8)] } });
    toNotes();
    const list = screen.getByText("Price still open").closest(".overflow-y-auto") as HTMLElement;
    Object.defineProperty(list, "scrollHeight", { configurable: true, get: () => 900 });
    list.scrollTop = 0;
    v.rerender({ snapshot: { sheet: [box(1, 10, 8)] } });
    expect(list.scrollTop).toBe(0);
    v.rerender({ snapshot: { sheet: [box(1, 10, 9)] } });
    expect(list.scrollTop).toBe(0);
    v.rerender({ snapshot: { sheet: [box(1, 10, 9), box(2, 10, 10)] } });
    expect(list.scrollTop).toBe(900);
  });

  it("says nothing aloud, sends nothing to main, asks for no keyboard and moves no focus, when a box comes and when it is pressed", () => {
    const v = view();
    toNotes();
    (document.activeElement as HTMLElement | null)?.blur();
    const before = document.activeElement;
    vi.mocked(emitTo).mockClear();
    vi.mocked(emit).mockClear();
    const note = screen.getByRole("note");
    fireEvent.pointerDown(note);
    fireEvent.click(note);
    v.rerender({ snapshot: { sheet: [box(0, 10, 6), box(1, 10, 8)] } });
    expect(body().querySelector("[aria-live], [role='status'], [role='alert']")).toBeNull();
    expect(vi.mocked(emitTo)).not.toHaveBeenCalled();
    expect(vi.mocked(emit)).not.toHaveBeenCalled();
    expect(v.onKeyboard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(before);
  });

  it("Notes appear here. only with neither lines nor entries; entries alone are shown; without the sheet the lines as before", () => {
    view({ snapshot: { notes: [], sheet: [] } });
    toNotes();
    expect(within(body()).getByText("Notes appear here.")).not.toBeNull();
    cleanup();
    view({ snapshot: { notes: [], sheet: [box(0, 10, 6)] } });
    toNotes();
    expect(within(body()).queryByText("Notes appear here.")).toBeNull();
    expect(screen.getByRole("note")).not.toBeNull();
    cleanup();
    for (const none of [null, undefined]) {
      view({ snapshot: { sheet: none as never } });
      toNotes();
      expect(screen.queryByRole("note")).toBeNull();
      expect(within(body()).getByText("Price still open")).not.toBeNull();
      cleanup();
    }
  });

  it("speaks Norwegian", () => {
    view({ locale: "nb", snapshot: { sheet: [box(0, 10, 6, { name: null })] } });
    toNotes("Notater");
    const note = screen.getByRole("note", { name: "Notat fra Assistent, 10:06" });
    expect(note.querySelector("p")!.textContent).toBe("◆ Assistent · 10:06 · Research: prices for a two-year term");
    expect(note.textContent).toContain("Kilder: the two suppliers' price pages");
  });
});
