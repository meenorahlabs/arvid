// The open build's twin of PanelAssist.tsx: no Help tab, so the body renders
// nothing. Same props and exports as the full twin.
import type { Translate } from "@/shell/services";
import type { PanelAsk, PanelSnapshot } from "@/modules/capture/lib/panelBridge";

export interface ArmedAsk {
  askId: string;
  t0: number;
}

/** Whether the build has the Help tab; the full build's file says true. */
export const ASSIST_TAB = false;

export function PanelAssist(_props: {
  snapshot: PanelSnapshot;
  stale: boolean;
  t: Translate;
  listening: ArmedAsk | null;
  setListening: (armed: ArmedAsk | null) => void;
  text: string;
  setText: (text: string) => void;
  onAsk: (ask: PanelAsk) => void;
  onOpenAssist: () => void;
  onShowMain: () => void;
  onKeyboard: () => void;
  now?: number;
}) {
  return null;
}
