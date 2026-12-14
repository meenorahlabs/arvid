// @vitest-environment jsdom
// The screenshot shortcut's lifetime in main (Rulings 3 and 5): the key is
// registered when the meeting starts (the image row's own gate) and released
// when it ends or main goes away, once each; a key the system refused gives
// the line its key; a press reaches onPress only while the meeting runs. Rust
// holds the key; the Tauri calls are injected and nothing real is registered.
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useScreenshotShortcut } from "@/modules/capture/hooks/useScreenshotShortcut";
import { HOTKEY_EVENT, HOTKEY_REGISTER, HOTKEY_UNREGISTER, readHotkeyAnswer } from "@/modules/capture/lib/hotkey";

const REGISTERED = { state: "registered", key: "⇧⌘2" };
const REFUSED = { state: "refused", key: "Ctrl+Shift+2" };

function setup(answer: unknown = REGISTERED, enabled = false) {
  const calls: string[] = [];
  const invoke = vi.fn(async (cmd: string) => {
    calls.push(cmd);
    if (cmd !== HOTKEY_REGISTER) return undefined;
    return typeof answer === "function" ? (answer as () => Promise<unknown>)() : answer;
  });
  const handlers = new Map<string, () => void>();
  const unlisten = vi.fn();
  const listen = vi.fn(async (event: string, handler: () => void) => { handlers.set(event, handler); return unlisten; });
  const onPress = vi.fn();
  const onTrace = vi.fn();
  const hook = renderHook(({ on }) => useScreenshotShortcut({ enabled: on, onPress, onTrace, deps: { invoke, listen } }),
    { initialProps: { on: enabled } });
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const set = async (on: boolean) => { hook.rerender({ on }); await settle(); };
  const press = async () => { await act(async () => { handlers.get(HOTKEY_EVENT)?.(); }); };
  return { hook, calls, listen, unlisten, onPress, onTrace, settle, set, press };
}

describe("the meeting's lifetime", () => {
  it("outside a meeting nothing is registered: mounting invokes nothing", async () => {
    const s = setup();
    await s.settle();
    expect(s.calls).toEqual([]);
  });

  it("the meeting's start registers the key once, however often main renders", async () => {
    const s = setup();
    await s.set(true);
    await s.set(true);
    await s.set(true);
    expect(s.calls).toEqual([HOTKEY_REGISTER]);
  });

  it("the meeting's end releases it once", async () => {
    const s = setup();
    await s.set(true);
    await s.set(false);
    await s.set(false);
    expect(s.calls).toEqual([HOTKEY_REGISTER, HOTKEY_UNREGISTER]);
  });

  it("a second meeting registers and releases again", async () => {
    const s = setup();
    for (const on of [true, false, true, false]) await s.set(on);
    expect(s.calls).toEqual([HOTKEY_REGISTER, HOTKEY_UNREGISTER, HOTKEY_REGISTER, HOTKEY_UNREGISTER]);
  });

  it("main going away during a meeting releases the key and stops listening", async () => {
    const s = setup(REGISTERED, true);
    await s.settle();
    s.hook.unmount();
    await s.settle();
    expect(s.calls).toEqual([HOTKEY_REGISTER, HOTKEY_UNREGISTER]);
    expect(s.unlisten).toHaveBeenCalledTimes(1);
  });

  it("main going away before its listener is in place still stops listening", async () => {
    const s = setup();
    s.hook.unmount();
    await s.settle();
    expect(s.unlisten).toHaveBeenCalledTimes(1);
  });

  it("main going away outside a meeting releases nothing", async () => {
    const s = setup();
    await s.settle();
    s.hook.unmount();
    await s.settle();
    expect(s.calls).toEqual([]);
    expect(s.unlisten).toHaveBeenCalledTimes(1);
  });
});

describe("a refused key", () => {
  it("refused: refusedKey is the key the system refused, and nothing is retried during the meeting", async () => {
    const s = setup(REFUSED);
    await s.set(true);
    await s.set(true);
    expect(s.hook.result.current.refusedKey).toBe("Ctrl+Shift+2");
    expect(s.calls).toEqual([HOTKEY_REGISTER]);
  });

  it("registered and unsupported: no line", async () => {
    for (const answer of [REGISTERED, { state: "unsupported" }]) {
      const s = setup(answer);
      await s.set(true);
      expect(s.hook.result.current.refusedKey).toBeNull();
    }
  });

  it("the meeting's end clears the line", async () => {
    const s = setup(REFUSED);
    await s.set(true);
    await s.set(false);
    expect(s.hook.result.current.refusedKey).toBeNull();
  });

  it("an answer that comes after the meeting ended shows no line", async () => {
    let give!: (v: unknown) => void;
    const s = setup(() => new Promise((r) => { give = r; }));
    await s.set(true);
    await s.set(false);
    await act(async () => { give(REFUSED); });
    await s.settle();
    expect(s.hook.result.current.refusedKey).toBeNull();
    expect(s.calls).toEqual([HOTKEY_REGISTER, HOTKEY_UNREGISTER]);
  });

  it("a rejected or a malformed answer shows no line, and the trace says which", async () => {
    const rejected = setup(() => Promise.reject(new Error("no such command")));
    await rejected.set(true);
    expect(rejected.hook.result.current.refusedKey).toBeNull();
    expect(rejected.onTrace.mock.calls).toEqual([["hotkey", { at: "error" }]]);
    const malformed = setup({ state: "refused" });
    await malformed.set(true);
    expect(malformed.hook.result.current.refusedKey).toBeNull();
    expect(malformed.onTrace.mock.calls).toEqual([["hotkey", { at: "malformed" }]]);
  });
});

describe("a registered key", () => {
  it("registered: registeredKey is the key Rust answered, for the meeting only; refused, unsupported and a late answer give none", async () => {
    const s = setup(REGISTERED);
    await s.set(true);
    expect(s.hook.result.current.registeredKey).toBe("⇧⌘2");
    expect(s.hook.result.current.refusedKey).toBeNull();
    await s.set(false);
    expect(s.hook.result.current.registeredKey).toBeNull();
    for (const answer of [REFUSED, { state: "unsupported" }]) {
      const o = setup(answer);
      await o.set(true);
      expect(o.hook.result.current.registeredKey).toBeNull();
    }
    let give!: (v: unknown) => void;
    const late = setup(() => new Promise((r) => { give = r; }));
    await late.set(true);
    await late.set(false);
    await act(async () => { give(REGISTERED); });
    await late.settle();
    expect(late.hook.result.current.registeredKey).toBeNull();
  });
});

describe("a press", () => {
  it("listens once for the hook's whole life, to hotkey:screenshot", async () => {
    const s = setup();
    for (const on of [true, false, true]) await s.set(on);
    expect(s.listen).toHaveBeenCalledTimes(1);
    expect(s.listen.mock.calls[0][0]).toBe(HOTKEY_EVENT);
  });

  it("a press during the meeting calls onPress once", async () => {
    const s = setup();
    await s.set(true);
    await s.press();
    expect(s.onPress).toHaveBeenCalledTimes(1);
  });

  it("a press before the meeting or after its end calls nothing", async () => {
    const s = setup();
    await s.settle();
    await s.press();
    await s.set(true);
    await s.set(false);
    await s.press();
    expect(s.onPress).not.toHaveBeenCalled();
  });
});

describe("the trace", () => {
  it("one line per answer and one per release, words only", async () => {
    const s = setup(REFUSED);
    await s.set(true);
    await s.set(false);
    expect(s.onTrace.mock.calls).toEqual([["hotkey", { at: "refused" }], ["hotkey", { at: "unregistered" }]]);
    const u = setup({ state: "unsupported" });
    await u.set(true);
    expect(u.onTrace.mock.calls).toEqual([["hotkey", { at: "unsupported" }]]);
  });
});

describe("readHotkeyAnswer", () => {
  it("takes exactly Rust's three answers", () => {
    expect(readHotkeyAnswer({ state: "registered", key: "⇧⌘2" })).toEqual({ state: "registered", key: "⇧⌘2" });
    expect(readHotkeyAnswer({ state: "refused", key: "Ctrl+Shift+2" })).toEqual({ state: "refused", key: "Ctrl+Shift+2" });
    expect(readHotkeyAnswer({ state: "unsupported" })).toEqual({ state: "unsupported" });
  });

  it("anything else is no answer", () => {
    for (const bad of [undefined, null, "registered", 1, {}, { state: "Registered", key: "⇧⌘2" }, { state: "refused" },
      { state: "refused", key: "" }, { state: "refused", key: 2 }, { state: "registered", key: "⇧⌘2", extra: 1 },
      { state: "unsupported", key: "⇧⌘2" }, { state: "taken" }]) {
      expect(readHotkeyAnswer(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
