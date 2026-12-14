// @vitest-environment jsdom
// No dedicated coverage existed for this hook before MEE-124 task 7 — it was
// exercised only implicitly through App.tsx. These tests cover the new
// write-failure trace; see useTranscriptSave.test.tsx for the mocking style.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
}));
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { useSummarySave } from "@arvid/core/hooks/useSummarySave";
import type { Summary } from "@arvid/core/hooks/useCaptions";

const wM = vi.mocked(writeTextFile);
beforeEach(() => wM.mockClear());

const started = new Date(2026, 5, 29, 12, 1);
const flush = () => new Promise((r) => setTimeout(r, 0));
const summary = (lang: string, text: string): Summary => ({ lang, text } as Summary);

it("writes each new language's summary once", async () => {
  renderHook(() =>
    useSummarySave([summary("en", "hello")], "M", started, true, "arvid-capture/events"));
  await flush();
  expect(wM).toHaveBeenCalledTimes(1);
  expect(wM.mock.calls[0][1]).toBe("hello");
});

describe("write-failure trace (MEE-124)", () => {
  it("traces a save error, classification only — no exception text, no path", async () => {
    wM.mockRejectedValueOnce(new Error("EACCES: permission denied, open '/Users/kari/Documents/x'"));
    const onTrace = vi.fn();
    await act(async () => {
      renderHook(() =>
        useSummarySave([summary("en", "hello")], "M", started, true, "arvid-capture/events", onTrace));
      await flush();
    });

    expect(onTrace).toHaveBeenCalledWith(
      "save",
      expect.objectContaining({ what: "summary", at: "error", stage: "write" }),
    );
    // Classification only — the exception can carry a filesystem path.
    const call = onTrace.mock.calls.find((c) => c[0] === "save");
    expect(JSON.stringify(call![1])).not.toMatch(/\//);
  });

  it("does not trace on a successful write (single-shot, no success line)", async () => {
    const onTrace = vi.fn();
    await act(async () => {
      renderHook(() =>
        useSummarySave([summary("en", "hello")], "M", started, true, "arvid-capture/events", onTrace));
      await flush();
    });
    expect(onTrace).not.toHaveBeenCalled();
  });

  // Not a per-item path: writtenRef marks a language BEFORE the write is
  // attempted, regardless of outcome, so a failure is never retried for the
  // same language — each distinct language can trace at most once, bounded
  // by the (small, fixed-at-session-start) set of target languages, not by
  // event volume. This is what makes an explicit latch unnecessary here,
  // unlike the other three hooks in this task.
  it("a failed language is never retried — one attempt total, even across rerenders", async () => {
    wM.mockRejectedValue(new Error("disk full"));
    const onTrace = vi.fn();
    const { rerender } = await act(async () => {
      const r = renderHook(
        ({ s }) => useSummarySave(s, "M", started, true, "arvid-capture/events", onTrace),
        { initialProps: { s: [summary("en", "hello")] } },
      );
      await flush();
      return r;
    });
    await act(async () => {
      rerender({ s: [summary("en", "hello")] });
      await flush();
      rerender({ s: [summary("en", "hello")] });
      await flush();
    });

    expect(wM).toHaveBeenCalledTimes(1);   // one attempt, ever, for "en"
    const errors = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error",
    );
    expect(errors).toHaveLength(1);
    wM.mockResolvedValue(undefined);   // restore default for later tests
  });

  it("distinct languages each get their own error line, bounded by the language count", async () => {
    wM.mockRejectedValue(new Error("disk full"));
    const onTrace = vi.fn();
    await act(async () => {
      renderHook(() =>
        useSummarySave(
          [summary("en", "hello"), summary("no", "hei"), summary("sv", "hej")],
          "M", started, true, "arvid-capture/events", onTrace,
        ));
      await flush();
    });

    const errors = onTrace.mock.calls.filter(
      (c) => c[0] === "save" && (c[1] as { at?: string })?.at === "error",
    );
    expect(errors).toHaveLength(3);
    wM.mockResolvedValue(undefined);   // restore default for later tests
  });
});
