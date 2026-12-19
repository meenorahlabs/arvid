// The meeting-detected card's line: what "Start recording" would record. The card is a face and a wire with no
// pipeline and no command, so it cannot know Arvid's choices; when it shows, it asks (`detect:line-wanted`, a global
// emit with its key and whether its calendar event has a video link) and main answers to that window alone
// (`detect:line`, the same key and the line, or `null` when a new meeting would not have everything it needs).
// While team meetings are connected the answer also carries `team`, the choice the box would show (`"team"` or
// `"private"`); without it the card draws no Team / Private pair. A pick on the card comes back as
// `detect:visibility` (`{ key, visibility }`); it is taken only for the key last asked, only while there is a choice,
// and only for exactly `"team"` or `"private"`.
//
// Mounted in the Activity, so it answers whichever screen main shows, and whether main is on screen at all.
import { useEffect, useRef } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useShell } from "@/shell/services";
import { cardLine } from "../lib/setupPlan";
import type { AppLanguage } from "../lib/languages";
import type { Visibility } from "@/lib/meeting-metadata";
import { readLastWhere } from "./useSetupPicks";

/** The card's Tauri window label (`detect_card.rs`). */
const CARD_WINDOW = "detect";
export const LINE_WANTED_EVENT = "detect:line-wanted";
export const LINE_EVENT = "detect:line";
export const VISIBILITY_EVENT = "detect:visibility";

/** Whether the card on screen is an online call: main remembers its last request, so the card's "Start recording"
 *  (`shell:record-meeting`, which carries nothing) records what the line said. */
let cardOnline = false;
export const cardIsOnlineCall = () => cardOnline;

export function useCardLine(state: {
  ready: boolean; yourLang: string | null; theirLang: string | null; offered: readonly AppLanguage[];
  devices: readonly MediaDeviceInfo[]; deviceId: string;
  /** The choice the box shows; null when there is none (nothing is sent to the card). */
  team: Visibility | null; onTeam: (v: Visibility) => void;
}) {
  const { t, account } = useShell();
  const latest = useRef({ ...state, t, account });
  latest.current = { ...state, t, account };
  const lastKey = useRef<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: Array<() => void> = [];
    void Promise.all([listen<unknown>(LINE_WANTED_EVENT, (e) => {
      const p = e.payload as { key?: unknown; online?: unknown } | null;
      if (!p || typeof p.key !== "string") return;
      const now = latest.current;
      lastKey.current = p.key;
      cardOnline = p.online === true;
      const line = cardLine({
        ...now,
        needsConnect: now.account.state === "notConnected" || now.account.state === "connecting",
        lastWhere: readLastWhere(),
        eventOnline: p.online === true,
      });
      void emitTo(CARD_WINDOW, LINE_EVENT, { key: p.key, line, ...(now.team !== null ? { team: now.team } : {}) }).catch(() => {});
    }), listen<unknown>(VISIBILITY_EVENT, (e) => {
      const p = e.payload as { key?: unknown; visibility?: unknown } | null;
      if (!p || p.key !== lastKey.current || latest.current.team === null) return;
      if (p.visibility === "team" || p.visibility === "private") latest.current.onTeam(p.visibility);
    })]).then((uns) => { if (disposed) uns.forEach((un) => un()); else unlisten = uns; });
    return () => { disposed = true; cardOnline = false; unlisten.forEach((un) => un()); };
  }, []);
}
