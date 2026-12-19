// Settings' half of meeting detection (MEE-276): read the view from Rust
// when the modal opens; write the switch and the choice back on each change, and
// `detect_unmute` for the list — never the whole object (the card owns mutes).
// Rust holds the truth (the poller reads it live); this is a mirror that
// re-reads on every open, so a "Don't ask for Zoom" chosen on the card shows
// up here without any event. Failures go to the shell's diagnostics — the
// modal shows nothing for them (a mute that did not persist is the next
// card, not a dialog).
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export interface MutedApp { key: string; name: string }
export interface DetectSettings { enabled: boolean; askOtherApps: boolean; muted: MutedApp[] }
export interface DetectSettingsView extends DetectSettings { supported: boolean }

export type DetectSwitches = Pick<DetectSettings, "enabled" | "askOtherApps">;

export function useDetectSettings(open: boolean, onError: (command: string, error: string) => void = () => {}) {
  const [view, setView] = useState<DetectSettingsView | null>(null);
  // The latest view, readable from a handler without a state updater — an
  // `invoke` inside `setView(v => …)` would run twice under StrictMode;
  // updaters must be pure. Written synchronously, so two clicks in one tick
  // compose. `onError` through a ref: Shell passes an inline arrow, and an
  // effect keyed on it would re-fetch on every render — a fetch loop.
  const viewRef = useRef<DetectSettingsView | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    invoke<DetectSettingsView>("detect_settings_get")
      .then((v) => {
        if (disposed) return;
        // Anything but an object is "no view" (a bridge that answers nothing).
        // A missing or non-boolean `askOtherApps` is Every app.
        const next = v !== null && typeof v === "object" ? { ...v, askOtherApps: v.askOtherApps !== false } : null;
        viewRef.current = next;
        setView(next);
      })
      .catch((e: unknown) => onErrorRef.current("detect_settings_get", String(e)));
    return () => { disposed = true; };
  }, [open]);

  /** The switch and the choice (Every app or Only calls), sent together. The muted list is the card's to add to and
   *  `detect_unmute`'s to remove from — never written back whole, so a mute
   *  chosen on the card while Settings is open is not undone by Settings. */
  const update = useCallback((patch: Partial<DetectSwitches>) => {
    const v = viewRef.current;
    if (!v) return;
    const next = { ...v, ...patch };
    viewRef.current = next;
    setView(next);
    invoke("detect_settings_set", { enabled: next.enabled, askOtherApps: next.askOtherApps })
      .catch((e: unknown) => onErrorRef.current("detect_settings_set", String(e)));
  }, []);

  const unmute = useCallback((key: string) => {
    const v = viewRef.current;
    if (!v) return;
    const next = { ...v, muted: v.muted.filter((m) => m.key !== key) };
    viewRef.current = next;
    setView(next);
    invoke("detect_unmute", { key }).catch((e: unknown) => onErrorRef.current("detect_unmute", String(e)));
  }, []);

  return { view, update, unmute };
}
