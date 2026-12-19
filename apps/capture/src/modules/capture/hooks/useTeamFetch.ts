// When the window asks Rust to fetch the team's meetings (`team_fetch`): once at start, every five minutes while team
// storage is connected or its connection is lost, and after a take back (sharing.ts). Rust does the fetching and
// writes the one log line; this file only says when. One call at a time: a trigger that arrives meanwhile is
// remembered once (the latest) and made when the call settles. A refused call changes nothing.
import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TeamLook } from "@/lib/teamView";

export const TEAM_FETCH_EVERY_MS = 5 * 60 * 1000;

type Why = "start" | "timer";

export function useTeamFetch(view: TeamLook | null): { atStart(): void } {
  const busyRef = useRef(false);
  const pendingRef = useRef<Why | null>(null);

  const ask = useCallback((why: Why) => {
    if (busyRef.current) { pendingRef.current = why; return; }
    busyRef.current = true;
    void (async () => {
      try {
        await invoke("team_fetch", { why });
      } catch { /* a refused call stops nothing */ } finally {
        busyRef.current = false;
        const next = pendingRef.current;
        pendingRef.current = null;
        if (next) ask(next);
      }
    })();
  }, []);

  const running = view?.state === "connected" || view?.state === "lost";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => ask("timer"), TEAM_FETCH_EVERY_MS);
    return () => clearInterval(timer);
  }, [running, ask]);

  const atStart = useCallback(() => ask("start"), [ask]);
  return { atStart };
}
