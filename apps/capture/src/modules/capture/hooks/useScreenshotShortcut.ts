// A hotkey's lifetime in the main window (the screenshot key; the panel's key through `usePanelHide`). Rust holds the key
// (src-tauri/src/hotkey/); this hook asks it to register when the meeting goes
// live and to release when the meeting ends or main goes away, once each. A
// press arrives as one event and calls `onPress` only while the meeting runs.
// A key the system refused gives the image row its line (`refusedKey`); a
// registered key is named on the Screenshot button (`registeredKey`). The
// Tauri calls are injectable so the tests register nothing real.
import { useEffect, useRef, useState } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { SCREENSHOT_KEY, readHotkeyAnswer, type HotkeyNames } from "@/modules/capture/lib/hotkey";

interface Deps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  listen: (event: string, handler: () => void) => Promise<() => void>;
}

export interface UseScreenshotShortcutOptions {
  /** A meeting is running and takes images: the camera's gate. */
  enabled: boolean;
  onPress: () => void;
  onTrace?: (type: string, data?: unknown) => void;
  deps?: Partial<Deps>;
  /** Which key this is; the screenshot key when absent. `usePanelHide` passes the panel key. */
  keys?: HotkeyNames;
}

export function useScreenshotShortcut(opts: UseScreenshotShortcutOptions): {
  refusedKey: string | null;
  registeredKey: string | null;
} {
  const [refusedKey, setRefusedKey] = useState<string | null>(null);
  const [registeredKey, setRegisteredKey] = useState<string | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const enabledRef = useRef(opts.enabled);
  enabledRef.current = opts.enabled;

  const trace = (at: string) => {
    try { optsRef.current.onTrace?.("hotkey", { at }); } catch { /* a trace never breaks the key */ }
  };

  // One listener for the hook's whole life.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const listen = optsRef.current.deps?.listen ?? ((e: string, h: () => void) => tauriListen(e, () => h()));
    void Promise.resolve(listen((optsRef.current.keys ?? SCREENSHOT_KEY).event, () => {
      if (enabledRef.current) optsRef.current.onPress();
    })).then((un) => {
      if (disposed) un(); else unlisten = un;
    }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
      unlisten = null;
    };
  }, []);

  // The key is held while the meeting runs.
  useEffect(() => {
    if (!opts.enabled) return;
    let live = true;
    const invoke = optsRef.current.deps?.invoke ?? tauriInvoke;
    const names = optsRef.current.keys ?? SCREENSHOT_KEY;
    void (async () => {
      let answer: unknown;
      try {
        answer = await invoke(names.register);
      } catch {
        if (live) trace("error");
        return;
      }
      if (!live) return;
      const read = readHotkeyAnswer(answer);
      if (read === null) { trace("malformed"); return; }
      trace(read.state);
      if (read.state === "refused") setRefusedKey(read.key);
      else if (read.state === "registered") setRegisteredKey(read.key);
    })();
    return () => {
      live = false;
      setRefusedKey(null);
      setRegisteredKey(null);
      void Promise.resolve(invoke(names.unregister)).catch(() => {});
      trace("unregistered");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.enabled]);

  return { refusedKey, registeredKey };
}
