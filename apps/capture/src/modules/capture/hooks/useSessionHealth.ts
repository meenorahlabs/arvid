// What the recording line says about the sound: one entry per side the meeting records ("Your mic", and "Call
// audio" in an online call) with the same state the dots have always shown, and one sentence when a side drops out.
// The dot, not the meter, is the truth about the sound (MEE-162): the states come from useLegState with the dots'
// debounces, fed by the relay's leg liveness, the server's degraded frames and the system's mic mute.
import { useMemo } from "react";
import { legDegraded, useLegState, type LegDotState } from "@/components/blocks/leg-status-dot";
import type { SideHealth } from "@/shell/contract";
import type { MessageKey, Translate } from "@/shell/services";

/** The one sentence for the sides' states, or `null` when all is well. The worst comes first. */
export function healthWarning(you: LegDotState, them: LegDotState | null): MessageKey | null {
  if (you === "down" && them === "down") return "capture.health.bothDown";
  if (you === "down") return "capture.health.youDown";
  if (them === "down") return "capture.health.themDown";
  if (you === "muted") return "capture.health.youMuted";
  if (you === "degraded" || them === "degraded") return "capture.health.degraded";
  return null;
}

export function useSessionHealth({ t, recording, dual, legStatus, degradedLegs, micMuted }: {
  t: Translate;
  /** The meeting records now (not starting, not finishing). */
  recording: boolean;
  dual: boolean;
  legStatus: { you: boolean | null; them: boolean | null };
  degradedLegs: Parameters<typeof legDegraded>[0];
  micMuted: boolean;
}): { health?: SideHealth[]; warning?: string } {
  const you = useLegState({ up: legStatus.you, degraded: legDegraded(degradedLegs, "you"), muted: micMuted, active: recording });
  const them = useLegState({ up: legStatus.them, degraded: legDegraded(degradedLegs, "them"), active: recording && dual });
  // One object per change of a state, not per render: the status effect that reports it depends on it.
  return useMemo(() => {
    if (!recording) return {};
    const health: SideHealth[] = [{ id: "you", label: t("capture.health.you"), state: you }];
    if (dual) health.push({ id: "them", label: t("capture.health.them"), state: them });
    const key = healthWarning(you, dual ? them : null);
    return { health, warning: key === null ? undefined : t(key) };
  }, [t, recording, dual, you, them]);
}
