// @vitest-environment jsdom
// Hiding the meeting panel by hand, in main: the panel key is held only while the meeting runs (its own commands, not
// the screenshot key's), a press or the panel's button hides, a second press or "Show panel" shows, hidden lasts for
// the meeting that is running, and Rust is only told to take the panel off / put it back. The Tauri calls are injected.
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { usePanelHide } from "@/modules/capture/hooks/usePanelHide";
import { PANEL_KEY, SCREENSHOT_KEY } from "@/modules/capture/lib/hotkey";

function setup(answer: unknown = { state: "registered", key: "⇧⌘1" }, shown = false) {
  const calls: string[] = [];
  const invoke = vi.fn(async (cmd: string) => {
    calls.push(cmd);
    return cmd === PANEL_KEY.register ? answer : undefined;
  });
  const handlers = new Map<string, () => void>();
  const listen = vi.fn(async (event: string, handler: () => void) => { handlers.set(event, handler); return () => {}; });
  const onTrace = vi.fn();
  const hook = renderHook(({ on }) => usePanelHide({ shown: on, onTrace, deps: { invoke, listen } }), { initialProps: { on: shown } });
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const set = async (on: boolean) => { hook.rerender({ on }); await settle(); };
  const press = async () => { await act(async () => { handlers.get(PANEL_KEY.event)?.(); }); };
  return { hook, calls, handlers, listen, onTrace, settle, set, press };
}

describe("the panel key's own wire", () => {
  it("uses its own event and commands, never the screenshot key's", () => {
    expect(PANEL_KEY).toEqual({ event: "hotkey:panel", register: "hotkey_panel_register", unregister: "hotkey_panel_unregister" });
    expect(PANEL_KEY.event).not.toBe(SCREENSHOT_KEY.event);
  });

  it("is registered when the meeting's panel goes up and released when it ends, once each", async () => {
    const s = setup();
    await s.settle();
    expect(s.calls).toEqual([]);
    await s.set(true);
    await s.set(true);
    expect(s.calls).toEqual([PANEL_KEY.register]);
    await s.set(false);
    expect(s.calls).toEqual([PANEL_KEY.register, PANEL_KEY.unregister]);
    expect(s.handlers.has(SCREENSHOT_KEY.event)).toBe(false);
  });

  it("names the key once the system holds it, and not when the system refused it", async () => {
    const held = setup();
    await held.set(true);
    expect(held.hook.result.current.key).toBe("⇧⌘1");
    const refused = setup({ state: "refused", key: "Ctrl+Shift+1" });
    await refused.set(true);
    expect(refused.hook.result.current.key).toBeNull();
    expect(refused.hook.result.current.refusedKey).toBe("Ctrl+Shift+1");
    expect(held.hook.result.current.refusedKey).toBeNull();
    await refused.set(false);
    expect(refused.hook.result.current.refusedKey).toBeNull();
  });
});

describe("hiding and showing", () => {
  it("a press hides, the next press shows, and Rust is told each time, nothing else", async () => {
    const s = setup();
    await s.set(true);
    await s.press();
    expect(s.hook.result.current.hidden).toBe(true);
    await s.press();
    expect(s.hook.result.current.hidden).toBe(false);
    expect(s.calls).toEqual([PANEL_KEY.register, "panel_conceal", "panel_reveal"]);
  });

  it("the panel's button and main's Show panel use the same two commands", async () => {
    const s = setup();
    await s.set(true);
    await act(async () => { s.hook.result.current.hide(); });
    expect(s.hook.result.current.hidden).toBe(true);
    await act(async () => { s.hook.result.current.show(); });
    expect(s.hook.result.current.hidden).toBe(false);
    expect(s.calls.slice(1)).toEqual(["panel_conceal", "panel_reveal"]);
  });

  it("a refused key leaves the button and Show panel working", async () => {
    const s = setup({ state: "refused", key: "Ctrl+Shift+1" });
    await s.set(true);
    await act(async () => { s.hook.result.current.hide(); });
    expect(s.hook.result.current.hidden).toBe(true);
    await act(async () => { s.hook.result.current.show(); });
    expect(s.calls.slice(1)).toEqual(["panel_conceal", "panel_reveal"]);
  });

  it("outside a meeting neither a press nor the button does anything", async () => {
    const s = setup();
    await s.settle();
    await act(async () => { s.hook.result.current.hide(); });
    await s.press();
    expect(s.hook.result.current.hidden).toBe(false);
    expect(s.calls).toEqual([]);
  });

  it("hidden lasts for the meeting that is running: the next meeting starts shown, and the end asks Rust for nothing", async () => {
    const s = setup();
    await s.set(true);
    await s.press();
    expect(s.hook.result.current.hidden).toBe(true);
    await s.set(false);
    expect(s.hook.result.current.hidden).toBe(false);
    await s.set(true);
    expect(s.hook.result.current.hidden).toBe(false);
    expect(s.calls.filter((c) => c === "panel_reveal")).toEqual([]);
  });

  it("a trace names the panel key, so it is not read as the screenshot key", async () => {
    const s = setup();
    await s.set(true);
    expect(s.onTrace).toHaveBeenCalledWith("hotkey", { at: "registered", key: "panel" });
  });
});
