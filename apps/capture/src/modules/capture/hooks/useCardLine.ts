// The meeting-detected card's line: what "Start recording" would record. The card is a face and a wire with no
// pipeline and no command, so it cannot know Arvid's choices; when it shows, it asks (`detect:line-wanted`, a global
// emit with its key and whether its calendar event has a video link) and main answers to that window alone
// (`detect:line`, the same key and the line, or `null` when a new meeting would not have everything it needs).
//
// Mounted in the Activity, so it answers whichever screen main shows, and whether main is on screen at all.
import { useEffect, useRef } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useShell } from "@/shell/services";
import { cardLine } from "../lib/setupPlan";
import type { AppLanguage } from "../lib/languages";
import { readLastWhere } from "./useSetupPicks";

/** The card's Tauri window label (`detect_card.rs`). */
const CARD_WINDOW = "detect";
export const LINE_WANTED_EVENT = "detect:line-wanted";
export const LINE_EVENT = "detect:line";

/** Whether the card on screen is an online call: main remembers its last request, so the card's "Start recording"
 *  (`shell:record-meeting`, which carries nothing) records what the line said. */
let cardOnline = false;
export const cardIsOnlineCall = () => cardOnline;

export function useCardLine(state: {
  ready: boolean; yourLang: string | null; theirLang: string | null; offered: readonly AppLanguage[];
  devices: readonly MediaDeviceInfo[]; deviceId: string;
}) {
  const { t, account } = useShell();
  const latest = useRef({ ...state, t, account });
  latest.current = { ...state, t, account };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<unknown>(LINE_WANTED_EVENT, (e) => {
      const p = e.payload as { key?: unknown; online?: unknown } | null;
      if (!p || typeof p.key !== "string") return;
      const now = latest.current;
      cardOnline = p.online === true;
      const line = cardLine({
        ...now,
        needsConnect: now.account.state === "notConnected" || now.account.state === "connecting",
        lastWhere: readLastWhere(),
        eventOnline: p.online === true,
      });
      void emitTo(CARD_WINDOW, LINE_EVENT, { key: p.key, line }).catch(() => {});
    }).then((un) => { if (disposed) un(); else unlisten = un; });
    return () => { disposed = true; cardOnline = false; unlisten?.(); };
  }, []);
}
