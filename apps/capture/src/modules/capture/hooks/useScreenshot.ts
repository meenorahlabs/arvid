// A Screenshot press in the main window. Rust's `screenshot_take` does the
// work and the windows (it hides the panel, steps main aside, holds one
// screenshot at a time and answers within its own limit), so this hook keeps no
// timer and no busy flag: every press is sent. A taken picture goes into the
// meeting through `addImage` as a screenshot; the other answers are either
// quiet (cancelled, timeout) or one line the image row shows. A told answer to
// a press that did not come from main brings main forward, where the line is.
// Rust sends a Windows press's steps report as the event screenshot:steps; the
// hook writes it as one screenshot_steps trace line, known keys only.
// The Tauri calls are injectable so the tests invoke nothing real.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { openUrl as tauriOpenUrl } from "@tauri-apps/plugin-opener";
import {
  SCREEN_SETTINGS_URL, SCREENSHOT_STEPS_EVENT, STEPS_LINE, canvasRgbaToPng, readOutcome, readSteps, takenPng,
  type ScreenshotNotice, type ScreenshotOrigin,
} from "@/modules/capture/lib/screenshot";
import type { VisualKind, VisualSource } from "@/modules/capture/lib/visualContext";

interface Deps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  openUrl: (url: string) => Promise<void>;
  rgbaToPng: (rgba: Uint8ClampedArray, width: number, height: number) => Promise<Uint8Array>;
  listen: (event: string, handler: (payload: unknown) => void) => Promise<() => void>;
}

export interface UseScreenshotOptions {
  /** A meeting is running and takes images: the camera's gate, read at each press. */
  enabled: boolean;
  addImage: (bytes: Uint8Array, mime: string, source: VisualSource, kind?: VisualKind) => string | false;
  onTrace?: (type: string, data?: unknown) => void;
  deps?: Partial<Deps>;
}

export function useScreenshot(opts: UseScreenshotOptions): {
  take: (origin: ScreenshotOrigin) => Promise<void>;
  notice: ScreenshotNotice | null;
  openSettings: () => void;
} {
  const [notice, setNotice] = useState<ScreenshotNotice | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  // One listener for the hook's life. The report belongs to a press that already ran, so `enabled` is not read.
  useEffect(() => {
    let gone = false;
    let unlisten: (() => void) | null = null;
    const listen = optsRef.current.deps?.listen ?? ((e, h) => tauriListen(e, (ev) => h(ev.payload)));
    const onReport = (payload: unknown) => {
      const line = readSteps(payload);
      if (line === null) return;
      try { optsRef.current.onTrace?.(STEPS_LINE, line); } catch { /* a trace never breaks anything */ }
    };
    try {
      void Promise.resolve(listen(SCREENSHOT_STEPS_EVENT, onReport))
        .then((fn) => { if (gone) fn(); else unlisten = fn; })
        .catch(() => {});
    } catch { /* no listener, no steps line */ }
    return () => {
      gone = true;
      unlisten?.();
      unlisten = null;
    };
  }, []);

  const take = useCallback(async (origin: ScreenshotOrigin): Promise<void> => {
    const { enabled, addImage, onTrace, deps } = optsRef.current;
    if (!enabled) return;
    const invoke = deps?.invoke ?? tauriInvoke;
    const rgbaToPng = deps?.rgbaToPng ?? canvasRgbaToPng;
    const trace = (at: string) => { try { onTrace?.("screenshot", { at, origin }); } catch { /* a trace never breaks a press */ } };
    // The sentence is shown in main; a press from the panel or the shortcut brings main forward to it.
    const tell = (n: ScreenshotNotice) => {
      setNotice(n);
      if (origin !== "main" && n !== "refused") void Promise.resolve(invoke("main_present")).catch(() => {});
    };

    let answer: unknown;
    try {
      answer = await invoke("screenshot_take", { origin });
    } catch {
      trace("error");
      tell("unavailable");
      return;
    }
    const outcome = readOutcome(answer);
    if (outcome === null) {
      trace("malformed");
      tell("noImage");
      return;
    }
    trace(outcome.outcome);
    switch (outcome.outcome) {
      case "cancelled":
      case "timeout":
        return;
      case "denied":
      case "unavailable":
      case "noImage":
        tell(outcome.outcome);
        return;
      case "taken": {
        let png: Uint8Array;
        try {
          png = await takenPng(outcome.image, rgbaToPng);
        } catch {
          tell("noImage");
          return;
        }
        const id = addImage(png, "image/png", "screen", "screenshot");
        if (id === false) tell("refused"); else setNotice(null);
      }
    }
  }, []);

  const openSettings = useCallback(() => {
    const openUrl = optsRef.current.deps?.openUrl ?? tauriOpenUrl;
    try { void Promise.resolve(openUrl(SCREEN_SETTINGS_URL)).catch(() => {}); } catch { /* the sentence stays */ }
  }, []);

  return { take, notice, openSettings };
}
