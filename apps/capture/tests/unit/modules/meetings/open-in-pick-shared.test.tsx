// @vitest-environment jsdom
// One remembered pick for the two places that offer "Open in…": the notes bar's hook (Capture's useOpenInLinks) and a
// finished meeting's page (Meetings' useOpenInPage) read and write the one store over the window's storage
// (lib/openInPick.ts), so a pick on a meeting's page is the notes bar's choice at once, in the same render tree and
// without a remount, and the other way round; the panel learns it from main's snapshot as before. A test may import
// both modules; the modules never import each other. The page's hook also keeps an answer only for the meeting it was
// asked for: the Meetings screen draws a fresh page for each meeting, so only the hook itself, given another id, shows
// a late answer for the meeting asked before being dropped.
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useOpenInLinks } from "@/modules/capture/hooks/useOpenInLinks";
import { useOpenInPage } from "@/modules/meetings/hooks/useOpenInPage";
import { makeT } from "@/shell/services";

const START = new Date(2026, 11, 18, 10, 30);
const TEXT = 'About my meeting "Weekly planning" (Thursday 17 December, 10:05).';

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

function both() {
  const invoke = vi.fn(async (cmd: string, _args?: Record<string, unknown>): Promise<unknown> => (cmd === "assistant_links_get" ? ["claude", "cowork", "codex"] : null));
  const commands = { links: vi.fn(async (): Promise<unknown> => ["claude", "cowork", "codex"]), open: vi.fn(async (): Promise<unknown> => null) };
  let mounts = 0;
  const h = renderHook(() => {
    useState(() => { mounts += 1; return mounts; });
    return {
      bar: useOpenInLinks({ phase: "live", startedAt: START, title: "Weekly planning", t: makeT("en"), locale: "en", deps: { invoke, openUrl: vi.fn(async () => {}) } }),
      page: useOpenInPage({ id: "weekly-planning_2026-12-17_100500", commands, message: () => TEXT }),
    };
  });
  return { h, invoke, commands, mounts: () => mounts };
}
const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const chosen = (h: ReturnType<typeof both>["h"]) => [h.result.current.bar.chosen, h.result.current.page.chosen];

describe("one remembered pick for the notes bar and a meeting's page", () => {
  it("a pick on the page is the notes bar's choice at once, without a remount, and the other way round", async () => {
    const { h, invoke, commands, mounts } = both();
    await settle();
    expect(chosen(h)).toEqual([null, null]);
    await act(async () => { h.result.current.page.open("cowork"); });
    expect(chosen(h)).toEqual(["cowork", "cowork"]);
    expect(commands.open.mock.calls).toEqual([["cowork", TEXT]]);
    await act(async () => { h.result.current.bar.open("claude"); });
    expect(chosen(h)).toEqual(["claude", "claude"]);
    expect(localStorage.getItem("arvid-capture.openIn")).toBe("claude");
    expect(invoke.mock.calls.filter((c) => c[0] === "assistant_open")).toHaveLength(1);
    expect(mounts()).toBe(1);
  });

  it("a pick stored before both mount is the choice of both; a storage that refuses the write still gives both the new pick while they are mounted", async () => {
    localStorage.setItem("arvid-capture.openIn", "codex");
    const { h } = both();
    await settle();
    expect(chosen(h)).toEqual(["codex", "codex"]);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    await act(async () => { h.result.current.page.open("claude"); });
    expect(chosen(h)).toEqual(["claude", "claude"]);
    expect(localStorage.getItem("arvid-capture.openIn")).toBe("codex");
  });
});

describe("the page's hook keeps an answer only for the meeting it was asked for", () => {
  it("a late answer for the meeting asked before is dropped; the answer for the meeting shown now is kept", async () => {
    let first!: (v: unknown) => void;
    let second!: (v: unknown) => void;
    const links = vi.fn((): Promise<unknown> => new Promise(() => {}))
      .mockImplementationOnce(() => new Promise((r) => { first = r; }))
      .mockImplementationOnce(() => new Promise((r) => { second = r; }));
    const commands = { links, open: vi.fn(async (): Promise<unknown> => null) };
    const h = renderHook(({ id }: { id: string }) => useOpenInPage({ id, commands, message: () => TEXT }), {
      initialProps: { id: "weekly-planning_2026-12-17_100500" },
    });
    h.rerender({ id: "budsjett_2026-12-16_090000" });
    expect(links).toHaveBeenCalledTimes(2);
    await act(async () => { first(["claude"]); });
    expect(h.result.current.assistants).toEqual([]);
    await act(async () => { second(["cowork"]); });
    expect(h.result.current.assistants).toEqual(["cowork"]);
  });
});
