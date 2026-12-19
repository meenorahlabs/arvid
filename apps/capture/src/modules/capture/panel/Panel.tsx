// The panel webview's root: the one place the live snapshot feed meets the UI.
// Everything else about the panel is either pure (panelBridge) or props-driven
// (PanelView), which is what keeps the whole thing unit-testable without Tauri.

import { useState } from "react";
import { makeT, resolveInitialLocale } from "@/shell/services";
import { usePanelSnapshot } from "./usePanelSnapshot";
import { PanelView } from "./PanelView";

export function Panel() {
  const s = usePanelSnapshot();
  // The panel has no shell context to read `useShell().t` from, so it builds
  // its own once, at mount: `arvid.locale` from localStorage — shared with the
  // main webview, both are tauri://localhost in the same default data store —
  // else the OS language (resolveInitialLocale). Not re-read: the panel lives
  // exactly as long as the app, and a locale change re-creates neither window.
  const [t] = useState(() => makeT(resolveInitialLocale()));
  return (
    <PanelView
      snapshot={s.snapshot}
      stale={s.stale}
      elapsedSeconds={s.elapsedSeconds}
      t={t}
      onStop={s.sendStop}
      onNote={s.sendNote}
      onVisual={s.sendVisual}
      onCamera={s.sendCamera}
      onScreenshot={s.sendScreenshot}
      onOpenImages={s.sendOpenImages}
      onAsk={s.sendAsk}
      onOpenAssist={s.sendOpenAssist}
      onHide={s.sendHide}
      onShowMain={s.showMain}
      onMoveDisplay={s.moveDisplay}
      onKeyboard={s.takeKeyboard}
      onOpenInAssistant={s.sendOpenInAssistant}
      onTeam={s.pickTeam}
    />
  );
}
