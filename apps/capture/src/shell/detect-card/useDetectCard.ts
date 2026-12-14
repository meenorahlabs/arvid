// The card webview's whole state and wire (MEE-276): one payload in
// (`detect:show`, from Rust), five GLOBAL emits out (Rust `listen_any`s them —
// main is not involved, so the card works with main hidden or closed), and
// the 15 s timeout. Rust owns the authoritative hides (session ended,
// Arvid busy, a 30 s belt); this timer only says "nobody answered".
import { useCallback, useEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";

export type CardKind = "meeting" | "browser" | "other";
export type CardSource = "mic" | "calendar";
export type ConferenceKind = "meet" | "zoom" | "teams" | "webex" | "other";
export interface EventSummary { id: string; title: string; conference: ConferenceKind | null }
/** `source` and `event` are optional so an older Rust shape still renders as a mic card. */
export interface CardPayload { kind: CardKind; key: string; name: string; source?: CardSource; event?: EventSummary | null }

/** The spec's "disappears after ~15 s". */
export const CARD_TIMEOUT_MS = 15_000;

export interface DetectCardState {
  payload: CardPayload | null;
  start: () => void;
  notNow: () => void;
  mute: () => void;
}

export function useDetectCard(): DetectCardState {
  const [payload, setPayload] = useState<CardPayload | null>(null);
  const payloadRef = useRef<CardPayload | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => { if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; } };
  /** Drop the card's state; tell Rust, naming the app this card was about —
   *  Rust acts only if that card is the one on screen. No card, no emit. */
  const close = useCallback((event: string, extra?: Record<string, unknown>) => {
    const p = payloadRef.current;
    clearTimer();
    payloadRef.current = null;
    setPayload(null);
    if (p) void emit(event, { key: p.key, ...(p.event ? { eventId: p.event.id } : {}), ...extra }).catch(() => {});
  }, []);
  /** Rust took the window down (the app let go, Arvid got busy, Settings
   *  switched it off): drop the state, tell nobody. */
  const drop = useCallback(() => {
    clearTimer();
    payloadRef.current = null;
    setPayload(null);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlistens: Array<() => void> = [];
    void (async () => {
      const uns = await Promise.all([
        listen<CardPayload>("detect:show", (e) => {
          payloadRef.current = e.payload;
          setPayload(e.payload);
          clearTimer();
          timer.current = setTimeout(() => close("detect:closed"), CARD_TIMEOUT_MS);
        }),
        listen("detect:hide", drop),
      ]);
      if (disposed) { for (const un of uns) un(); return; }
      unlistens = uns;
      // Only now: Rust delivers a pending prompt the moment it hears this, and
      // a `detect:show` that lands before the listener exists is a card never shown.
      void emit("detect:ready").catch(() => {});
    })();
    return () => { disposed = true; for (const un of unlistens) un(); clearTimer(); };
  }, [close, drop]);

  return {
    payload,
    start: useCallback(() => close("detect:start"), [close]),
    notNow: useCallback(() => close("detect:not-now"), [close]),
    // A calendar card has no ⋯ and Rust refuses its key; this is the webview's half.
    mute: useCallback(() => {
      if (payloadRef.current?.source === "calendar") return;
      close("detect:mute", { name: payloadRef.current?.name });
    }, [close]),
  };
}
