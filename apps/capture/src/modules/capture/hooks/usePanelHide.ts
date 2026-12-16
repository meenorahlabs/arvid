// Hiding the floating meeting panel by hand, in the main window. The person hides it from the panel's Hide button or
// the panel key (src-tauri/src/hotkey/), and shows it again from the key or from main's meeting view. Main holds the
// one fact (`hidden`) and both windows follow it: Rust only takes the panel off the screen (`panel_conceal`) and puts
// it back without activating Arvid (`panel_reveal`). Hidden lasts for the meeting that is running; when `shown` goes
// false (the meeting ended, which hides the panel itself) the fact is dropped, so the next meeting starts shown.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { PANEL_KEY } from "@/modules/capture/lib/hotkey";
import { useScreenshotShortcut, type UseScreenshotShortcutOptions } from "./useScreenshotShortcut";

export interface UsePanelHideOptions {
  /** A meeting is running and the panel is up: the panel's own gate (`state !== "disconnected"`). */
  shown: boolean;
  onTrace?: (type: string, data?: unknown) => void;
  deps?: UseScreenshotShortcutOptions["deps"];
}

export function usePanelHide(opts: UsePanelHideOptions): {
  hidden: boolean;
  hide: () => void;
  show: () => void;
  /** The panel key's label while the system holds it, for the button and the line. */
  key: string | null;
  /** The panel key's label when the system refused it (another app holds it): main says so in one line. */
  refusedKey: string | null;
} {
  const [hidden, setHidden] = useState(false);
  const hiddenRef = useRef(false);
  const shownRef = useRef(opts.shown);
  shownRef.current = opts.shown;
  const invoke = () => opts.deps?.invoke ?? tauriInvoke;

  const set = useCallback((next: boolean) => {
    hiddenRef.current = next;
    setHidden(next);
  }, []);
  const hide = useCallback(() => {
    if (!shownRef.current) return;
    set(true);
    void Promise.resolve(invoke()("panel_conceal")).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set]);
  const show = useCallback(() => {
    if (!shownRef.current) return;
    set(false);
    void Promise.resolve(invoke()("panel_reveal")).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set]);

  useEffect(() => { if (!opts.shown) set(false); }, [opts.shown, set]);

  const shortcut = useScreenshotShortcut({
    enabled: opts.shown,
    onPress: () => { if (hiddenRef.current) show(); else hide(); },
    onTrace: (type, data) => opts.onTrace?.(type, { ...(data as object), key: "panel" }),
    deps: opts.deps,
    keys: PANEL_KEY,
  });

  return { hidden, hide, show, key: shortcut.registeredKey, refusedKey: shortcut.refusedKey };
}
