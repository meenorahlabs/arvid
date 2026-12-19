// @vitest-environment jsdom
// The one remembered pick of "Open in…" (lib/openInPick.ts), which the notes bar's hook and a finished meeting's page
// both read and write, so a pick in one place is the choice in the other at once. It is kept under arvid-capture.openIn
// in the window's own storage, the key earlier versions already used. One store per storage: the window's store is the
// one over window.localStorage. While someone listens it keeps the value it read when the first listener came, or the
// last pick; while no one listens it reads the storage at each ask. A pick is written through and every listener is
// told once; a storage that throws on read is no value, one that throws on write still holds the pick while someone
// listens. It never writes on read, never clears, never removes the key, and names no command and logs nothing.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openInPickFor, windowOpenInPick } from "@/lib/openInPick";

const KEY = "arvid-capture.openIn";

/** A storage like the window's, holding `initial` under the key, that can throw on a read or a write. */
function storage(initial: string | null = null, throws: { read?: boolean; write?: boolean } = {}) {
  const held = new Map<string, string>(initial === null ? [] : [[KEY, initial]]);
  return {
    held,
    getItem: vi.fn((k: string) => { if (throws.read) throw new Error("denied"); return held.get(k) ?? null; }),
    setItem: vi.fn((k: string, v: string) => { if (throws.write) throw new Error("full"); held.set(k, v); }),
    removeItem: vi.fn((k: string) => { held.delete(k); }),
  };
}

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe("the remembered pick", () => {
  it("reads the stored key; with nothing stored it is null; reading writes nothing", () => {
    expect(openInPickFor(storage()).get()).toBeNull();
    const s = storage("cowork");
    expect(openInPickFor(s).get()).toBe("cowork");
    expect(s.getItem).toHaveBeenCalledWith(KEY);
    expect([s.setItem.mock.calls.length, s.removeItem.mock.calls.length]).toEqual([0, 0]);
  });

  it("a pick is written through under the key and every listener is told once per pick; one that has left is not", () => {
    const s = storage();
    const p = openInPickFor(s);
    const a = vi.fn();
    const b = vi.fn();
    const offA = p.subscribe(a);
    const offB = p.subscribe(b);
    p.set("claude");
    expect([p.get(), s.held.get(KEY), a.mock.calls.length, b.mock.calls.length]).toEqual(["claude", "claude", 1, 1]);
    offA();
    p.set("claude");
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 2]);
    expect(s.setItem.mock.calls).toEqual([[KEY, "claude"], [KEY, "claude"]]);
    offB();
  });

  it("while someone listens it keeps what it read when the first listener came, or the last pick; while no one listens it reads the storage now", () => {
    const s = storage("cowork");
    const p = openInPickFor(s);
    const off = p.subscribe(() => {});
    s.held.set(KEY, "codex");
    expect(p.get()).toBe("cowork");
    off();
    expect(p.get()).toBe("codex");
    s.held.set(KEY, "claude");
    expect(p.get()).toBe("claude");
    const again = p.subscribe(() => {});
    s.held.set(KEY, "cowork");
    expect(p.get()).toBe("claude");
    again();
  });

  it("a storage that throws on read is no value; one that throws on write still holds the pick while someone listens, and tells the listeners", () => {
    expect(openInPickFor(storage("cowork", { read: true })).get()).toBeNull();
    const p = openInPickFor(storage(null, { write: true }));
    const told = vi.fn();
    const off = p.subscribe(told);
    expect(() => p.set("cowork")).not.toThrow();
    expect([p.get(), told.mock.calls.length]).toEqual(["cowork", 1]);
    off();
  });

  it("one store per storage: the same storage has the same store, another storage another, and the window's is the one over window.localStorage", () => {
    const s = storage();
    expect(openInPickFor(s)).toBe(openInPickFor(s));
    expect(openInPickFor(storage())).not.toBe(openInPickFor(s));
    expect(windowOpenInPick()).toBe(openInPickFor(window.localStorage));
    const told = vi.fn();
    const off = windowOpenInPick().subscribe(told);
    openInPickFor(window.localStorage).set("codex");
    expect([localStorage.getItem(KEY), told.mock.calls.length]).toEqual(["codex", 1]);
    off();
  });

  it("it never clears and never removes the key, also for a value it does not know", () => {
    const s = storage("code");
    const p = openInPickFor(s);
    const off = p.subscribe(() => {});
    expect(p.get()).toBe("code");
    p.set("claude");
    off();
    expect([s.removeItem.mock.calls.length, s.held.get(KEY)]).toEqual([0, "claude"]);
  });

  it("its file names no command, logs nothing and reaches no Tauri", () => {
    const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../src/lib/openInPick.ts"), "utf8");
    expect(src).not.toMatch(/assistant_open|assistant_links_get|@tauri-apps|console\.|trace\(/);
    expect(src).toContain("OPEN_IN_STORE_KEY");
  });
});
