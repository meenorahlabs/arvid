// The in-app update (webview side), shared body. Imported by useUpdate.ts (the
// closed hook) and useUpdate.open.ts (the open twin), which decide `enabled`
// and the gateway values they pass in. This hook checks a few seconds after
// `enabled` turns true, then every four hours, and relays the Update click to
// Rust (src-tauri/src/shell.rs: `check_update`, `apply_update`). Like
// useUpdate.ts it is reachable only from Shell.tsx, never from the panel.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ShellDiagnostic } from "../services";

/** Rust command names and the progress event (src-tauri/src/shell.rs). String
 *  literals, so they survive minification: `apply_update` is this release's
 *  bundle-grep sentinel (AGENTS.md) — ≥ 1 in dist/assets/index-*.js, 0 in
 *  every chunk panel.html loads. */
export const CHECK_UPDATE_COMMAND = "check_update";
export const APPLY_UPDATE_COMMAND = "apply_update";
export const UPDATE_PROGRESS_EVENT = "update:progress";

/** The first check waits for the app to settle — the check is a network call
 *  on the gateway, and launch is when the meeting module is opening its own. */
export const FIRST_CHECK_DELAY_MS = 5_000;
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1_000;

export interface UpdateInfo {
  version: string;
  notes: string | null;
}

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export type UpdateState =
  | { phase: "none" }
  | { phase: "available"; version: string; notes: string | null }
  | { phase: "applying"; version: string; notes: string | null; downloaded: number; total: number | null }
  | { phase: "failed"; version: string; notes: string | null; reason: "not_writable" | "other" };

const NONE: UpdateState = { phase: "none" };

export function useUpdateWith({
  baseUrl,
  token,
  report,
  enabled,
}: {
  /** The gateway URL the shell uses for everything else (Settings). */
  baseUrl: string;
  /** The customer token. Sent as a bearer; the gateway decides what to serve. */
  token: string;
  report: (diagnostic: ShellDiagnostic) => void;
  /** Whether the periodic check runs: the full build waits for a gateway URL and
   *  a token; the open build always asks and lets Rust pick the feed. */
  enabled: boolean;
}): { state: UpdateState; apply: () => void } {
  const [state, setState] = useState<UpdateState>(NONE);

  // The periodic check. Keyed on the two inputs: a token typed into Settings
  // after launch starts the clock again from the delay. Timers are cleared on
  // cleanup, so StrictMode's mount → unmount → remount schedules one check.
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    const check = () => {
      invoke<UpdateInfo | null>(CHECK_UPDATE_COMMAND, { baseUrl, token })
        .then((info) => {
          if (disposed) return;
          setState((prev) => {
            // A download in flight is not interrupted by the clock.
            if (prev.phase === "applying") return prev;
            return info ? { phase: "available", version: info.version, notes: info.notes ?? null } : NONE;
          });
        })
        .catch((e: unknown) => {
          if (disposed) return;
          report({ type: "check_update_failed", data: { error: String(e) } });
        });
    };
    const first = setTimeout(check, FIRST_CHECK_DELAY_MS);
    const every = setInterval(check, CHECK_INTERVAL_MS);
    return () => {
      disposed = true;
      clearTimeout(first);
      clearInterval(every);
    };
  }, [enabled, baseUrl, token, report]);

  // Progress, for the line beside the button. Subscribed for the hook's
  // lifetime — one listener, no race with the click.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<UpdateProgress>(UPDATE_PROGRESS_EVENT, (event) => {
      setState((prev) =>
        prev.phase === "applying"
          ? { ...prev, downloaded: event.payload.downloaded, total: event.payload.total ?? null }
          : prev,
      );
    }).then((un) => {
      if (disposed) un();
      else unlisten = un;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // The current state, readable at click time WITHOUT a state updater: the
  // app mounts in StrictMode (main.tsx), which double-invokes updaters in
  // development, so nothing with a side effect — the report below, a read
  // that decides anything — may live inside one. Same shape as Shell.tsx's
  // anyBusyRef.
  const stateRef = useRef(state);
  stateRef.current = state;

  const apply = useCallback(() => {
    const current = stateRef.current;
    if (current.phase !== "available" && current.phase !== "failed") return;
    const { version, notes } = current;
    setState((prev) =>
      prev.phase === "available" || prev.phase === "failed"
        ? { phase: "applying", version, notes, downloaded: 0, total: null }
        : prev,
    );
    invoke(APPLY_UPDATE_COMMAND, { baseUrl, token }).catch((e: unknown) => {
      const error = String(e);
      // Decided here, from the error, before any setState — the updater
      // below is pure and may run twice.
      let next: UpdateState;
      if (error === "busy") {
        // Rust refused because a capture is live: back to the offer, which
        // the busy prop keeps disabled until the meeting ends.
        next = { phase: "available", version, notes };
      } else if (error === "not_writable") {
        next = { phase: "failed", version, notes, reason: "not_writable" };
      } else {
        report({ type: "apply_update_failed", data: { version, notes, error } });
        next = { phase: "failed", version, notes, reason: "other" };
      }
      setState((prev) => (prev.phase === "applying" ? next : prev));
    });
  }, [baseUrl, token, report]);

  return { state, apply };
}
