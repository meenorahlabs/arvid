// Owns ONE EventSource and fans the named `caption` channel out to multiple
// subscribers (useCaptions + useDiagnostics), so the app holds a single
// connection regardless of how many consumers parse it.

import { useEffect, useMemo, useRef, useState } from "react";

export type CaptionHandler = (e: MessageEvent<string>) => void;

// Backoff for re-opening a stream the browser refuses to retry (see onerror).
// Starts fast because the common cause is a startup race that resolves in about
// a second; caps low because the stream replays from seq 0 on attach, so a
// re-open is cheap and losing captions is not.
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 15_000;
// Retries are BOUNDED because a 204 is ambiguous: it means "not registered yet"
// during the broadcast-start race (retry is right) and "this event is over"
// once a meeting has ended (retry is wrong), and the client cannot tell which.
// Unbounded, a finished session re-opens the dead stream forever and wakes the
// gateway every time — observed in dev 2026-08-05, ~22s apart indefinitely.
// The race resolves in a second or two, so ~30s of trying is ample. Counted
// CONSECUTIVELY and cleared by a successful open, so a mid-session drop gets a
// fresh budget instead of inheriting failures from an earlier outage.
const MAX_CONSECUTIVE_RETRIES = 5;

export interface EventStream {
  subscribe: (handler: CaptionHandler) => () => void;
  connected: boolean;
}

export function useEventStream(
  sseUrl: string | null,
  enabled: boolean,
  onTrace?: (type: string, data?: unknown) => void,
): EventStream {
  const handlersRef = useRef<Set<CaptionHandler>>(new Set());
  const [connected, setConnected] = useState(false);

  // Held in a ref so the effect below does not re-run when the sink identity
  // changes, and so a throwing sink can never break the caption stream.
  const onTraceRef = useRef(onTrace);
  onTraceRef.current = onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break captions */ }
  };

  useEffect(() => {
    if (!enabled || !sseUrl) {
      setConnected(false);
      return;
    }
    let cancelled = false;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    // Session-total retry count for THIS effect's lifetime (one sseUrl — one
    // live event). NEVER reset by a good open, unlike `attempt`. A flapping
    // stream (open, drop, open, drop, ...) resets `attempt` to 0 on every good
    // open, so gating on it alone reprints an unbounded open/reopen pair every
    // cycle — measured at 60 lines over 60 flap cycles, all `afterAttempts: 1`
    // (MEE-124 final review, finding 2a). Mirrors the them-side/you-side gate
    // shape: trace the first few, then every 50th.
    let total = 0;
    const shouldTrace = () => total <= 5 || total % 50 === 0;

    const onCaption = (e: MessageEvent<string>) => {
      for (const h of Array.from(handlersRef.current)) h(e);
    };

    const open = () => {
      if (cancelled) return;
      const src = new EventSource(sseUrl);
      es = src;
      src.addEventListener("caption", onCaption as EventListener);
      src.onopen = () => {
        if (shouldTrace()) {
          if (attempt > 0) trace("captions", { at: "reopen", afterAttempts: attempt });
          else trace("captions", { at: "open" });
        }
        attempt = 0;                       // a good connection clears the backoff
        setConnected(true);
      };
      src.onerror = () => {
        setConnected(false);
        // readyState CLOSED (2) means the browser has given up for good and will
        // NOT retry on its own — the 204 case. Any other state is EventSource's
        // own reconnect already in flight; opening a second one there would give
        // us two live streams delivering duplicate captions.
        if (src.readyState !== 2) return;
        src.removeEventListener("caption", onCaption as EventListener);
        src.close();
        if (cancelled) return;
        if (attempt >= MAX_CONSECUTIVE_RETRIES) {
          // Terminal — happens once, never gated, same as the them/you sides'
          // own terminal lines. `total`, not `attempt`: `attempt` is pinned at
          // MAX_CONSECUTIVE_RETRIES by construction (the guard trips exactly
          // there, before the increment below ever runs), so it was always
          // the same constant and said nothing about how long this had been
          // going on. `total` actually varies (MEE-124 final review, small
          // item A).
          trace("captions", { at: "gave_up", attempts: total });
          return;
        }
        const delay = Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
        attempt += 1;
        total += 1;
        timer = setTimeout(open, delay);
      };
    };

    open();

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      if (es) {
        es.removeEventListener("caption", onCaption as EventListener);
        es.close();
      }
      setConnected(false);
    };
  }, [sseUrl, enabled]);

  const subscribeRef = useRef((handler: CaptionHandler) => {
    handlersRef.current.add(handler);
    return () => {
      handlersRef.current.delete(handler);
    };
  });

  // Return a referentially-stable object: identity changes ONLY when `connected`
  // changes, not on every render. Consumers (useCaptions/useDiagnostics) depend on
  // the whole stream object in their effect deps; a new object each render would
  // re-run those effects every render and (via their setState) cause an infinite
  // render loop ("Maximum update depth exceeded").
  return useMemo(
    () => ({ subscribe: subscribeRef.current, connected }),
    [connected],
  );
}
