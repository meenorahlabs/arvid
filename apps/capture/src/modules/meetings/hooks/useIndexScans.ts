// The scans of the open Meetings screen: one when it opens, one when the window regains focus, one every
// SCAN_INTERVAL_MS while the page is not hidden. A scan is asked for only when none is running and the screen is not
// paused; a trigger that finds one running is dropped, never queued. After the screen goes nothing is asked and a late
// answer calls nothing. While `enabled` is false none of this is set up; when it turns true the screen starts as at opening.
// `scanNow()` is the one asked for: it resolves after a scan that STARTED after the call (a running one is waited
// for first), and asks again, every BUSY_WAIT_MS and at most BUSY_RETRIES times, while the helper answers `busy`.
import { useCallback, useEffect, useRef, useState } from "react";
import type { IndexClient } from "../lib/client";
import type { IndexError, ScanResult } from "../lib/types";

export const SCAN_INTERVAL_MS = 15_000;
export const BUSY_WAIT_MS = 500;
export const BUSY_RETRIES = 20;

export type ScanAnswer = { ok: true; result: ScanResult } | { ok: false; error: IndexError };

export function useIndexScans({ client, paused, enabled, onAnswer }: { client: IndexClient; paused: boolean; enabled: boolean; onAnswer: (a: ScanAnswer) => void }): { scanning: boolean; scanNow: () => Promise<void> } {
  const [scanning, setScanning] = useState(false);
  const clientRef = useRef(client);
  const pausedRef = useRef(paused);
  const answerRef = useRef(onAnswer);
  const scanNowRef = useRef<() => Promise<void>>(async () => {});
  clientRef.current = client;
  pausedRef.current = paused;
  answerRef.current = onAnswer;

  useEffect(() => {
    scanNowRef.current = async () => {};
    if (!enabled) {
      setScanning(false);
      return;
    }
    let alive = true;
    let running: Promise<ScanAnswer> | null = null;
    const sleepers = new Set<() => void>();
    const start = (): Promise<ScanAnswer> | null => {
      if (!alive || running || pausedRef.current) return null;
      setScanning(true);
      const p: Promise<ScanAnswer> = clientRef.current.scan().then(
        (result): ScanAnswer => ({ ok: true, result }),
        (e): ScanAnswer => ({ ok: false, error: e as IndexError }),
      ).then((a) => {
        running = null;
        if (!alive) return a;
        setScanning(false);
        answerRef.current(a);
        return a;
      });
      running = p;
      return p;
    };
    const ask = () => { void start(); };
    const sleep = () => new Promise<void>((resolve) => {
      const wake = () => { clearTimeout(timer); sleepers.delete(wake); resolve(); };
      const timer = setTimeout(wake, BUSY_WAIT_MS);
      sleepers.add(wake);
    });
    scanNowRef.current = async () => {
      for (let again = 0; again <= BUSY_RETRIES; again += 1) {
        while (running && alive) await running;
        if (!alive) return;
        const own = start();
        if (own) {
          const a = await own;
          if (a.ok || a.error.message !== "busy") return;
        }
        if (again < BUSY_RETRIES) await sleep();
      }
    };
    ask();
    window.addEventListener("focus", ask);
    const id = setInterval(() => {
      if (document.visibilityState !== "hidden") ask();
    }, SCAN_INTERVAL_MS);
    return () => {
      alive = false;
      scanNowRef.current = async () => {};
      clearInterval(id);
      window.removeEventListener("focus", ask);
      for (const wake of [...sleepers]) wake();
    };
  }, [enabled]);

  const scanNow = useCallback(() => scanNowRef.current(), []);
  return { scanning, scanNow };
}
