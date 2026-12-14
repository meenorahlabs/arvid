// @vitest-environment jsdom
// useNotesSave is a WHOLE-FILE writer: the notes body is serialized from the
// block array and written in full on a debounce, so an edit to an existing
// block rewrites the file rather than appending. Writes go to `<target>.tmp`
// and are then renamed onto the target, because writeTextFile truncates before
// writing and a crash mid-write would otherwise destroy notes already on disk.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));
import { mkdir, writeTextFile, rename } from "@tauri-apps/plugin-fs";
import { useNotesSave, type NoteEntry } from "@arvid/core/hooks/useNotesSave";

const mkdirM = vi.mocked(mkdir);
const writeM = vi.mocked(writeTextFile);
const renameM = vi.mocked(rename);

const ROOT = "arvid-capture/events";
const HOLDING = "arvid-capture/notes-draft.txt";
const started = new Date(2026, 5, 24, 16, 14);
const FOLDER = `${ROOT}/capture_2026-06-24_161400`;
const TARGET = `${FOLDER}/notes.txt`;

const note = (id: string, h: number, m: number, s: number, text: string): NoteEntry =>
  ({ id, at: new Date(2026, 5, 24, h, m, s), text });

/** Let the debounce fire and the awaited write chain settle. */
async function settle(ms = 600) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await vi.runAllTicks?.();
  });
  // Two macrotask hops: mkdir -> writeTextFile -> rename are separate awaits.
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
}

beforeEach(() => {
  vi.useFakeTimers();
  mkdirM.mockClear(); writeM.mockClear(); renameM.mockClear();
  mkdirM.mockImplementation(async () => {});
  writeM.mockImplementation(async () => {});
  renameM.mockImplementation(async () => {});
});
afterEach(() => { vi.useRealTimers(); });

describe("useNotesSave — whole-file writer", () => {
  it("1. debounces, writes the full body to <target>.tmp, then renames onto notes.txt", async () => {
    const notes = [note("a", 16, 15, 0, "one"), note("b", 16, 16, 0, "two")];
    renderHook(() => useNotesSave(notes, "capture", started, true, ROOT));
    await settle();

    expect(mkdirM).toHaveBeenCalledTimes(1);
    expect(writeM).toHaveBeenCalledTimes(1);
    expect(writeM.mock.calls[0][0]).toBe(`${TARGET}.tmp`);
    expect(writeM.mock.calls[0][1]).toBe("[16:15:00] one\n[16:16:00] two\n");
    // never append, and never write straight onto the target
    expect(writeM.mock.calls[0][2]).not.toMatchObject({ append: true });
    expect(writeM.mock.calls.some(([p]) => p === TARGET)).toBe(false);
    expect(renameM).toHaveBeenCalledTimes(1);
    expect(renameM.mock.calls[0][0]).toBe(`${TARGET}.tmp`);
    expect(renameM.mock.calls[0][1]).toBe(TARGET);
  });

  it("2. editing an existing block rewrites the whole file rather than appending", async () => {
    const a = note("a", 16, 15, 0, "one");
    const { rerender } = renderHook(
      ({ notes }) => useNotesSave(notes, "capture", started, true, ROOT),
      { initialProps: { notes: [a] as NoteEntry[] } },
    );
    await settle();
    expect(writeM).toHaveBeenCalledTimes(1);

    // same id and timestamp, corrected text
    rerender({ notes: [{ ...a, text: "one corrected" }] });
    await settle();

    expect(writeM).toHaveBeenCalledTimes(2);
    expect(writeM.mock.calls[1][1]).toBe("[16:15:00] one corrected\n");
  });

  it("3. rapid edits collapse to one write; identical-content rerenders don't reset the timer", async () => {
    const a = note("a", 16, 15, 0, "o");
    const { rerender } = renderHook(
      ({ notes }) => useNotesSave(notes, "capture", started, true, ROOT),
      { initialProps: { notes: [a] as NoteEntry[] } },
    );
    // three edits well inside the debounce window
    await act(async () => { vi.advanceTimersByTime(100); });
    rerender({ notes: [{ ...a, text: "on" }] });
    await act(async () => { vi.advanceTimersByTime(100); });
    rerender({ notes: [{ ...a, text: "one" }] });
    await settle();
    expect(writeM).toHaveBeenCalledTimes(1);
    expect(writeM.mock.calls[0][1]).toBe("[16:15:00] one\n");

    // render churn with IDENTICAL content (the SSE-frame case): new array
    // identity, same serialized body -> no further write.
    writeM.mockClear();
    rerender({ notes: [{ ...a, text: "one" }] });
    await settle();
    expect(writeM).not.toHaveBeenCalled();
  });

  it("4. never-empty guard: clearing the notes does not truncate a file with content", async () => {
    const a = note("a", 16, 15, 0, "one");
    const { rerender } = renderHook(
      ({ notes }) => useNotesSave(notes, "capture", started, true, ROOT),
      { initialProps: { notes: [a] as NoteEntry[] } },
    );
    await settle();
    expect(writeM).toHaveBeenCalledTimes(1);

    writeM.mockClear(); renameM.mockClear();
    rerender({ notes: [] });          // Clear
    await settle();
    expect(writeM).not.toHaveBeenCalled();
    expect(renameM).not.toHaveBeenCalled();
  });

  it("5. flush() cancels the debounce, writes immediately, and resolves after the write settles", async () => {
    const notes = [note("a", 16, 15, 0, "one")];
    const { result } = renderHook(() => useNotesSave(notes, "capture", started, true, ROOT));

    let resolved = false;
    await act(async () => {
      const p = result.current.flush().then(() => { resolved = true; });
      await p;
    });
    expect(resolved).toBe(true);
    expect(writeM).toHaveBeenCalledTimes(1);
    expect(renameM).toHaveBeenCalledTimes(1);

    // the cancelled debounce must not fire a second write
    await settle();
    expect(writeM).toHaveBeenCalledTimes(1);
  });

  it("6. flushes on the enabled true->false edge (Stop AND auto-end)", async () => {
    const notes = [note("a", 16, 15, 0, "one")];
    const { rerender } = renderHook(
      ({ live }) => useNotesSave(notes, "capture", started, live, ROOT),
      { initialProps: { live: true } },
    );
    // edge fires before the debounce would have
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(writeM).not.toHaveBeenCalled();

    rerender({ live: false });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

    expect(writeM).toHaveBeenCalledTimes(1);
    expect(writeM.mock.calls[0][1]).toBe("[16:15:00] one\n");
  });

  it("7. startedAt -> null discards a pending debounce; nothing is written", async () => {
    const notes = [note("a", 16, 15, 0, "one")];
    const { rerender } = renderHook(
      ({ at }) => useNotesSave(notes, "capture", at, true, ROOT),
      { initialProps: { at: started as Date | null } },
    );
    await act(async () => { vi.advanceTimersByTime(100); });   // timer pending
    rerender({ at: null });
    await settle();
    expect(writeM).not.toHaveBeenCalled();
    expect(renameM).not.toHaveBeenCalled();
  });

  it("8. a failed write never throws into React and a later edit still writes", async () => {
    const a = note("a", 16, 15, 0, "one");
    // Fail every write until the rerender, so the content-keyed skip can never
    // mask the retry: lastWrittenRef only advances on SUCCESS, which is what
    // makes a transient disk error retryable rather than permanently swallowed.
    writeM.mockImplementation(async () => { throw new Error("disk full"); });
    const { rerender } = renderHook(
      ({ notes }) => useNotesSave(notes, "capture", started, true, ROOT),
      { initialProps: { notes: [a] as NoteEntry[] } },
    );
    await settle();
    expect(renameM).not.toHaveBeenCalled();   // every attempt died before the rename

    writeM.mockImplementation(async () => {});
    rerender({ notes: [a, note("b", 16, 16, 0, "two")] });
    await settle();

    const last = writeM.mock.calls.at(-1)!;
    expect(last[0]).toBe(`${TARGET}.tmp`);
    expect(last[1]).toBe("[16:15:00] one\n[16:16:00] two\n");
    expect(renameM.mock.calls.at(-1)![1]).toBe(TARGET);
  });

  // The regression this whole task turns on. Content-keyed dedupe means the
  // body written to the HOLDING file is byte-identical to the body that must
  // land in the event folder at Start — so without an adoption write triggered
  // by the folder pin, the event-folder notes.txt is never created at all and
  // the meeting-over sync uploads nothing. Cases 1-8 all stay green while this
  // is broken, because they each add or change a block after Start.
  it("9. adopts the pre-Start body into the event folder on pin, with NO further edit", async () => {
    const notes = [note("a", 16, 10, 0, "agenda written yesterday")];
    const { rerender } = renderHook(
      ({ at }) => useNotesSave(notes, "capture", at, true, ROOT, HOLDING),
      { initialProps: { at: null as Date | null } },
    );
    await settle();

    // pre-Start: the body lands in the holding file
    expect(writeM).toHaveBeenCalledTimes(1);
    expect(writeM.mock.calls[0][0]).toBe(`${HOLDING}.tmp`);
    expect(renameM.mock.calls[0][1]).toBe(HOLDING);

    writeM.mockClear(); renameM.mockClear();

    // Start pins the folder. The user types NOTHING more.
    rerender({ at: started });
    await settle();

    expect(renameM.mock.calls.some(([, to]) => to === TARGET)).toBe(true);
    const adoption = writeM.mock.calls.find(([p]) => p === `${TARGET}.tmp`);
    expect(adoption?.[1]).toBe("[16:10:00] agenda written yesterday\n");

    // and the end-of-meeting flush must not duplicate it
    const writesAfterPin = writeM.mock.calls.filter(([p]) => p === `${TARGET}.tmp`).length;
    rerender({ at: started });
    await settle();
    expect(writeM.mock.calls.filter(([p]) => p === `${TARGET}.tmp`).length).toBe(writesAfterPin);
  });

  // Task 3 — the holding file is write-only from the writer's point of view
  // until adoption succeeds, at which point it becomes a stale duplicate that
  // must be cleared. The clear is a deliberate truncation (writeTextFile(path,
  // "")), NOT routed through enqueueWrite — the never-empty guard exists
  // specifically to protect notes.txt from this exact kind of write, and the
  // holding file has no such protection.
  describe("Task 3 — holding-file clear at adoption", () => {
    it("10. (a) pre-Start with a holding path: write goes to <holding>.tmp, then renames onto the holding path", async () => {
      const notes = [note("a", 9, 0, 0, "morning note")];
      renderHook(() => useNotesSave(notes, "capture", null, true, ROOT, HOLDING));
      await settle();

      expect(writeM).toHaveBeenCalledTimes(1);
      expect(writeM.mock.calls[0][0]).toBe(`${HOLDING}.tmp`);
      expect(writeM.mock.calls[0][1]).toBe("[09:00:00] morning note\n");
      expect(renameM).toHaveBeenCalledTimes(1);
      expect(renameM.mock.calls[0][0]).toBe(`${HOLDING}.tmp`);
      expect(renameM.mock.calls[0][1]).toBe(HOLDING);
    });

    it("11. (b) the full body lands in the event folder, and THEN the holding file is cleared with \"\"", async () => {
      const notes = [note("a", 16, 10, 0, "agenda written yesterday")];
      const { rerender } = renderHook(
        ({ at, live }) => useNotesSave(notes, "capture", at, true, ROOT, HOLDING, live),
        { initialProps: { at: null as Date | null, live: false } },
      );
      await settle();
      writeM.mockClear(); renameM.mockClear();

      rerender({ at: started, live: false });   // Start: adoption, but not live yet
      await settle();
      rerender({ at: started, live: true });    // …the relay handshake completes
      await settle();
      await settle(); // one more microtask round for the clear, which chains after the rename

      const eventRenameIdx = renameM.mock.calls.findIndex(([, to]) => to === TARGET);
      const clearIdx = writeM.mock.calls.findIndex(([p, body]) => p === HOLDING && body === "");
      expect(eventRenameIdx).toBeGreaterThanOrEqual(0);
      expect(clearIdx).toBeGreaterThanOrEqual(0);
      // ordering: the event-folder rename happened before the holding clear.
      expect(renameM.mock.invocationCallOrder[eventRenameIdx])
        .toBeLessThan(writeM.mock.invocationCallOrder[clearIdx]);
      // and never straight onto the holding file's .tmp — the clear is a
      // direct write, not routed through the temp+rename writer.
      expect(renameM.mock.calls.some(([, to]) => to === HOLDING)).toBe(false);
    });

    it("11b. if the event-folder write REJECTS, the holding file is NOT cleared", async () => {
      const notes = [note("a", 16, 10, 0, "agenda written yesterday")];
      const { rerender } = renderHook(
        ({ at }) => useNotesSave(notes, "capture", at, true, ROOT, HOLDING),
        { initialProps: { at: null as Date | null } },
      );
      await settle();
      writeM.mockClear(); renameM.mockClear();

      writeM.mockImplementation(async (path: string) => {
        if (path === `${TARGET}.tmp`) throw new Error("disk full");
      });

      rerender({ at: started });
      await settle();
      await settle();

      expect(renameM.mock.calls.some(([, to]) => to === TARGET)).toBe(false);
      expect(writeM.mock.calls.some(([p, body]) => p === HOLDING && body === "")).toBe(false);
    });

    it("12. (c) the clear happens at most once per session", async () => {
      const a = note("a", 16, 10, 0, "agenda");
      const { rerender } = renderHook(
        ({ at, notes, live }) => useNotesSave(notes, "capture", at, true, ROOT, HOLDING, live),
        { initialProps: { at: null as Date | null, notes: [a] as NoteEntry[], live: false } },
      );
      await settle();
      writeM.mockClear(); renameM.mockClear();

      rerender({ at: started, notes: [a], live: true });
      await settle();
      await settle();
      const clearsAfterAdoption =
        writeM.mock.calls.filter(([p, body]) => p === HOLDING && body === "").length;
      expect(clearsAfterAdoption).toBe(1);

      writeM.mockClear();
      // A later edit produces another successful event-folder write; the
      // holding file must not be cleared a second time.
      rerender({ at: started, notes: [a, note("b", 16, 20, 0, "more")], live: true });
      await settle();
      await settle();
      const clearsAfterEdit =
        writeM.mock.calls.filter(([p, body]) => p === HOLDING && body === "").length;
      expect(clearsAfterEdit).toBe(0);
    });
  });

  // The 2026-08-06 regression, reproduced. A 401 killed a meeting one second
  // after Start; the agenda had already been adopted into the dead event folder
  // and the draft wiped, so relaunching restored nothing. The clear is now gated
  // on the meeting having genuinely gone LIVE, not on Start.
  describe("a Start that never goes live must not consume the draft", () => {
    it("13. adopts into the event folder but LEAVES the holding file intact", async () => {
      const notes = [note("a", 16, 10, 0, "an hour of prep")];
      const { rerender } = renderHook(
        ({ at, live }) => useNotesSave(notes, "capture", at, true, ROOT, HOLDING, live),
        { initialProps: { at: null as Date | null, live: false } },
      );
      await settle();
      writeM.mockClear(); renameM.mockClear();

      // Start pressed — adoption fires — but the relay 401s and never goes live.
      rerender({ at: started, live: false });
      await settle();
      await settle();

      // the agenda IS safely in the event folder…
      expect(renameM.mock.calls.some(([, to]) => to === TARGET)).toBe(true);
      // …and CRUCIALLY the draft still exists, so a relaunch restores it.
      expect(writeM.mock.calls.some(([p, body]) => p === HOLDING && body === "")).toBe(false);
    });

    it("14. clears once the relay does go live, even though adoption already landed", async () => {
      const notes = [note("a", 16, 10, 0, "an hour of prep")];
      const { rerender } = renderHook(
        ({ at, live }) => useNotesSave(notes, "capture", at, true, ROOT, HOLDING, live),
        { initialProps: { at: null as Date | null, live: false } },
      );
      await settle();
      writeM.mockClear();

      rerender({ at: started, live: false });   // adoption lands first…
      await settle();
      expect(writeM.mock.calls.some(([p, body]) => p === HOLDING && body === "")).toBe(false);

      rerender({ at: started, live: true });    // …live arrives after
      await settle();
      await settle();
      expect(writeM.mock.calls.filter(([p, body]) => p === HOLDING && body === "")).toHaveLength(1);
    });
  });
});

describe("write-failure trace (MEE-124)", () => {
  // Restore via afterEach, NOT a last line in a test body: neither vitest
  // config here sets `restoreMocks`, so a failure earlier in a test would
  // skip a trailing restore line and leave the rejection poisoning every
  // later test in the file (MEE-124 review, minor 8). (This file's top-level
  // beforeEach already resets writeM before every test, so this is a second,
  // belt-and-braces layer — kept for consistency with the other three hooks'
  // test files, which do not have that global reset.)
  afterEach(() => { writeM.mockImplementation(async () => {}); });

  it("traces a save error, classification only — no exception text, no path", async () => {
    writeM.mockRejectedValueOnce(new Error("EACCES: permission denied, open '/Users/kari/Documents/x'"));
    const onTrace = vi.fn();
    const notes = [note("a", 16, 15, 0, "one")];
    renderHook(() => useNotesSave(notes, "capture", started, true, ROOT, null, false, onTrace));
    await settle();

    expect(onTrace).toHaveBeenCalledWith(
      "save",
      expect.objectContaining({ what: "notes", at: "error", stage: "write" }),
    );
    const call = onTrace.mock.calls.find((c) => c[0] === "save");
    expect(JSON.stringify(call![1])).not.toMatch(/\//);
  });

  it("latches: many failed edits produce exactly one save-error line", async () => {
    writeM.mockRejectedValue(new Error("disk full"));
    const onTrace = vi.fn();
    const a = note("a", 16, 15, 0, "one");
    const { rerender } = renderHook(
      ({ notes }) => useNotesSave(notes, "capture", started, true, ROOT, null, false, onTrace),
      { initialProps: { notes: [a] as NoteEntry[] } },
    );
    await settle();
    for (let i = 0; i < 10; i++) {
      rerender({ notes: [{ ...a, text: `edit ${i}` }] });
      await settle();
    }

    const errors = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error",
    );
    expect(errors).toHaveLength(1);
  });

  it("does not trace on a successful write", async () => {
    const onTrace = vi.fn();
    const notes = [note("a", 16, 15, 0, "one")];
    renderHook(() => useNotesSave(notes, "capture", started, true, ROOT, null, false, onTrace));
    await settle();
    expect(onTrace).not.toHaveBeenCalled();
  });

  // MEE-124 review, finding 3: the `writeErrorsRef.current = 0` reset in the
  // folder-pin effect (keyed on startedAt) is what re-arms the latch for a
  // new session. Deleting it leaves all other tests green — nothing else
  // exercises a SECOND session's write failure.
  it("resets the latch on a new session (new startedAt), so a second session's write error also traces", async () => {
    writeM.mockRejectedValue(new Error("disk full"));
    const onTrace = vi.fn();
    const started2 = new Date(2026, 5, 30, 9, 0, 0);
    const a = note("a", 16, 15, 0, "one");
    const { rerender } = renderHook(
      ({ notes, at }) => useNotesSave(notes, "capture", at, true, ROOT, null, false, onTrace),
      { initialProps: { notes: [a] as NoteEntry[], at: started as Date | null } });
    await settle();

    const errorsSession1 = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error");
    expect(errorsSession1).toHaveLength(1);

    // A new session: a new startedAt re-pins the folder and re-runs the reset.
    rerender({ notes: [note("b", 9, 0, 0, "two")], at: started2 });
    await settle();

    const errorsAfterNewSession = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error");
    expect(errorsAfterNewSession).toHaveLength(2);
  });
});
