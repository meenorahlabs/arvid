// @vitest-environment jsdom
// Main's side of "Open in…" (hooks/useOpenInLinks.ts). Main asks Rust which assistants are installed
// (`assistant_links_get`) once each time a meeting goes live, after it is live and never on the start path, and not
// again until the next meeting; a failing, odd or late answer is no list. The list is offered only while the meeting
// records (live, reconnecting, interrupted). A click asks Rust to open one key (`assistant_open`) exactly once, with
// the first message main builds from its own meeting: the typed title and the start, never the folder seed. A key
// not offered is dropped; a refused open shows nothing and logs nothing. "How to add it" opens the build's plugin page.
// Main remembers the last pick on this computer (`arvid-capture.openIn` in the window's storage), stored before the
// open; it is the chosen one only while this meeting offers it, and the store is never cleared. A store that throws
// is no choice, and a pick still holds for the run.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useOpenInLinks, type UseOpenInLinksOptions } from "@/modules/capture/hooks/useOpenInLinks";
import { firstMessage } from "@/lib/assistantLink";
import { openInPickFor } from "@/lib/openInPick";
import type { PanelPhase } from "@/modules/capture/lib/panelBridge";
import { PLUGIN } from "@/components/blocks/plugin-page";
import { makeT } from "@/shell/services";

const EN = makeT("en");
const START = new Date(2026, 11, 17, 10, 5);
const NEXT = new Date(2026, 11, 17, 13, 30);
const PHASES: PanelPhase[] = ["idle", "starting", "live", "reconnecting", "interrupted", "finalizing", "ended"];
const RECORDING = new Set<PanelPhase>(["live", "reconnecting", "interrupted"]);

type Answer = unknown | Promise<unknown>;
function fakes(answer: () => Answer = () => ["claude", "cowork"]) {
  const calls: Array<[string, unknown]> = [];
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === "assistant_links_get") return answer();
    return null;
  });
  const openUrl = vi.fn(async () => {});
  return { invoke, openUrl, calls, asks: () => calls.filter((c) => c[0] === "assistant_links_get").length,
    opens: () => calls.filter((c) => c[0] === "assistant_open") };
}
type F = ReturnType<typeof fakes>;

/** A store like the window's, holding `initial` under the key, that can throw on a read or a write. */
function store(initial: string | null = null, throws: { read?: boolean; write?: boolean } = {}) {
  const held = new Map<string, string>(initial === null ? [] : [["arvid-capture.openIn", initial]]);
  return {
    held,
    getItem: vi.fn((key: string) => { if (throws.read) throw new Error("denied"); return held.get(key) ?? null; }),
    setItem: vi.fn((key: string, value: string) => { if (throws.write) throw new Error("full"); held.set(key, value); }),
  };
}

function mount(f: F, start: Partial<UseOpenInLinksOptions> = {}, s = store()) {
  const base: UseOpenInLinksOptions = { phase: "idle", startedAt: null, title: "", t: EN, locale: "en", deps: { invoke: f.invoke, openUrl: f.openUrl, store: s }, ...start };
  const h = renderHook((p: UseOpenInLinksOptions) => useOpenInLinks(p), { initialProps: base });
  const to = async (over: Partial<UseOpenInLinksOptions>) => {
    Object.assign(base, over);
    await act(async () => { h.rerender({ ...base }); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  };
  return { ...h, to };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("which assistants main offers", () => {
  it("asks once when the meeting goes live, never while it starts, and not again while it records", async () => {
    const f = fakes();
    const h = mount(f);
    await h.to({ phase: "starting", startedAt: START });
    expect(f.asks()).toBe(0);
    expect(h.result.current.assistants).toEqual([]);
    await h.to({ phase: "live" });
    expect(f.asks()).toBe(1);
    expect(f.calls[0]).toEqual(["assistant_links_get", undefined]);
    expect(h.result.current.assistants).toEqual(["claude", "cowork"]);
    for (const phase of ["reconnecting", "live", "interrupted", "live"] as const) await h.to({ phase, title: phase });
    expect(f.asks()).toBe(1);
  });

  it("offers the list only while the meeting records, in each phase", async () => {
    const f = fakes(() => ["claude", "cowork", "codex"]);
    const h = mount(f, { phase: "live", startedAt: START });
    await h.to({});
    for (const phase of PHASES) {
      await h.to({ phase });
      expect(h.result.current.assistants, phase).toEqual(RECORDING.has(phase) ? ["claude", "cowork", "codex"] : []);
    }
  });

  it("the next meeting asks again; a meeting that ended offers nothing", async () => {
    const lists = [["claude", "cowork"], ["codex"]];
    const f = fakes(() => lists.shift());
    const h = mount(f, { phase: "live", startedAt: START });
    await h.to({});
    await h.to({ phase: "ended" });
    expect(h.result.current.assistants).toEqual([]);
    await h.to({ phase: "idle", startedAt: null });
    await h.to({ phase: "starting", startedAt: NEXT });
    expect(f.asks()).toBe(1);
    await h.to({ phase: "live" });
    expect(f.asks()).toBe(2);
    expect(h.result.current.assistants).toEqual(["codex"]);
  });

  it("an answer that fails or is not a list of keys offers nothing, and the old Claude Code key is not a key", async () => {
    for (const answer of [() => Promise.reject(new Error("wrong_window")), () => "claude", () => null, () => [7, "Claude"], () => ["code"]]) {
      const f = fakes(answer);
      const h = mount(f, { phase: "live", startedAt: START });
      await h.to({});
      expect(f.asks()).toBe(1);
      expect(h.result.current.assistants).toEqual([]);
      h.unmount();
    }
  });

  it("an answer that never comes holds nothing up, and a late answer for an earlier meeting is dropped", async () => {
    let release: (v: unknown) => void = () => {};
    const first = new Promise((r) => { release = r; });
    const answers: Array<() => Answer> = [() => first, () => new Promise(() => {})];
    const f = fakes(() => answers.shift()!());
    const h = mount(f, { phase: "live", startedAt: START });
    await h.to({});
    expect(h.result.current.assistants).toEqual([]);
    await h.to({ phase: "ended" });
    await h.to({ phase: "live", startedAt: NEXT });
    await act(async () => { release(["claude", "cowork"]); await first; });
    expect(h.result.current.assistants).toEqual([]);
    expect(f.asks()).toBe(2);
  });
});

describe("opening one", () => {
  it("asks Rust once per click with the key and the message built from the typed title and the start", async () => {
    const f = fakes();
    const h = mount(f, { phase: "live", startedAt: START, title: "Kundemøte Fjordlys" });
    await h.to({});
    await act(async () => { h.result.current.open("cowork"); });
    expect(f.opens()).toEqual([["assistant_open", { app: "cowork", text: firstMessage({ t: EN, locale: "en" }, "Kundemøte Fjordlys", START) }]]);
    expect(f.opens()[0][1]).toEqual({
      app: "cowork",
      text: "My meeting \"Kundemøte Fjordlys\" is running in Arvid. With the Arvid plugin you can read what's been said and my notes, and save notes to the meeting when I ask.",
    });
    await act(async () => { h.result.current.open("claude"); });
    expect(f.opens().map((c) => (c[1] as { app: string }).app)).toEqual(["cowork", "claude"]);
  });

  it("a meeting without a typed title gets the second form, in the language of the words main has now, and a title typed later is in the next click", async () => {
    const f = fakes();
    const h = mount(f, { phase: "live", startedAt: START, title: "  " });
    await h.to({ t: makeT("nb"), locale: "nb" });
    await act(async () => { h.result.current.open("claude"); });
    expect((f.opens()[0][1] as { text: string }).text)
      .toBe("Møtet mitt fra torsdag 17. desember, 10:05 er i gang i Arvid. Med Arvid-tillegget kan du lese det som er sagt og notatene mine, og lagre notater i møtet når jeg ber om det.");
    await h.to({ title: "Kundemøte Fjordlys" });
    await act(async () => { h.result.current.open("claude"); });
    expect((f.opens()[1][1] as { text: string }).text)
      .toBe("Møtet mitt «Kundemøte Fjordlys» er i gang i Arvid. Med Arvid-tillegget kan du lese det som er sagt og notatene mine, og lagre notater i møtet når jeg ber om det.");
    expect(f.asks()).toBe(1);
  });

  it("drops a key not offered, an unknown key, the old Claude Code key, and any click while the meeting does not record", async () => {
    const f = fakes(() => ["claude", "cowork"]);
    const s = store();
    const h = mount(f, { phase: "live", startedAt: START }, s);
    await h.to({});
    for (const app of ["codex", "code", "chatgpt", "Claude", "", null, { app: "claude" }]) {
      await act(async () => { h.result.current.open(app as never); });
    }
    expect(f.opens()).toEqual([]);
    for (const phase of ["finalizing", "ended", "starting"] as const) {
      await h.to({ phase });
      await act(async () => { h.result.current.open("claude"); });
    }
    expect(f.opens()).toEqual([]);
    expect(s.setItem).not.toHaveBeenCalled();
  });

  it("a refused open shows nothing, is not tried again and writes nothing to the console", async () => {
    const f = fakes();
    f.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      f.calls.push([cmd, args]);
      if (cmd === "assistant_links_get") return ["claude", "cowork"];
      throw "too_long";
    });
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    const error = vi.spyOn(console, "error");
    const h = mount(f, { phase: "live", startedAt: START, title: "zqxmerke" });
    await h.to({});
    await act(async () => { h.result.current.open("claude"); await Promise.resolve(); });
    expect(f.opens()).toHaveLength(1);
    expect(h.result.current.assistants).toEqual(["claude", "cowork"]);
    expect([...log.mock.calls, ...warn.mock.calls, ...error.mock.calls]).toEqual([]);
  });

  it("How to add it opens the build's plugin page, once per click; the hook writes no address and no log line of its own", async () => {
    const f = fakes();
    const h = mount(f, { phase: "live", startedAt: START });
    await h.to({});
    await act(async () => { h.result.current.openHelp(); });
    expect(f.openUrl.mock.calls).toEqual([[PLUGIN.page]]);
    expect(f.calls.filter((c) => c[0] !== "assistant_links_get")).toEqual([]);
    // The build's page (Arvid Staging opens Staging's), never an address written in the hook.
    const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../src/modules/capture/hooks/useOpenInLinks.ts"), "utf8");
    expect(src).toContain("PLUGIN.page");
    expect(src).not.toMatch(/https?:\/\/|claude:\/\/|codex:\/\//);
    // Rust's two lines are the record: the hook writes nothing to the console or to a trace sink.
    expect(src).not.toMatch(/console\.|trace\(/);
  });
});

describe("the remembered choice", () => {
  it("with nothing stored there is no choice", async () => {
    const f = fakes();
    const h = mount(f, { phase: "live", startedAt: START });
    await h.to({});
    expect(h.result.current.chosen).toBeNull();
  });

  it("a pick is stored under arvid-capture.openIn before it opens, and is the choice from then on while it is offered", async () => {
    const f = fakes();
    const s = store();
    const h = mount(f, { phase: "live", startedAt: START }, s);
    await h.to({});
    await act(async () => { h.result.current.open("cowork"); });
    expect(s.setItem.mock.calls).toEqual([["arvid-capture.openIn", "cowork"]]);
    expect(s.setItem.mock.invocationCallOrder[0]).toBeLessThan(f.invoke.mock.invocationCallOrder.at(-1)!);
    expect(f.opens()).toHaveLength(1);
    expect(h.result.current.chosen).toBe("cowork");
    await act(async () => { h.result.current.open("claude"); });
    expect(s.held.get("arvid-capture.openIn")).toBe("claude");
    expect(h.result.current.chosen).toBe("claude");
    await h.to({ phase: "ended" });
    expect(h.result.current.chosen).toBeNull();
    expect(s.held.get("arvid-capture.openIn")).toBe("claude");
  });

  it("a stored choice is the choice from the start while it is offered; one not offered, or the old Claude Code key, is none and the store is left as it is", async () => {
    const offered = store("cowork");
    const a = mount(fakes(), { phase: "live", startedAt: START }, offered);
    await a.to({});
    expect(a.result.current.chosen).toBe("cowork");
    for (const kept of ["codex", "code", "Cowork"]) {
      const s = store(kept);
      const h = mount(fakes(), { phase: "live", startedAt: START }, s);
      await h.to({});
      expect(h.result.current.chosen, kept).toBeNull();
      expect(s.setItem, kept).not.toHaveBeenCalled();
      expect(s.held.get("arvid-capture.openIn"), kept).toBe(kept);
      h.unmount();
    }
  });

  it("a store that throws on read is no choice; one that throws on write still keeps the pick for this run, and the open goes ahead", async () => {
    const unreadable = mount(fakes(), { phase: "live", startedAt: START }, store("cowork", { read: true }));
    await unreadable.to({});
    expect(unreadable.result.current.chosen).toBeNull();
    const f = fakes();
    const h = mount(f, { phase: "live", startedAt: START }, store(null, { write: true }));
    await h.to({});
    await act(async () => { h.result.current.open("cowork"); });
    expect(f.opens()).toHaveLength(1);
    expect(h.result.current.chosen).toBe("cowork");
  });
});

describe("one remembered pick for both places", () => {
  it("a pick made elsewhere on the same storage is the choice at once, without a remount, and this hook's pick reaches the others", async () => {
    const s = store();
    const f = fakes(() => ["claude", "cowork"]);
    const h = mount(f, { phase: "live", startedAt: START }, s);
    await h.to({});
    expect(h.result.current.chosen).toBeNull();
    const elsewhere = openInPickFor(s);
    const told = vi.fn();
    const off = elsewhere.subscribe(told);
    await act(async () => { elsewhere.set("cowork"); });
    expect(h.result.current.chosen).toBe("cowork");
    await act(async () => { h.result.current.open("claude"); });
    expect([elsewhere.get(), told.mock.calls.length]).toEqual(["claude", 2]);
    expect(s.setItem.mock.calls).toEqual([["arvid-capture.openIn", "cowork"], ["arvid-capture.openIn", "claude"]]);
    off();
  });
});

describe("the offer belongs to its meeting and keeps its identity", () => {
  it("the next meeting offers nothing of the last meeting's list while its own ask has not answered", async () => {
    const answers: Array<() => Answer> = [() => ["claude", "cowork"], () => new Promise(() => {})];
    const f = fakes(() => answers.shift()!());
    const h = mount(f, { phase: "live", startedAt: START });
    await h.to({});
    expect(h.result.current.assistants).toEqual(["claude", "cowork"]);
    await h.to({ phase: "ended" });
    await h.to({ phase: "live", startedAt: NEXT });
    expect(f.asks()).toBe(2);
    expect(h.result.current.assistants).toEqual([]);
    await act(async () => { h.result.current.open("claude"); });
    expect(f.opens()).toEqual([]);
  });

  it("a render that changes nothing of the offer hands back the same array, so the snapshot is not pushed again for it", async () => {
    const f = fakes();
    const h = mount(f, { phase: "live", startedAt: START });
    await h.to({});
    const offered = h.result.current.assistants;
    await h.to({ title: "Kundemøte Fjordlys" });
    expect(h.result.current.assistants).toBe(offered);
    await h.to({ phase: "ended" });
    const none = h.result.current.assistants;
    await h.to({ title: "zqxmerke" });
    expect(h.result.current.assistants).toBe(none);
  });
});
