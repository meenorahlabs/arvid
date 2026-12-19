// The card webview's root: the wire meets the face. No shell context here —
// `t` is built once from the stored locale, exactly as the panel does (Panel.tsx).
import { useState } from "react";
import { makeT, resolveInitialLocale } from "@/shell/services";
import { DetectCard } from "./DetectCard";
import { useDetectCard } from "./useDetectCard";

export function DetectCardRoot() {
  const s = useDetectCard();
  const [t] = useState(() => makeT(resolveInitialLocale()));
  // Keyed by the app: a fresh card per prompt, so nothing of one app's card
  // survives into the next.
  return <DetectCard key={s.payload?.key ?? ""} payload={s.payload} line={s.line} team={s.team} onTeam={s.pickTeam} t={t} onRecord={s.record} onNotNow={s.notNow} onMute={s.mute} />;
}
