// Pure formatting for the diagnostics panel: stage status lights, neutral
// reason text (STAGE WORDS ONLY — no vendor names), and relative "Ns ago".

export type StageState = "ok" | "degraded" | "unknown";
export type LightColor = "green" | "yellow" | "red";

export interface StageLight {
  color: LightColor;
  reason: string | null;
}

/** Map a stage state to a colored light with an optional neutral reason string. */
export function stageLight(state: StageState, stageLabel?: string): StageLight {
  if (state === "degraded") {
    return {
      color: "yellow",
      reason: stageLabel ? `${stageLabel} · degraded` : "degraded",
    };
  }
  // ok | unknown → calm green, no reason text (unknown = no signal, e.g. Voice)
  return { color: "green", reason: null };
}

/** Format millisecond timestamps as "Ns ago" / "Nm ago", or "" when unknown. */
export function relativeTime(changedAt: number | null, now: number): string {
  if (changedAt === null) return "";
  const secs = Math.max(0, Math.floor((now - changedAt) / 1000));
  if (secs < 60) return `${secs}s ago`;
  return `${Math.floor(secs / 60)}m ago`;
}

/** Worst-wins rollup of translate + voice states for a single language lane.
 *  unknown is treated as calm (same rank as ok) for rollup purposes. */
export function langRollup(stages: {
  translate: StageState;
  voice: StageState;
}): StageState {
  const isDegraded = (s: StageState) => s === "degraded";
  return isDegraded(stages.translate) || isDegraded(stages.voice) ? "degraded" : "ok";
}
