// apps/capture/src/modules/capture/panel/usePanelSnapshot.ts
/** The panel webview's whole state: what main last told it, how long ago that
 *  was, and the six things it may ask main to do (stop, note, photo, camera,
 *  an Arvid Help ask, open Help). It owns no pipeline — main
 *  emits `panel:snapshot`, the panel derives elapsed time and staleness locally
 *  so the clock keeps ticking between snapshots (see lib/panelBridge).
 *
 *  `sendVisual` is the one request that is ANSWERED. A stop or a note is a
 *  few bytes; a photo is megabytes over a bridge that has never carried more
 *  than a sentence, and main's receipt of it is an eval Rust does not report
 *  on — so every photo waits for main's `panel:visual-ack`, and the send
 *  resolves with what happened (never rejects) so the tab can say it. The
 *  panel cannot write the trace (no fs); it sends its measurement of each
 *  send to main as `panel:visual-report`, which main traces. */

import { useCallback, useEffect, useRef, useState } from "react";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import {
  PANEL_VISUAL_MAX_BYTES,
  REPORT_ERROR_MAX,
  VISUAL_ACK_TIMEOUT_MS,
  VISUAL_LATE_ACKS_MAX,
  elapsedSeconds as elapsedSince,
  encodeVisual,
  isStale,
  type PanelAsk,
  type PanelSnapshot,
  type PanelVisualAck,
  type PanelVisualReport,
  type VisualSendOutcome,
  type VisualSource,
} from "@/modules/capture/lib/panelBridge";
import { OPEN_IN_ASSISTANT_EVENT, type AssistantKey } from "@/lib/assistantLink";

export interface PanelSnapshotState {
  /** null until main's first snapshot arrives. */
  snapshot: PanelSnapshot | null;
  /** false before any snapshot: a fresh panel is waiting, not lost. */
  stale: boolean;
  elapsedSeconds: number;
  sendStop: () => void;
  sendNote: (text: string) => void;
  /** Asks MAIN to open its viewfinder. The panel never acquires a camera
   *  itself — doing so permanently mutes the mic main holds. */
  sendCamera: () => void;
  /** Asks MAIN to take a screenshot (Rust hides the panel for it). */
  sendScreenshot: () => void;
  /** Asks MAIN to open its larger view of every image; nothing rides on it. */
  sendOpenImages: () => void;
  /** An Arvid Help ask to main, which forwards it to the server: a span of two
   *  tap clocks, or a typed question. The panel never touches audio. */
  sendAsk: (ask: PanelAsk) => void;
  /** Asks MAIN to open Arvid Help in its window — the answer lives there. */
  sendOpenAssist: () => void;
  /** Asks MAIN to hide this panel (main holds the fact; Rust takes it off the screen). */
  sendHide: () => void;
  /** Asks MAIN to open the meeting in one assistant: the key only, main builds the message. */
  sendOpenInAssistant: (app: AssistantKey) => void;
  /** Asks MAIN to make the running meeting Team or Private; only while main's last snapshot showed the choice. */
  pickTeam: (v: "team" | "private") => void;
  /** A photo to main, the ORIGINAL bytes. Resolves with the outcome once
   *  main acks, or after VISUAL_ACK_TIMEOUT_MS without one; never rejects. */
  sendVisual: (bytes: Uint8Array, mime: string, source: VisualSource) => Promise<VisualSendOutcome>;
  /** Straight to Rust (global emit, `listen_any`), not to main — so they still
   *  work when main is unreachable, which is when they are most needed. */
  showMain: () => void;
  moveDisplay: () => void;
  /** The panel asking for the keyboard, also global and with no payload; main
   *  is not involved. On Windows Rust makes the non-activating panel
   *  activatable and focuses it so a field can be typed into; on macOS nobody
   *  listens and nothing happens. */
  takeKeyboard: () => void;
}

/** What the panel measured about one send — the report's fields minus the outcome. */
type SendFacts = Pick<PanelVisualReport, "id" | "size" | "wire" | "encodeMs" | "emitMs">;
interface PendingSend extends SendFacts {
  sentAt: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (outcome: VisualSendOutcome) => void;
}

function report(r: PanelVisualReport): void {
  void emitTo("main", "panel:visual-report", r).catch(() => {});
}

export function usePanelSnapshot(): PanelSnapshotState {
  const [snapshot, setSnapshot] = useState<PanelSnapshot | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const lastReceivedAt = useRef<number | null>(null);
  // Whether the last snapshot carried a Team / Private choice: the panel asks main to change it only then.
  const shownTeam = useRef(false);
  // Sends awaiting main's ack, by id; and the last VISUAL_LATE_ACKS_MAX that
  // timed out, so an ack that arrives after the deadline is still on record
  // (`acked_late`). Insertion-ordered, so the oldest is the first key.
  const pendingRef = useRef(new Map<string, PendingSend>());
  const lateRef = useRef(new Map<string, SendFacts & { sentAt: number }>());

  // Mount-once. `disposed` covers the window where the panel closes while the
  // listen promises are still in flight — same shape as App's menu listener.
  useEffect(() => {
    let unlistens: Array<() => void> = [];
    let disposed = false;
    void (async () => {
      const uns = await Promise.all([
        listen<PanelSnapshot>("panel:snapshot", (event) => {
          const payload: unknown = event.payload;
          if (!payload || typeof payload !== "object") return;
          if ((payload as PanelSnapshot).v !== 1) return;
          lastReceivedAt.current = Date.now();
          const team = (payload as PanelSnapshot).team;
          shownTeam.current = team === "team" || team === "private";
          setSnapshot(payload as PanelSnapshot);
          setNow(Date.now());
        }),
        listen<unknown>("panel:visual-ack", (event) => {
          const a = event.payload as Partial<PanelVisualAck> | null;
          if (!a || typeof a.id !== "string" || typeof a.ok !== "boolean") return;
          const pending = pendingRef.current.get(a.id);
          if (pending) {
            clearTimeout(pending.timer);
            pendingRef.current.delete(a.id);
            const { sentAt, timer: _t, resolve, ...facts } = pending;
            report({ ...facts, outcome: a.ok ? "acked" : "refused", roundTripMs: Date.now() - sentAt });
            resolve(a.ok ? "ok" : "refused");
            return;
          }
          const late = lateRef.current.get(a.id);
          if (late) {
            lateRef.current.delete(a.id);
            const { sentAt, ...facts } = late;
            report({ ...facts, outcome: "acked_late", roundTripMs: Date.now() - sentAt });
          }
        }),
      ]);
      if (disposed) { for (const un of uns) un(); return; }
      unlistens = uns;
      // Only now: main answers `panel:ready` immediately, and a reply that
      // lands before the listener exists is a snapshot lost.
      void emitTo("main", "panel:ready").catch(() => {});
    })();
    return () => {
      disposed = true;
      for (const un of unlistens) un();
      // A send still waiting when the panel goes has nobody left to tell.
      for (const p of pendingRef.current.values()) clearTimeout(p.timer);
      pendingRef.current.clear();
      lateRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const sendStop = useCallback(() => {
    void emitTo("main", "panel:stop").catch(() => {});
  }, []);

  const sendCamera = useCallback(() => {
    void emitTo("main", "panel:camera").catch(() => {});
  }, []);

  const sendScreenshot = useCallback(() => {
    void emitTo("main", "panel:screenshot").catch(() => {});
  }, []);

  const sendHide = useCallback(() => {
    void emitTo("main", "panel:hide").catch(() => {});
  }, []);

  const sendOpenInAssistant = useCallback((app: AssistantKey) => {
    void emitTo("main", OPEN_IN_ASSISTANT_EVENT, { app }).catch(() => {});
  }, []);

  const pickTeam = useCallback((v: "team" | "private") => {
    if (!shownTeam.current || (v !== "team" && v !== "private")) return;
    void emitTo("main", "panel:visibility", { visibility: v }).catch(() => {});
  }, []);

  const sendOpenImages = useCallback(() => {
    void emitTo("main", "panel:open-images").catch(() => {});
  }, []);

  const sendNote = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    void emitTo("main", "panel:note", { text: trimmed }).catch(() => {});
  }, []);

  const sendAsk = useCallback((ask: PanelAsk) => {
    void emitTo("main", "panel:ask", ask).catch(() => {});
  }, []);

  const sendOpenAssist = useCallback(() => {
    void emitTo("main", "panel:open-assist").catch(() => {});
  }, []);

  const sendVisual = useCallback(async (bytes: Uint8Array, mime: string, source: VisualSource): Promise<VisualSendOutcome> => {
    const id = crypto.randomUUID();
    const size = bytes.byteLength;
    // The one size gate, here, so every refusal reaches the trace with its number.
    if (size > PANEL_VISUAL_MAX_BYTES) {
      report({ id, size, wire: 0, encodeMs: 0, emitMs: 0, outcome: "too_large" });
      return "tooLarge";
    }
    const t0 = Date.now();
    const payload = encodeVisual({ id, bytes, mime, source });
    const encodeMs = Date.now() - t0;
    const facts: SendFacts = { id, size, wire: payload.data.length, encodeMs, emitMs: 0 };
    const sentAt = Date.now();
    try {
      await emitTo("main", "panel:visual", payload);
    } catch (e) {
      // Rust refused the payload — the one failure the send side can see.
      report({ ...facts, emitMs: Date.now() - sentAt, outcome: "emit_failed", error: String(e).slice(0, REPORT_ERROR_MAX) });
      return "emitFailed";
    }
    facts.emitMs = Date.now() - sentAt;
    return new Promise<VisualSendOutcome>((resolve) => {
      const timer = setTimeout(() => {
        if (!pendingRef.current.delete(id)) return;
        while (lateRef.current.size >= VISUAL_LATE_ACKS_MAX) {
          lateRef.current.delete(lateRef.current.keys().next().value as string);
        }
        lateRef.current.set(id, { ...facts, sentAt });
        report({ ...facts, outcome: "no_ack", roundTripMs: Date.now() - sentAt });
        resolve("noAck");
      }, VISUAL_ACK_TIMEOUT_MS);
      pendingRef.current.set(id, { ...facts, sentAt, timer, resolve });
    });
  }, []);

  const showMain = useCallback(() => {
    void emit("panel:show-main").catch(() => {});
  }, []);

  const moveDisplay = useCallback(() => {
    void emit("panel:move-display").catch(() => {});
  }, []);

  const takeKeyboard = useCallback(() => {
    void emit("panel:keyboard").catch(() => {});
  }, []);

  return {
    snapshot,
    stale: lastReceivedAt.current !== null && isStale(lastReceivedAt.current, now),
    elapsedSeconds: elapsedSince(snapshot?.startedAt ?? null, now),
    sendStop,
    sendNote,
    sendCamera,
    sendScreenshot,
    sendOpenImages,
    sendAsk,
    sendOpenAssist,
    sendHide,
    sendOpenInAssistant,
    pickTeam,
    sendVisual,
    showMain,
    moveDisplay,
    takeKeyboard,
  };
}
