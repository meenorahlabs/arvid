// @vitest-environment jsdom
// The notes page as one sheet (views/notes.tsx with views/sheet-entry.tsx). The person's lines stay as they are: one
// line block per line, editable, in her order, Enter and Backspace as before. Every note another writer saved shows
// between them as a read-only box, right under the last of her lines opened in the note's minute or earlier, headed
// "◆ <name> · <HH:MM> · <heading>", then its text and "Sources: …", in the colours of one constant. A box is a `note`
// named "Note from Claude, 10:06", never focusable and never part of notes.txt. A note that arrives (a key the previous
// answer did not hold) gets a ring for 1.2 s (still with reduced motion) and one polite line for a screen reader; the
// first answer marks none. When a box lands the page keeps the bottom in sight if it was at the bottom, else holds the
// focused line in view (or the first line or box in view) where it is on screen. Without the sheet (null: the feature
// off, before the first answer, after Clear) the card is exactly as before.
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { NotesSection } from "@/modules/capture/views/notes";
import { SHEET_BOX } from "@/modules/capture/views/sheet-entry";
import type { SheetEntry } from "@/modules/capture/lib/noteSheet";
import type { NoteEntry } from "@arvid/core/hooks/useNotesSave";
import { serializeNotes } from "@arvid/core/lib/transcript";
import { makeT } from "@/shell/services";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 17, h, m, s);
const line = (id: string, h: number, m: number, text: string): NoteEntry => ({ id, at: at(h, m), text });
function box(n: number, h: number | null, m = 0, over: Partial<SheetEntry> = {}): SheetEntry {
  return {
    source: "assistant", key: `assistant:${n}`, at: h === null ? null : at(h, m).getTime(), precision: "minute",
    name: "Claude", heading: "Research: prices for a two-year term",
    text: "Two similar suppliers charge 3 900–4 600 kr a month for a two-year term.\nBoth add a start fee.",
    refs: "the two suppliers' price pages", ...over,
  };
}
const KARI = [line("a", 10, 2, "Fjordlys wants a two-year term"), line("b", 10, 4, "Price still open"), line("c", 10, 7, "Send the contract on Friday")];
const LONG = `https://example.test/${"x".repeat(279)}`;
const classes = (el: Element) => el.className.split(/\s+/).filter(Boolean);
const rect = (top: number, height = 28) =>
  ({ top, bottom: top + height, left: 0, right: 600, width: 600, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

/** The page with her lines in state (as Capture's Activity holds them) and the sheet the test hands it. */
function sheetPage(o: { notes?: NoteEntry[]; sheet?: SheetEntry[] | null; locale?: "en" | "nb" } = {}) {
  const seen: { notes: NoteEntry[] } = { notes: o.notes ?? KARI };
  function Host({ sheet }: { sheet: SheetEntry[] | null | undefined }) {
    const [notes, setNotes] = useState<NoteEntry[]>(o.notes ?? KARI);
    seen.notes = notes;
    return (
      <NotesSection details={{ name: "Kundemøte Fjordlys", participants: "", topic: "", references: "" }} onDetails={vi.fn()}
        titleLocked={false} notes={notes} onNotes={(update) => setNotes(update)} onFlush={vi.fn()} statusLine="Notes saved"
        {...(sheet === undefined ? {} : { sheet })} />
    );
  }
  const shell = stubShell({ t: makeT(o.locale ?? "en"), locale: o.locale ?? "en" });
  const r = renderInShell(<Host sheet={"sheet" in o ? o.sheet : [box(0, 10, 6)]} />, { shell });
  const section = () => r.container.querySelector("section")!;
  const area = () => section().firstElementChild as HTMLElement;
  return {
    section, area,
    notes: () => seen.notes,
    rerender: (sheet: SheetEntry[] | null | undefined) => r.rerender(<Host sheet={sheet} />),
    lineOf: (text: string) => screen.getByDisplayValue(text) as HTMLTextAreaElement,
    /** Top to bottom: each line by its text (an empty one by its name), each box by its name. */
    order: () => Array.from(area().querySelectorAll("textarea, [role='note']"))
      .map((el) => (el.tagName === "TEXTAREA" ? (el as HTMLTextAreaElement).value || el.getAttribute("aria-label") : el.getAttribute("aria-label"))),
    polite: () => section().querySelector('[aria-live="polite"]'),
  };
}
/** The scroll area's sizes: 1200 px of content in a 300-px view, `grow` more once a box is drawn. */
function sizes(area: HTMLElement, grow: number) {
  const drawn = () => area.querySelector('[role="note"]') !== null;
  Object.defineProperty(area, "scrollHeight", { configurable: true, get: () => (drawn() ? 1200 + grow : 1200) });
  Object.defineProperty(area, "clientHeight", { configurable: true, get: () => 300 });
  return drawn;
}
const reducedMotion = () => vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
  matches: query === "(prefers-reduced-motion: reduce)", media: query, onchange: null,
  addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
})));

describe("the notes page as one sheet", () => {
  it("has no tabs and no switch, with boxes, with an empty sheet and without the sheet", () => {
    for (const sheet of [[box(0, 10, 6)], [], null, undefined]) {
      sheetPage({ sheet });
      expect(screen.queryByRole("tablist")).toBeNull();
      expect(screen.queryAllByRole("tab")).toEqual([]);
      expect(screen.queryByRole("tabpanel")).toBeNull();
      cleanup();
    }
  });

  it("draws a note right under the last line opened in its minute or earlier; her lines keep their order", () => {
    const p = sheetPage();
    expect(p.order()).toEqual(["Fjordlys wants a two-year term", "Price still open", "Note from Claude, 10:06", "Send the contract on Friday"]);
  });

  it("a box at the top, one between lines and one at the end; a note with no time goes after the last line", () => {
    const p = sheetPage({ sheet: [box(0, 10, 1, { heading: "Top" }), box(1, 10, 5), box(2, 10, 30), box(3, null, 0, { name: null })] });
    expect(p.order()).toEqual([
      "Note from Claude, 10:01", "Fjordlys wants a two-year term", "Price still open", "Note from Claude, 10:05",
      "Send the contract on Friday", "Note from Claude, 10:30", "Note from Assistant",
    ]);
  });

  it("with no lines yet the boxes come first and the empty writing line after them", () => {
    const p = sheetPage({ notes: [], sheet: [box(0, 10, 6)] });
    expect(p.order()).toEqual(["Note from Claude, 10:06", "Notes"]);
    expect(screen.getByRole("textbox", { name: "Notes" }).getAttribute("placeholder")).toBe("Jot the agenda — keep going once the meeting starts.");
  });

  it("a box: one head line ◆ name · time · heading, then the text's lines, then Sources, all of it, every line dir=auto; the diamond is hidden from a screen reader", () => {
    sheetPage();
    const note = screen.getByRole("note", { name: "Note from Claude, 10:06" });
    const lines = Array.from(note.querySelectorAll("p"));
    expect(lines.map((p) => p.textContent)).toEqual([
      "◆ Claude · 10:06 · Research: prices for a two-year term",
      "Two similar suppliers charge 3 900–4 600 kr a month for a two-year term.",
      "Both add a start fee.",
      "Sources: the two suppliers' price pages",
    ]);
    for (const p of lines) expect(p.getAttribute("dir"), p.textContent ?? "").toBe("auto");
    expect(within(lines[0]).getByText("◆").getAttribute("aria-hidden")).toBe("true");
    expect(note.querySelector(".line-clamp-3")).toBeNull();
  });

  it("without a name it says Assistant; without a time, a heading or sources that part is left out", () => {
    sheetPage({ sheet: [box(0, 10, 6, { name: null }), box(1, null, 0, { heading: "Remember" }), box(2, 10, 30, { heading: null, refs: null })] });
    expect(screen.getAllByRole("note").map((n) => n.querySelector("p")!.textContent))
      .toEqual(["◆ Assistant · 10:06 · Research: prices for a two-year term", "◆ Claude · 10:30", "◆ Claude · Remember"]);
    expect(screen.getByRole("note", { name: "Note from Claude, 10:30" }).textContent).not.toContain("Sources");
  });

  it("the box's fill and line are the one constant's colours, so another colour is a one-line change", () => {
    sheetPage();
    const note = screen.getByRole("note", { name: "Note from Claude, 10:06" }) as HTMLElement;
    const probe = document.createElement("div");
    probe.style.backgroundColor = SHEET_BOX.fill;
    probe.style.borderColor = SHEET_BOX.line;
    expect(note.style.backgroundColor).not.toBe("");
    expect([note.style.backgroundColor, note.style.borderColor]).toEqual([probe.style.backgroundColor, probe.style.borderColor]);
  });

  it("each box is a note named for its writer and time, never editable and never focusable; the lines stay the only text fields", () => {
    sheetPage({ sheet: [box(0, 10, 6), box(1, null, 0, { name: "Codex" })] });
    const notes = screen.getAllByRole("note");
    expect(notes.map((n) => n.getAttribute("aria-label"))).toEqual(["Note from Claude, 10:06", "Note from Codex"]);
    for (const n of notes) {
      expect(n.hasAttribute("tabindex")).toBe(false);
      expect(n.closest("[contenteditable]")).toBeNull();
      expect(n.querySelectorAll("textarea, input, select, button, a, [tabindex], [contenteditable]")).toHaveLength(0);
    }
    expect(screen.getAllByRole("textbox", { name: /^Note at / })).toHaveLength(3);
  });

  it("markup and addresses a note holds are text: no link and no tag, the sources too", () => {
    sheetPage({ sheet: [box(0, 10, 6, { name: "Codex", heading: "<b>Bold</b>", text: "<script>alert(1)</script>", refs: "javascript:alert(1), https://example.test/a?b=1" })] });
    const note = screen.getByRole("note");
    expect(note.querySelector("a, b, script")).toBeNull();
    expect(within(note).queryByRole("link")).toBeNull();
    expect(note.textContent).toContain("◆ Codex · 10:06 · <b>Bold</b>");
    expect(note.textContent).toContain("<script>alert(1)</script>");
    expect(note.textContent).toContain("Sources: javascript:alert(1), https://example.test/a?b=1");
  });

  it("a 300-character word breaks inside the box, which stays in the writing column beside the empty time margin", () => {
    sheetPage({ sheet: [box(0, 10, 6, { refs: LONG })] });
    const note = screen.getByRole("note");
    expect(classes(note)).toEqual(expect.arrayContaining(["min-w-0", "flex-1", "[overflow-wrap:anywhere]"]));
    expect(note.textContent).toContain(LONG);
    const row = note.parentElement!;
    expect(classes(row)).toContain("flex");
    expect(classes(row.firstElementChild!)).toEqual(expect.arrayContaining(["w-12", "shrink-0"]));
    expect([row.firstElementChild!.textContent, row.firstElementChild!.getAttribute("aria-hidden")]).toEqual(["", "true"]);
  });

  it("Enter puts the new line right after the current one and gives it the caret; Backspace in an empty line under a box goes back to the line above, past the box", () => {
    // Enter at 10:20 stamps the new line 10:20, so it shows under the 10:06 box.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at(10, 20));
    const p = sheetPage({ sheet: [box(0, 10, 6)] });
    fireEvent.keyDown(p.lineOf("Price still open"), { key: "Enter" });
    expect(p.notes().map((n) => n.text)).toEqual(["Fjordlys wants a two-year term", "Price still open", "", "Send the contract on Friday"]);
    const fresh = document.activeElement as HTMLTextAreaElement;
    expect([fresh.tagName, fresh.value]).toEqual(["TEXTAREA", ""]);
    expect(p.order()).toEqual(["Fjordlys wants a two-year term", "Price still open", "Note from Claude, 10:06", fresh.getAttribute("aria-label"), "Send the contract on Friday"]);
    fireEvent.keyDown(fresh, { key: "Backspace" });
    expect(p.notes().map((n) => n.text)).toEqual(["Fjordlys wants a two-year term", "Price still open", "Send the contract on Friday"]);
    expect(document.activeElement).toBe(p.lineOf("Price still open"));
  });

  it("a box arriving above the line being typed keeps that line's own textarea, its focus and its selection", () => {
    const p = sheetPage({ sheet: [] });
    const typing = p.lineOf("Send the contract on Friday");
    typing.focus();
    typing.setSelectionRange(5, 12);
    p.rerender([box(0, 10, 5)]);
    expect(p.order()).toEqual(["Fjordlys wants a two-year term", "Price still open", "Note from Claude, 10:05", "Send the contract on Friday"]);
    expect(p.lineOf("Send the contract on Friday")).toBe(typing);
    expect(document.activeElement).toBe(typing);
    expect([typing.selectionStart, typing.selectionEnd]).toEqual([5, 12]);
  });

  it("Enter on a line with lines and boxes below it: every line below keeps its own textarea", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at(10, 20));
    const p = sheetPage({ sheet: [box(0, 10, 3), box(1, 10, 6)] });
    const texts = ["Price still open", "Send the contract on Friday"];
    const before = texts.map((text) => p.lineOf(text));
    fireEvent.keyDown(p.lineOf("Fjordlys wants a two-year term"), { key: "Enter" });
    expect(p.notes()).toHaveLength(4);
    texts.forEach((text, i) => expect(p.lineOf(text), text).toBe(before[i]));
  });

  it("a keystroke in a line draws no box again", () => {
    // Each entry counts the reads of its text; in the main window only the box reads it, once per drawing.
    let reads = 0;
    const counted = (e: SheetEntry): SheetEntry => {
      const { text, ...rest } = e;
      return Object.defineProperty({ ...rest }, "text", { enumerable: true, get: () => { reads += 1; return text; } }) as SheetEntry;
    };
    const p = sheetPage({ sheet: [counted(box(0, 10, 3)), counted(box(1, 10, 6))] });
    expect(reads).toBeGreaterThan(0);
    const before = reads;
    fireEvent.change(p.lineOf("Price still open"), { target: { value: "Price still open, ask again" } });
    expect(p.notes()[1].text).toBe("Price still open, ask again");
    expect(reads - before).toBe(0);
  });

  it("a note that arrives gets the ring and one polite line, both gone after 1.2 s; the first answer marks none", () => {
    vi.useFakeTimers();
    const p = sheetPage({ sheet: [box(0, 10, 3)] });
    expect(screen.getByRole("note").hasAttribute("data-arrived")).toBe(false);
    expect(p.polite()!.textContent).toBe("");
    p.rerender([box(0, 10, 3), box(1, 10, 6)]);
    const fresh = screen.getByRole("note", { name: "Note from Claude, 10:06" });
    expect(fresh.getAttribute("data-arrived")).toBe("fade");
    expect(screen.getByRole("note", { name: "Note from Claude, 10:03" }).hasAttribute("data-arrived")).toBe(false);
    expect(p.polite()!.textContent).toBe("New note from Claude");
    act(() => { vi.advanceTimersByTime(1199); });
    expect(fresh.getAttribute("data-arrived")).toBe("fade");
    act(() => { vi.advanceTimersByTime(1); });
    expect(fresh.hasAttribute("data-arrived")).toBe(false);
    expect(p.polite()!.textContent).toBe("");
  });

  it("several at once say New notes; a note with no name says its writer's word", () => {
    vi.useFakeTimers();
    const p = sheetPage({ sheet: [] });
    p.rerender([box(0, 10, 3), box(1, 10, 6, { name: "Codex" })]);
    expect(p.polite()!.textContent).toBe("New notes");
    expect(screen.getAllByRole("note").map((n) => n.getAttribute("data-arrived"))).toEqual(["fade", "fade"]);
    act(() => { vi.advanceTimersByTime(1200); });
    p.rerender([box(0, 10, 3), box(1, 10, 6, { name: "Codex" }), box(2, 10, 30, { name: null })]);
    expect(p.polite()!.textContent).toBe("New note from Assistant");
  });

  it("a box that moves is not marked again: the mark follows the note, not where it is drawn", () => {
    vi.useFakeTimers();
    const p = sheetPage({ sheet: [box(0, 10, 6)] });
    p.rerender([box(0, 10, 8)]);
    expect(p.order()).toEqual(["Fjordlys wants a two-year term", "Price still open", "Send the contract on Friday", "Note from Claude, 10:08"]);
    expect(screen.getByRole("note").hasAttribute("data-arrived")).toBe(false);
    expect(p.polite()!.textContent).toBe("");
  });

  it("after the sheet goes (Clear, or the next meeting) the next first answer marks none, and the card is as before in between", () => {
    vi.useFakeTimers();
    const p = sheetPage({ sheet: [box(0, 10, 3)] });
    p.rerender(null);
    expect(p.polite()).toBeNull();
    expect(p.area().style.overflowAnchor).toBe("");
    p.rerender([box(0, 10, 3), box(1, 10, 6)]);
    expect(screen.getAllByRole("note").some((n) => n.hasAttribute("data-arrived"))).toBe(false);
    expect(p.polite()!.textContent).toBe("");
  });

  it("with reduced motion the ring is shown still for 1.2 s, then gone", () => {
    vi.useFakeTimers();
    reducedMotion();
    const p = sheetPage({ sheet: [] });
    p.rerender([box(0, 10, 6)]);
    const fresh = screen.getByRole("note");
    expect(fresh.getAttribute("data-arrived")).toBe("still");
    act(() => { vi.advanceTimersByTime(1199); });
    expect(fresh.getAttribute("data-arrived")).toBe("still");
    act(() => { vi.advanceTimersByTime(1); });
    expect(fresh.hasAttribute("data-arrived")).toBe(false);
  });

  it("without the sheet the card is as before: the scroll area's classes, no style, no polite line, two parts", () => {
    for (const sheet of [null, undefined]) {
      const p = sheetPage({ sheet });
      expect(classes(p.area()).sort()).toEqual(["flex-1", "min-h-0", "overflow-y-auto", "pb-6", "pt-8", "px-9"].sort());
      expect(p.area().getAttribute("style")).toBeNull();
      expect(p.polite()).toBeNull();
      expect(p.section().children).toHaveLength(2);
      expect(screen.queryAllByRole("note")).toEqual([]);
      cleanup();
    }
  });

  it("from the first answer, an empty one too, the scroll area keeps its classes and gets overflow-anchor: none, and one empty polite line sits between it and the bar", () => {
    for (const sheet of [[], [box(0, 10, 6)]]) {
      const p = sheetPage({ sheet });
      expect(classes(p.area()).sort()).toEqual(["flex-1", "min-h-0", "overflow-y-auto", "pb-6", "pt-8", "px-9"].sort());
      expect(p.area().style.overflowAnchor).toBe("none");
      const polite = p.polite()!;
      expect([polite.textContent, polite.previousElementSibling, polite.nextElementSibling]).toEqual(["", p.area(), p.section().lastElementChild]);
      expect(classes(polite)).toContain("sr-only");
      cleanup();
    }
  });

  it("a note landing while the page is at its bottom (within 4 px) keeps the bottom in sight; 5 px above it, the scroll is left alone", () => {
    for (const [from, to] of [[896, 1300], [895, 895]]) {
      const p = sheetPage({ sheet: [] });
      sizes(p.area(), 100);
      p.area().scrollTop = from;
      p.rerender([box(0, 10, 30)]);
      expect(p.area().scrollTop, `from ${from}`).toBe(to);
      cleanup();
    }
  });

  it("otherwise the focused line, in view, keeps its place on screen when a box lands above it: the scroll moves by the box; focus and caret stay", () => {
    const p = sheetPage({ sheet: [] });
    const area = p.area();
    const drawn = sizes(area, 60);
    area.getBoundingClientRect = () => rect(100, 300);
    const [a, b, c] = KARI.map((l) => p.lineOf(l.text));
    a.getBoundingClientRect = () => rect(120);
    b.getBoundingClientRect = () => rect(160);
    c.getBoundingClientRect = () => rect(drawn() ? 260 : 200);
    area.scrollTop = 400;
    c.focus();
    c.setSelectionRange(4, 4);
    p.rerender([box(0, 10, 5)]);
    expect(area.scrollTop).toBe(460);
    expect(document.activeElement).toBe(c);
    expect([c.selectionStart, c.selectionEnd]).toEqual([4, 4]);
  });

  it("with the focused line out of view, or no focus, the first line or box in view keeps its place", () => {
    for (const focus of [true, false]) {
      const p = sheetPage({ sheet: [] });
      const area = p.area();
      const drawn = sizes(area, 60);
      area.getBoundingClientRect = () => rect(100, 300);
      const [a, b, c] = KARI.map((l) => p.lineOf(l.text));
      a.getBoundingClientRect = () => rect(40);
      b.getBoundingClientRect = () => rect(drawn() ? 170 : 110);
      c.getBoundingClientRect = () => rect(drawn() ? 580 : 500);
      area.scrollTop = 400;
      if (focus) c.focus();
      p.rerender([box(0, 10, 3)]);
      expect(area.scrollTop, focus ? "focused line below the view" : "no focus").toBe(460);
      if (focus) expect(document.activeElement).toBe(c);
      cleanup();
    }
    // A box first in view, every line below the view: a second box lands above it and the box keeps its place.
    const p = sheetPage({ sheet: [box(0, 10, 1, { heading: "Top" })] });
    const area = p.area();
    sizes(area, 60);
    area.getBoundingClientRect = () => rect(100, 300);
    const two = () => area.querySelectorAll('[role="note"]').length > 1;
    const top = screen.getByRole("note", { name: "Note from Claude, 10:01" });
    top.getBoundingClientRect = () => rect(two() ? 170 : 110, 56);
    KARI.forEach((l, i) => { p.lineOf(l.text).getBoundingClientRect = () => rect((two() ? 560 : 500) + 40 * i); });
    area.scrollTop = 400;
    p.rerender([box(1, 10, 0, { heading: "Earlier" }), box(0, 10, 1, { heading: "Top" })]);
    expect(p.order().slice(0, 2)).toEqual(["Note from Claude, 10:00", "Note from Claude, 10:01"]);
    expect(area.scrollTop, "a box first in view").toBe(460);
  });

  it("the boxes never reach her notes: what notes.txt would hold is the same with and without them", () => {
    const typed = (sheet: SheetEntry[] | null) => {
      const p = sheetPage({ sheet });
      fireEvent.change(p.lineOf("Price still open"), { target: { value: "Price still open, ask again" } });
      const out = serializeNotes(p.notes());
      cleanup();
      return out;
    };
    const withBoxes = typed([box(0, 10, 6), box(1, null)]);
    expect(withBoxes).toBe(typed(null));
    expect(withBoxes).not.toContain("suppliers");
    expect(withBoxes).not.toContain("Research");
  });

  it("speaks Norwegian: Assistent, Kilder, the note's name and the polite line", () => {
    vi.useFakeTimers();
    const p = sheetPage({ locale: "nb", sheet: [box(0, 10, 3, { name: null })] });
    const note = screen.getByRole("note", { name: "Notat fra Assistent, 10:03" });
    expect(note.querySelector("p")!.textContent).toBe("◆ Assistent · 10:03 · Research: prices for a two-year term");
    expect(note.textContent).toContain("Kilder: the two suppliers' price pages");
    p.rerender([box(0, 10, 3, { name: null }), box(1, 10, 6)]);
    expect(screen.getByRole("note", { name: "Notat fra Claude, 10:06" })).not.toBeNull();
    expect(p.polite()!.textContent).toBe("Nytt notat fra Claude");
    act(() => { vi.advanceTimersByTime(1200); });
    p.rerender([box(0, 10, 3, { name: null }), box(1, 10, 6), box(2, 10, 20), box(3, null, 0, { name: "Codex" })]);
    expect(p.polite()!.textContent).toBe("Nye notater");
    expect(screen.getByRole("note", { name: "Notat fra Codex" })).not.toBeNull();
  });
});
