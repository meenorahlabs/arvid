// @vitest-environment jsdom
// The notes page is props-driven and holds no data of its own, so it is testable
// standalone. These tests pin the two things the design turns on: the metadata
// fields are reachable BY ACCESSIBLE NAME (they have no visible labels, so an
// aria-label is the only thing making them usable), and blocks are editable
// after they are written — the behaviour the old chat-box input could not offer.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { NotesSection, type MeetingDetailsValue } from "@/modules/capture/views/notes";
import type { NoteEntry } from "@arvid/core/hooks/useNotesSave";

const DETAILS: MeetingDetailsValue =
  { name: "", participants: "", topic: "", references: "" };

const entry = (id: string, h: number, m: number, text: string): NoteEntry =>
  ({ id, at: new Date(2026, 7, 6, h, m, 0), text });

function setup(over: Partial<Parameters<typeof NotesSection>[0]> = {}) {
  const onDetails = vi.fn();
  const onNotes = vi.fn();
  const onFlush = vi.fn();
  renderInShell(
    <NotesSection
      details={DETAILS}
      onDetails={onDetails}
      titleLocked={false}
      notes={[]}
      onNotes={onNotes}
      onFlush={onFlush}
      statusLine="The notes are saved once the meeting starts."
      {...over}
    />,
  );
  return { onDetails, onNotes, onFlush };
}

beforeEach(() => { vi.clearAllMocks(); });

describe("NotesSection — the page", () => {
  it("1. the title is reachable by accessible name and read-only once locked", () => {
    setup();
    const title = screen.getByRole("textbox", { name: /meeting title/i });
    expect((title as HTMLInputElement).readOnly).toBe(false);
    expect(title.getAttribute("placeholder")).toBe("Untitled meeting");

    // locked during a live meeting — it seeds the event folder
    setup({ titleLocked: true });
    const locked = screen.getAllByRole("textbox", { name: /meeting title/i }).at(-1)!;
    expect((locked as HTMLInputElement).readOnly).toBe(true);
  });

  it("2. byline prompts are real focusable fields, named, and patch the right key", () => {
    const { onDetails } = setup();

    const participants = screen.getByRole("textbox", { name: /participants/i });
    const topic = screen.getByRole("textbox", { name: /^topic$/i });
    const references = screen.getByRole("textbox", { name: /references/i });

    // the prompt IS the placeholder — no separate label, no box
    expect(participants.getAttribute("placeholder")).toBe("+ who's here?");
    expect(topic.getAttribute("placeholder")).toBe("+ what's it about?");
    expect(references.getAttribute("placeholder")).toBe("+ links or context?");

    fireEvent.change(participants, { target: { value: "Ann, Ola" } });
    expect(onDetails).toHaveBeenCalledWith({ participants: "Ann, Ola" });

    fireEvent.change(topic, { target: { value: "filter thickness" } });
    expect(onDetails).toHaveBeenCalledWith({ topic: "filter thickness" });
  });

  it("3. typing on the empty page creates block one; Enter starts another", () => {
    const { onNotes } = setup();
    fireEvent.change(screen.getByRole("textbox", { name: /^notes$/i }),
      { target: { value: "first" } });

    expect(onNotes).toHaveBeenCalledTimes(1);
    const created = onNotes.mock.calls[0][0]([]) as NoteEntry[];
    expect(created).toHaveLength(1);
    expect(created[0].text).toBe("first");
    expect(created[0].at).toBeInstanceOf(Date);

    // with a block present, Enter splits after it
    const a = entry("a", 9, 14, "first");
    const { onNotes: onNotes2 } = setup({ notes: [a] });
    fireEvent.keyDown(screen.getAllByRole("textbox", { name: /note at 09:14/i }).at(-1)!,
      { key: "Enter" });
    const after = onNotes2.mock.calls[0][0]([a]) as NoteEntry[];
    expect(after).toHaveLength(2);
    expect(after[0].text).toBe("first");
    expect(after[1].text).toBe("");
  });

  it("4. editing an existing block updates that entry, preserving id and stamp", () => {
    const a = entry("a", 9, 14, "Erik wants 3mm");
    const b = entry("b", 9, 21, "decide by Friday");
    const { onNotes } = setup({ notes: [a, b] });

    fireEvent.change(screen.getByRole("textbox", { name: /note at 09:14/i }),
      { target: { value: "Erik wants 3 mm filter" } });

    const next = onNotes.mock.calls[0][0]([a, b]) as NoteEntry[];
    expect(next[0]).toMatchObject({ id: "a", text: "Erik wants 3 mm filter", at: a.at });
    expect(next[1]).toEqual(b);   // untouched
  });

  it("5. Backspace in an empty block removes it", () => {
    const a = entry("a", 9, 14, "kept");
    const b = entry("b", 9, 21, "");
    const { onNotes } = setup({ notes: [a, b] });

    fireEvent.keyDown(screen.getByRole("textbox", { name: /note at 09:21/i }),
      { key: "Backspace" });

    const next = onNotes.mock.calls[0][0]([a, b]) as NoteEntry[];
    expect(next).toEqual([a]);
  });

  it("6. blur anywhere on the page flushes the pending write", () => {
    const { onFlush } = setup({ notes: [entry("a", 9, 14, "x")] });
    fireEvent.blur(screen.getByRole("textbox", { name: /note at 09:14/i }));
    expect(onFlush).toHaveBeenCalled();

    fireEvent.blur(screen.getByRole("textbox", { name: /participants/i }));
    expect(onFlush).toHaveBeenCalledTimes(2);
  });

  it("7. renders the margin stamp and the status line", () => {
    setup({ notes: [entry("a", 9, 14, "x")], statusLine: "Notes saved" });
    expect(screen.getByText("09:14")).toBeTruthy();
    expect(screen.getByText("Notes saved")).toBeTruthy();
  });
});
