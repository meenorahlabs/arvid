// Home's next meeting, webview side: asks Rust's `calendar_next_meeting` (the calendar cache, no network) when Home
// shows, every minute while it shows (so "Next" becomes "Now" and then goes), and at each `calendar:status` (a
// connection made or lost). Imported by NextMeeting.tsx alone, which Shell.tsx hands Home; never by the panel or the
// card (this folder is in panel-imports' FORBIDDEN_LOCAL). An answer of the wrong shape, or a refused call, shows nothing.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { CALENDAR_STATUS_EVENT } from "./useCalendar";

/** The release sentinel for this feature (AGENTS.md): ≥ 1 in index-*.js, 0 in the panel's and the card's chunks. */
export const NEXT_MEETING_COMMAND = "calendar_next_meeting";
export const NEXT_MEETING_POLL_MS = 60_000;

export type CallKind = "meet" | "zoom" | "teams" | "webex" | "other";
export interface NextMeeting { title: string; start: number; end: number; kind: CallKind; running: boolean }
export interface NextView { supported: boolean; asks: boolean; next: NextMeeting | null }

const KINDS: readonly string[] = ["meet", "zoom", "teams", "webex", "other"];

/** Rust's answer, or null when it is not of its shape. */
export function readNext(v: unknown): NextView | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.supported !== "boolean" || typeof o.asks !== "boolean") return null;
  if (o.next === null) return { supported: o.supported, asks: o.asks, next: null };
  const n = o.next as Record<string, unknown> | undefined;
  if (typeof n !== "object" || n === null) return null;
  if (typeof n.title !== "string" || typeof n.start !== "number" || typeof n.end !== "number" || typeof n.running !== "boolean") return null;
  const kind = KINDS.includes(n.kind as string) ? (n.kind as CallKind) : "other";
  return { supported: o.supported, asks: o.asks, next: { title: n.title, start: n.start, end: n.end, kind, running: n.running } };
}

export interface NextDeps {
  invoke: (cmd: string) => Promise<unknown>;
  listen: (event: string, handler: () => void) => Promise<() => void>;
}
const TAURI: NextDeps = { invoke: (cmd) => invoke(cmd), listen: (event, handler) => listen(event, handler) };

/** The meeting to show, or null: none, not supported, or no answer. */
export function useNextMeeting(deps: NextDeps = TAURI): { next: NextMeeting; asks: boolean } | null {
  const [view, setView] = useState<NextView | null>(null);
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    const ask = () => {
      deps.invoke(NEXT_MEETING_COMMAND).then((v) => { if (alive) setView(readNext(v)); }, () => { if (alive) setView(null); });
    };
    ask();
    const timer = setInterval(ask, NEXT_MEETING_POLL_MS);
    deps.listen(CALENDAR_STATUS_EVENT, ask).then((un) => { if (alive) unlisten = un; else un(); }, () => {});
    return () => { alive = false; clearInterval(timer); unlisten?.(); };
  }, [deps]);
  return view?.supported && view.next ? { next: view.next, asks: view.asks } : null;
}
