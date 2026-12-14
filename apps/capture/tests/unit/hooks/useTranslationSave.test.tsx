// @vitest-environment jsdom
// MEE-136 — live translations were screen-only. They now land in
// translated_<lang>.txt beside transcript.txt, which stays strictly as-spoken.
//
// Every test drives the REAL useCaptions through a fake EventStream, so the
// history entries (and therefore the batching, the dedup and the sourceIds
// validation) are genuine rather than hand-built.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
}));
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { useTranslationSave } from "@arvid/core/hooks/useTranslationSave";
import { useTranscriptSave } from "@arvid/core/hooks/useTranscriptSave";
import { useCaptions } from "@arvid/core/hooks/useCaptions";

const wM = vi.mocked(writeTextFile);
beforeEach(() => { wM.mockClear(); });

const started = new Date(2026, 5, 29, 12, 1);
const ROOT = "arvid-capture/events";
const flush = () => new Promise((r) => setTimeout(r, 0));

/** A fake EventStream plus an `emit` that delivers a synthetic caption frame to
 *  whatever useCaptions subscribed. */
function makeStream() {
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
  return { stream, emit };
}

/** Every write, as [path, body] pairs. */
const writes = () =>
  wM.mock.calls.map(([path, body]) => [String(path), String(body)] as const);

describe("appending translation chunks", () => {
  // The translation-side of the MEE-135 batching bug: two frames processed in
  // one SSE flush are batched by React into ONE commit, so a hook keyed on the
  // single `captions.translations[lang]` slot would only ever see the second.
  // `history` is append-only, so nothing can be skipped.
  it("persists BOTH chunks that land in one React commit, in order", async () => {
    const { stream, emit } = makeStream();
    renderHook(() => {
      const captions = useCaptions(stream, true, 0, "evt-1");
      useTranslationSave(captions, "M", started, true, ROOT);
    });

    await act(async () => {
      emit({ type: "translated", lang: "da", text: "første chunk" });
      emit({ type: "translated", lang: "da", text: "andet chunk" });
    });
    await act(async () => { await flush(); });

    const bodies = writes()
      .filter(([p]) => p.endsWith("translated_da.txt"))
      .map(([, b]) => b);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain("første chunk");
    expect(bodies[1]).toContain("andet chunk");
  });

  it("routes each language to its own translated_<lang>.txt", async () => {
    const { stream, emit } = makeStream();
    renderHook(() => {
      const captions = useCaptions(stream, true, 0, "evt-1");
      useTranslationSave(captions, "M", started, true, ROOT);
    });

    await act(async () => {
      emit({ type: "translated", lang: "da", text: "dansk linje" });
      emit({ type: "translated", lang: "en", text: "english line" });
    });
    await act(async () => { await flush(); });

    const da = writes().filter(([p]) => p.endsWith("translated_da.txt"));
    const en = writes().filter(([p]) => p.endsWith("translated_en.txt"));
    expect(da).toHaveLength(1);
    expect(en).toHaveLength(1);
    expect(da[0][1]).toContain("dansk linje");
    expect(en[0][1]).toContain("english line");
    // And nothing leaked the other way.
    expect(da[0][1]).not.toContain("english line");
    expect(en[0][1]).not.toContain("dansk linje");
  });

  // The server's `source_ids` are the STT final ids the chunk covers. They are
  // the only honest way to line a translation back up against transcript.txt —
  // and when the server sends none, the line must NOT claim a pairing.
  it("writes the [src …] marker when source_ids are present, and nothing when they are not", async () => {
    const { stream, emit } = makeStream();
    renderHook(() => {
      const captions = useCaptions(stream, true, 0, "evt-1");
      useTranslationSave(captions, "M", started, true, ROOT);
    });

    // One commit for both, so this test pins the MARKER and nothing else — the
    // exactly-once behaviour has its own test below.
    await act(async () => {
      emit({ type: "translated", lang: "da", text: "med kilder", source_ids: [3, 4] });
      emit({ type: "translated", lang: "da", text: "uden kilder" });
    });
    await act(async () => { await flush(); });

    const bodies = writes()
      .filter(([p]) => p.endsWith("translated_da.txt"))
      .map(([, b]) => b);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatch(/^\[\d{2}:\d{2}:\d{2}\] \[src 3,4\] med kilder\n$/);
    // No invented pairing: a chunk the server did not attribute gets a plain line.
    expect(bodies[1]).toMatch(/^\[\d{2}:\d{2}:\d{2}\] uden kilder\n$/);
    expect(bodies[1]).not.toContain("[src");
  });

  // Guards the synchronous `persistedRef.current.add(entry)` mark. The effect
  // rescans the WHOLE history on every commit; without the mark, commit N
  // re-appends all N-1 earlier chunks. The one-commit test above cannot catch
  // that — its effect runs exactly once.
  it("writes each chunk exactly once — a rescanned entry is not re-appended", async () => {
    const { stream, emit } = makeStream();
    renderHook(() => {
      const captions = useCaptions(stream, true, 0, "evt-1");
      useTranslationSave(captions, "M", started, true, ROOT);
    });

    await act(async () => { emit({ type: "translated", lang: "da", text: "chunk one" }); });
    await act(async () => { await flush(); });
    await act(async () => { emit({ type: "translated", lang: "da", text: "chunk two" }); });
    await act(async () => { await flush(); });

    const bodies = writes().map(([, b]) => b);
    expect(bodies.filter((b) => b.includes("chunk one"))).toHaveLength(1);
    // Asserted too, so the test cannot pass by writing nothing at all.
    expect(bodies.filter((b) => b.includes("chunk two"))).toHaveLength(1);
  });
});

describe("🔴 transcript.txt stays strictly as-spoken", () => {
  // The product rule, pinned end to end: BOTH savers over ONE real useCaptions,
  // whose `history` interleaves source and translation entries in arrival
  // order. Each must take only its own kind. A `continue` dropped from either
  // scan puts translated text into the file that syncs to the bucket and feeds
  // extraction — silently, and indistinguishably from something someone said.
  it("keeps translated text out of transcript.txt and spoken text out of translated_*.txt", async () => {
    const { stream, emit } = makeStream();
    renderHook(() => {
      const captions = useCaptions(stream, true, 0, "evt-1");
      useTranscriptSave(captions, "M", started, true, ROOT);
      useTranslationSave(captions, "M", started, true, ROOT);
    });

    await act(async () => {
      emit({ type: "transcript", text: "spoken words here", isFinal: true, id: 1 });
      emit({ type: "translated", lang: "da", text: "oversatte ord her", source_ids: [1] });
    });
    await act(async () => { await flush(); });

    const transcript = writes().filter(([p]) => p.endsWith("transcript.txt"));
    const translation = writes().filter(([p]) => p.endsWith("translated_da.txt"));
    // Both files were actually written — otherwise the assertions below are vacuous.
    expect(transcript.length).toBeGreaterThan(0);
    expect(translation.length).toBeGreaterThan(0);

    expect(transcript.map(([, b]) => b).join("")).toContain("spoken words here");
    expect(transcript.map(([, b]) => b).join("")).not.toContain("oversatte ord her");
    expect(translation.map(([, b]) => b).join("")).toContain("oversatte ord her");
    expect(translation.map(([, b]) => b).join("")).not.toContain("spoken words here");
  });
});

describe("write-failure trace", () => {
  // Restore via afterEach, NOT a trailing line in a test body: neither vitest
  // config here sets `restoreMocks`, so a failure earlier in a test would skip
  // a trailing restore and leave the rejection poisoning every later test in
  // the file (same trap as useTranscriptSave.test.tsx).
  afterEach(() => { wM.mockResolvedValue(undefined); });

  it("traces once, classification only, and latches across further failures", async () => {
    wM.mockRejectedValue(new Error("EACCES: permission denied, open '/Users/kari/Documents/x'"));
    const onTrace = vi.fn();
    const { stream, emit } = makeStream();
    renderHook(() => {
      const captions = useCaptions(stream, true, 0, "evt-1");
      useTranslationSave(captions, "M", started, true, ROOT, onTrace);
    });

    for (let i = 1; i <= 10; i++) {
      await act(async () => { emit({ type: "translated", lang: "da", text: `chunk ${i}` }); });
      await act(async () => { await flush(); });
    }

    const errors = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0][1]).toEqual({ what: "translation", at: "error", stage: "write" });
    // Classification only — the exception can carry a filesystem path.
    expect(JSON.stringify(errors[0][1])).not.toMatch(/\//);
  });
});
