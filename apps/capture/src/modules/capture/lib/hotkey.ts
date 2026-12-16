// The screenshot shortcut's names and the reader of Rust's answer. Rust holds
// the key (apps/capture/src-tauri/src/hotkey/): main asks it to register when
// a meeting goes live and to release at the end, and hears one event per press.
// Pure; no Tauri import (the hook passes `invoke` and `listen` in).

/** Emitted by Rust to the main window, with no payload, at each press of the key. */
export const HOTKEY_EVENT = "hotkey:screenshot";
export const HOTKEY_REGISTER = "hotkey_register";
export const HOTKEY_UNREGISTER = "hotkey_unregister";

/** The names of one hotkey: Rust's press event and its two commands. */
export interface HotkeyNames { event: string; register: string; unregister: string }
export const SCREENSHOT_KEY: HotkeyNames = { event: HOTKEY_EVENT, register: HOTKEY_REGISTER, unregister: HOTKEY_UNREGISTER };
/** The key that hides and shows the meeting panel: same wire, its own event and commands. */
export const PANEL_KEY: HotkeyNames = { event: "hotkey:panel", register: "hotkey_panel_register", unregister: "hotkey_panel_unregister" };

/** Rust's answer to a register: the key is held, the system refused it, or this computer has no shortcut. */
export type HotkeyAnswer =
  | { state: "registered"; key: string }
  | { state: "refused"; key: string }
  | { state: "unsupported" };

/**
 * Exactly one of the three shapes: the keys `state` and `key` only, `key` a
 * non-empty string, `unsupported` with no `key`. Anything else is no answer.
 * Never throws.
 */
export function readHotkeyAnswer(answer: unknown): HotkeyAnswer | null {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return null;
  const o = answer as Record<string, unknown>;
  const keys = Object.keys(o);
  if (o.state === "unsupported") return keys.length === 1 ? { state: "unsupported" } : null;
  if (o.state !== "registered" && o.state !== "refused") return null;
  if (keys.length !== 2 || typeof o.key !== "string" || o.key === "") return null;
  return { state: o.state, key: o.key };
}
