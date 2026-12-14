// The calendar connections (MEE-275), webview side. Imported by Shell.tsx and
// by nothing else — NOT by services.tsx (the panel's import graph; panel-imports
// names this folder). Rust owns the connections (src-tauri/src/calendar/); this
// asks once, follows `calendar:status`, and relays four clicks — three of them
// per provider, so a second provider changes nothing here. A rejected command
// is a diagnostic, never UI: the status event is what the UI shows.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ShellDiagnostic } from "../services";

/** The release sentinel for this feature (AGENTS.md): ≥ 1 in index-*.js, 0 in the panel's and the card's chunks. */
export const CALENDAR_STATUS_COMMAND = "calendar_status_get";
export const CALENDAR_STATUS_EVENT = "calendar:status";

export type CalendarStatus = "unavailable" | "disconnected" | "connecting" | "connected" | "needsReconnect";
/** One provider's row. `provider` is Rust's id; `label` is what the UI shows. */
export interface ProviderView {
  provider: string; label: string; configured: boolean; status: CalendarStatus;
  account: string | null; reason: string | null; lastSyncAt: number | null; lastError: string | null;
}
export interface CalendarView { supported: boolean; promptEnabled: boolean; attachAttendees: boolean; providers: ProviderView[] }
export type CalendarSwitches = Pick<CalendarView, "promptEnabled" | "attachAttendees">;

export function useCalendar({ report }: { report: (d: ShellDiagnostic) => void }) {
  const [view, setView] = useState<CalendarView | null>(null);
  const viewRef = useRef<CalendarView | null>(null);
  const lastErrors = useRef<Record<string, string | null>>({});
  const reportRef = useRef(report);
  reportRef.current = report;
  const accept = (v: unknown) => {
    const next = v !== null && typeof v === "object" && Array.isArray((v as CalendarView).providers) ? (v as CalendarView) : null;
    // Each provider's new error goes to the log once; the row shows a plain line.
    for (const p of next?.providers ?? []) {
      if (p.lastError && p.lastError !== lastErrors.current[p.provider]) {
        reportRef.current({ type: "calendar_failed", data: { command: "calendar_sync", provider: p.provider, error: p.lastError } });
      }
      lastErrors.current[p.provider] = p.lastError;
    }
    viewRef.current = next;
    setView(next);
  };
  const run = useCallback((command: string, args?: Record<string, unknown>) => {
    invoke(command, args).catch((e: unknown) => reportRef.current({ type: "calendar_failed", data: { command, error: String(e) } }));
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let sawEvent = false; // an event is newer than any get answer still in flight
    void (async () => {
      const un = await listen<CalendarView>(CALENDAR_STATUS_EVENT, (e) => { sawEvent = true; accept(e.payload); });
      if (disposed) { un(); return; }
      unlisten = un;
      // After the listener exists: a status that changes between the two cannot be missed.
      invoke<CalendarView>(CALENDAR_STATUS_COMMAND).then((v) => { if (!disposed && !sawEvent) accept(v); })
        .catch((e: unknown) => reportRef.current({ type: "calendar_failed", data: { command: CALENDAR_STATUS_COMMAND, error: String(e) } }));
    })();
    return () => { disposed = true; unlisten?.(); };
  }, []);

  const update = useCallback((patch: Partial<CalendarSwitches>) => {
    const v = viewRef.current;
    if (!v) return;
    const next = { ...v, ...patch };
    accept(next);
    run("calendar_settings_set", { promptEnabled: next.promptEnabled, attachAttendees: next.attachAttendees });
  }, [run]);

  return {
    view,
    connect: useCallback((provider: string) => run("calendar_connect", { provider }), [run]),
    cancel: useCallback((provider: string) => run("calendar_cancel_connect", { provider }), [run]),
    disconnect: useCallback((provider: string) => run("calendar_disconnect", { provider }), [run]),
    update,
  };
}
