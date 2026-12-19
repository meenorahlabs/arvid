// What the dot on the transcript tab says: what the transcript's words are doing, not the microphone.
import { WORDS_FRESH_MS } from "./sheetLayout";

export type DotState = "none" | "waiting" | "incoming" | "quiet" | "degraded";

export function transcriptDot(i: {
  live: boolean; degraded: boolean; lines: number; forming: string; changedAt: number | null; now: number;
}): DotState {
  if (!i.live) return "none";
  if (i.degraded) return "degraded";
  if (i.changedAt !== null && i.now - i.changedAt < WORDS_FRESH_MS) return "incoming";
  if (i.lines === 0 && i.forming.trim() === "" && i.changedAt === null) return "waiting";
  return "quiet";
}
