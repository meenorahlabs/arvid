// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
}));
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { useTranscriptSave } from "@arvid/core/hooks/useTranscriptSave";
import { useCaptions } from "@arvid/core/hooks/useCaptions";

const wM = vi.mocked(writeTextFile);
beforeEach(() => { wM.mockClear(); capCache.clear(); });

const started = new Date(2026, 5, 29, 12, 1);
const flush = () => new Promise((r) => setTimeout(r, 0));
// A captions object with one final source line, in `history` — the append-only
// list of committed lines the hook actually reads.
//
// Cached per (text, id), so one line is ONE entry object for the whole test.
// The hook marks persisted lines by entry-object identity, which models how
// useCaptions holds each committed entry in React state: stable across every
// render for the rest of the session. Minting a fresh object per call would not
// model that — some of these tests call cap() inside the render function, and
// the hook's own setSavedPath re-renders after a successful write, so a fresh
// object would read as a second, different line and be appended twice.
const capCache = new Map<string, any>();
const cap = (text: string, id: number) => {
  const key = `${id}::${text}`;
  let c = capCache.get(key);
  if (!c) {
    c = {
      source: { text, isFinal: true, id },
      history: [{ kind: "source", text, ts: 0, id }],
      summaries: {},
    } as any;
    capCache.set(key, c);
  }
  return c;
};

it("writes the header once, at the top, before the first line", async () => {
  const header = "# Meeting: M\n----\n";
  const { rerender } = renderHook(
    ({ c }) => useTranscriptSave(c, "M", started, true, "arvid-capture/events", header),
    { initialProps: { c: cap("hello", 1) } });
  await flush();
  // First write is the header, second is the line.
  expect(wM.mock.calls[0][1]).toBe(header);
  expect(wM.mock.calls[0][2]).toMatchObject({ append: true });
  expect(wM.mock.calls[1][1]).toContain("hello");
  // A later line does NOT re-write the header.
  wM.mockClear();
  rerender({ c: cap("world", 2) });
  await flush();
  expect(wM.mock.calls.every((c) => !String(c[1]).startsWith("# Meeting"))).toBe(true);
});

it("writes no header when none/empty is provided (unchanged behavior)", async () => {
  renderHook(() => useTranscriptSave(cap("hi", 1), "M", started, true, "arvid-capture/events", ""));
  await flush();
  expect(wM).toHaveBeenCalledTimes(1);          // just the line
  expect(wM.mock.calls[0][1]).toContain("hi");
});

describe("write-failure trace (MEE-124)", () => {
  // Restore via afterEach, NOT a last line in a test body: neither vitest
  // config here sets `restoreMocks`, so a failure earlier in a test would
  // skip a trailing restore line and leave the rejection poisoning every
  // later test in the file (MEE-124 review, minor 8). Runs unconditionally
  // after every test in this describe, pass or fail; harmless for tests that
  // never touch the rejection. (onTestFinished was tried first, but in this
  // vmForks-pooled environment it fires late enough that a still-settling
  // rejected write is reported as an unhandled rejection even though it IS
  // caught inside the hook — afterEach does not have that problem.)
  afterEach(() => { wM.mockResolvedValue(undefined); });

  it("traces a save error, classification only — no exception text, no path", async () => {
    wM.mockRejectedValueOnce(new Error("EACCES: permission denied, open '/Users/kari/Documents/x'"));
    const onTrace = vi.fn();
    renderHook(() =>
      useTranscriptSave(cap("hello", 1), "M", started, true, "arvid-capture/events", "", onTrace));
    await flush();

    expect(onTrace).toHaveBeenCalledWith(
      "save",
      expect.objectContaining({ what: "transcript", at: "error", stage: "write" }),
    );
    // Classification only — the exception can carry a filesystem path.
    const call = onTrace.mock.calls.find((c) => c[0] === "save");
    expect(JSON.stringify(call![1])).not.toMatch(/\//);
  });

  it("latches: many failed finals produce exactly one save-error line", async () => {
    wM.mockRejectedValue(new Error("disk full"));
    const onTrace = vi.fn();
    const { rerender } = renderHook(
      ({ c }) =>
        useTranscriptSave(c, "M", started, true, "arvid-capture/events", "", onTrace),
      { initialProps: { c: cap("one", 1) } });
    await act(async () => { await flush(); });
    for (let id = 2; id <= 20; id++) {
      rerender({ c: cap(`line ${id}`, id) });
      await act(async () => { await flush(); });
    }

    const errors = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error",
    );
    expect(errors).toHaveLength(1);
  });

  it("does not trace on a successful write (transcript has no success line)", async () => {
    const onTrace = vi.fn();
    renderHook(() =>
      useTranscriptSave(cap("hello", 1), "M", started, true, "arvid-capture/events", "", onTrace));
    await flush();
    expect(onTrace).not.toHaveBeenCalled();
  });

  // MEE-124 review, finding 3: the `writeErrorsRef.current = 0` reset in the
  // per-session effect (keyed on startedAt) is what re-arms the latch for a
  // new session. Deleting it leaves all other tests green — nothing else
  // exercises a SECOND session's write failure.
  it("resets the latch on a new session (new startedAt), so a second session's write error also traces", async () => {
    wM.mockRejectedValue(new Error("disk full"));
    const onTrace = vi.fn();
    const started2 = new Date(2026, 5, 30, 9, 0);
    const { rerender } = renderHook(
      ({ c, at }) =>
        useTranscriptSave(c, "M", at, true, "arvid-capture/events", "", onTrace),
      { initialProps: { c: cap("one", 1), at: started } });
    await act(async () => { await flush(); });

    const errorsSession1 = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error");
    expect(errorsSession1).toHaveLength(1);

    // A new session: a new startedAt re-runs the per-session reset effect.
    rerender({ c: cap("two", 1), at: started2 });
    await act(async () => { await flush(); });

    const errorsAfterNewSession = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error");
    expect(errorsAfterNewSession).toHaveLength(2);
  });
});

describe("two finals arriving in one React commit", () => {
  // Every other test in this file hands the hook one caption per rerender, so
  // each final gets its own commit and is always observed. Real sessions do not
  // behave that way: the SSE handler can process two frames in a single flush,
  // React batches the setCaptions calls into ONE commit, and this hook WAS keyed
  // on `captions.source` — a single slot that the second frame overwrites.
  //
  // `useCaptions` appends every final to `captions.history` inside the state
  // updater, where nothing can be skipped, which is why the captions panel showed
  // a line that transcript.txt did not have. Observed live on 0.0.46: five
  // finals on screen, four in the file. The hook now scans `history` (MEE-135).
  //
  // Drives the REAL useCaptions so the batching is genuine rather than simulated.
  it("persists both finals, not just the last one to land", async () => {
    let handler: ((e: MessageEvent<string>) => void) | null = null;
    const stream = {
      connected: true,
      subscribe(h: (e: MessageEvent<string>) => void) {
        handler = h;
        return () => { handler = null; };
      },
    } as any;
    const emit = (d: unknown) =>
      handler?.(new MessageEvent("caption", { data: JSON.stringify(d) }));

    renderHook(() => {
      const captions = useCaptions(stream, true, 0, "evt-1");
      return useTranscriptSave(captions, "M", started, true, "arvid-capture/events");
    });

    // Both emits inside ONE act(): the same flush, therefore one commit.
    await act(async () => {
      emit({ type: "transcript", text: "first line", isFinal: true, id: 1 });
      emit({ type: "transcript", text: "second line", isFinal: true, id: 2 });
    });
    await act(async () => { await flush(); });

    const written = wM.mock.calls.map(([, body]) => String(body)).join("");
    expect(written).toContain("second line");
    // The one that gets dropped: overwritten in `captions.source` before the
    // effect ever saw it. It is in the panel and nowhere on disk — silent, and
    // transcript.txt is what syncs to the bucket and feeds extraction.
    expect(written).toContain("first line");
  });
});

describe("two finals arriving in SEPARATE React commits", () => {
  // Guards the synchronous identity mark (`persistedRef.current.add(entry)`)
  // that runs before each write is enqueued.
  //
  // The hook scans the whole of `captions.history` on every run, and the effect
  // re-runs each time a new final lands (a new history array identity). The mark
  // is the ONLY thing that stops already-written entries being enqueued again:
  // without it, run N re-appends all N-1 earlier lines, so transcript.txt grows
  // quadratically in duplicates — the very file that syncs to the bucket and
  // feeds extraction.
  //
  // The batching test above cannot catch that: both its finals land in ONE
  // commit, so the effect runs exactly once and no entry is ever rescanned. This
  // one grows the history across TWO commits, which is what rescans it.
  it("writes each line exactly once — a rescanned entry is not re-appended", async () => {
    let handler: ((e: MessageEvent<string>) => void) | null = null;
    const stream = {
      connected: true,
      subscribe(h: (e: MessageEvent<string>) => void) {
        handler = h;
        return () => { handler = null; };
      },
    } as any;
    const emit = (d: unknown) =>
      handler?.(new MessageEvent("caption", { data: JSON.stringify(d) }));

    renderHook(() => {
      const captions = useCaptions(stream, true, 0, "evt-1");
      return useTranscriptSave(captions, "M", started, true, "arvid-capture/events");
    });

    // Separate act()s: two commits, so the effect runs twice and the second run
    // rescans the first entry alongside the new one.
    await act(async () => {
      emit({ type: "transcript", text: "first line", isFinal: true, id: 1 });
    });
    await act(async () => { await flush(); });
    await act(async () => {
      emit({ type: "transcript", text: "second line", isFinal: true, id: 2 });
    });
    await act(async () => { await flush(); });

    const bodies = wM.mock.calls.map(([, body]) => String(body));
    expect(bodies.filter((b) => b.includes("first line"))).toHaveLength(1);
    // Asserted too, so the test cannot pass by writing nothing at all.
    expect(bodies.filter((b) => b.includes("second line"))).toHaveLength(1);
  });
});
