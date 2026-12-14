// The open build's twin of assistFrame.ts: local copies of the assist frame and
// its two pure helpers, so Capture's session and panel bridge compile and run
// without the Help client.

export type AssistStatus = "looking" | "ready" | "nothing_heard" | "unavailable" | "limit" | "lost";

interface AssistSource {
  provenance?: string;
  file?: string;
  url?: string;
  expiresAt?: number;
}

export interface AssistFrame {
  askId: string;
  status: AssistStatus;
  ts: number;
  question?: string;
  answer?: string;
  sources?: AssistSource[];
  costUsd?: number | null;
  queryId?: string | null;
  elapsedMs?: number;
}

const TERMINAL_STATUSES: ReadonlySet<AssistStatus> = new Set<AssistStatus>([
  "ready", "nothing_heard", "unavailable", "limit", "lost",
]);

export function isTerminal(f: AssistFrame): boolean {
  return TERMINAL_STATUSES.has(f.status);
}

/** One entry per askId in first-seen order, holding the latest frame; a
 *  `looking` never overwrites a terminal. Same array back when nothing changed. */
export function mergeAssist(list: readonly AssistFrame[], frame: AssistFrame): AssistFrame[] {
  const i = list.findIndex((f) => f.askId === frame.askId);
  if (i === -1) return [...list, frame];
  const prev = list[i];
  if (isTerminal(prev) && !isTerminal(frame)) return list as AssistFrame[];
  const next = list.slice();
  next[i] = frame;
  return next;
}
