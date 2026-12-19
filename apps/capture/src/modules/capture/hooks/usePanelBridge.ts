// apps/capture/src/modules/capture/hooks/usePanelBridge.ts
/** Main's half of the floating-panel wire (the panel's half is
 *  `modules/capture/panel/usePanelSnapshot.ts`). It owns nothing of the meeting: it
 *  projects App's live state into `panel:snapshot` events through the shared
 *  scheduler in `@/modules/capture/lib/panelBridge`, forwards the panel's `panel:stop` /
 *  `panel:note` / `panel:visual` / `panel:camera` / `panel:screenshot` / `panel:ask` /
 *  `panel:open-assist` / `panel:hide` back to App's own handlers, and shows/hides the window.
 *  A `panel:visual` is ANSWERED (`panel:visual-ack`): delivery
 *  to this webview is an eval Rust never reports on, so without the ack a
 *  photo that died on the way would be silent in the panel (panelBridge.ts,
 *  the panel:visual section). Every visual is traced here with its size —
 *  received or rejected, and the panel's own `panel:visual-report` — because
 *  whether the bridge carries a 13 MB photo is unmeasured until it does.
 *
 *  Keep every shape decision in panelBridge.ts — this file is wiring only. */
import { useEffect, useRef } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { OPEN_IN_ASSISTANT_EVENT, decodeOpenInAssistant, type AssistantKey } from "@/lib/assistantLink";
import {
  buildSnapshot,
  createSnapshotScheduler,
  decodePanelAsk,
  decodeVisual,
  readVisualReport,
  type PanelAsk,
  type PanelVisualAck,
  type SnapshotInputs,
  type SnapshotScheduler,
  type VisualSource,
} from "@/modules/capture/lib/panelBridge";

export interface PanelBridgeHandlers {
  onStop: () => void;
  onNote: (text: string) => void;
  /** The panel's camera button. MAIN opens ITS viewfinder — the panel never
   *  opens a camera, because acquiring one there permanently mutes the
   *  microphone main holds (MEE-226 Step 0, the mic finding). */
  onCamera: () => void;
  /** The panel's Screenshot button: MAIN calls Rust's screenshot_take with
   *  origin "panel". Nothing rides on the event. */
  onScreenshot: () => void;
  /** The panel's "All N images": MAIN opens its larger view. Nothing rides on
   *  the event; the panel reads no file. */
  onOpenImages: () => void;
  /** The Activity's `addImage`: false when it refused. Its verdict is the ack. */
  onVisual: (bytes: Uint8Array, mime: string, source: VisualSource) => string | false;
  /** An Arvid Help ask from the panel (MEE-236), already decoded to one of
   *  the two shapes — MAIN posts it to the server; the panel has no http. */
  onAsk: (ask: PanelAsk) => void;
  /** The panel's "Open in Arvid": MAIN navigates to the assist module. */
  onOpenAssist: () => void;
  /** The panel's Hide button: MAIN hides the panel and remembers it (usePanelHide). */
  onHide: () => void;
  /** The panel's "Open in…": the key of an assistant, read strictly; MAIN builds the message and asks Rust. */
  onOpenInAssistant: (app: AssistantKey) => void;
  /** The panel's Team / Private press (`panel:visibility`), read strictly: MAIN changes the running meeting. */
  onTeam?: (v: "team" | "private") => void;
  onTrace?: (type: string, data?: unknown) => void;
}

export function usePanelBridge(inputs: SnapshotInputs, handlers: PanelBridgeHandlers): void {
  // One id per main page load, so the panel can tell a reload from a reconnect.
  const originRef = useRef<string | null>(null);
  if (originRef.current === null) originRef.current = crypto.randomUUID();
  const origin = originRef.current;

  // Latest-value ref: App re-creates these callbacks every render, and putting
  // them in the effect's deps would tear down and re-register the listeners.
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const schedulerRef = useRef<SnapshotScheduler | null>(null);

  // Mount-once, and declared BEFORE the push effect below so the scheduler
  // exists by the time the first push runs.
  useEffect(() => {
    // Created here rather than in a useRef: main and the panel both render
    // under <React.StrictMode>, which in dev mounts → unmounts → remounts.
    // A scheduler created once and disposed in the cleanup would stay disposed
    // for the rest of the session, and the panel would never get a snapshot.
    const scheduler = createSnapshotScheduler({
      emit: (snap) => { void emitTo("panel", "panel:snapshot", snap).catch(() => {}); },
    });
    schedulerRef.current = scheduler;

    const trace = (data: Record<string, unknown>): void => {
      try { handlersRef.current.onTrace?.("panel_visual", data); } catch { /* never break the bridge */ }
    };
    const ack = (a: PanelVisualAck): void => { void emitTo("panel", "panel:visual-ack", a).catch(() => {}); };

    let disposed = false;
    let unlistens: Array<() => void> = [];
    void (async () => {
      const uns = await Promise.all([
        listen("panel:ready", () => scheduler.flush()),
        listen("panel:stop", () => handlersRef.current.onStop()),
        listen("panel:camera", () => handlersRef.current.onCamera()),
        listen("panel:screenshot", () => handlersRef.current.onScreenshot()),
        listen("panel:open-images", () => handlersRef.current.onOpenImages()),
        listen<unknown>("panel:note", (e) => {
          const p = e.payload as { text?: unknown } | null;
          if (p && typeof p.text === "string") handlersRef.current.onNote(p.text);
        }),
        listen<unknown>("panel:visual", (e) => {
          const t0 = Date.now();
          const d = decodeVisual(e.payload);
          if (!d.ok) {
            trace({ at: "rejected", reason: d.reason, id: d.id, size: d.size, wire: d.wire });
            if (d.id !== null) ack({ id: d.id, ok: false, reason: d.reason === "too_large" ? "too_large" : "malformed" });
            return;
          }
          const decodeMs = Date.now() - t0;
          // addImage cannot throw today; if it ever does, the panel must still
          // get its ack and the trace must say MAIN threw — a 10 s silence
          // here would be read as the bridge dropping a 13 MB payload.
          let accepted = false;
          let error: string | undefined;
          try {
            accepted = handlersRef.current.onVisual(d.bytes, d.mime, d.source) !== false;
          } catch (e) {
            // The class only, never the message — it could carry a path.
            error = e instanceof Error ? e.name : typeof e;
          }
          trace({ at: "received", id: d.id, source: d.source, mime: d.mime, bytes: d.bytes.byteLength, wire: d.wire, decodeMs, accepted, ...(error ? { error } : {}) });
          ack(accepted ? { id: d.id, ok: true } : { id: d.id, ok: false, reason: "refused" });
        }),
        listen<unknown>("panel:visual-report", (e) => {
          const r = readVisualReport(e.payload);
          if (r) trace({ at: "report", ...r });
        }),
        listen<unknown>("panel:ask", (e) => {
          const ask = decodePanelAsk(e.payload);
          if (ask) handlersRef.current.onAsk(ask);
        }),
        listen("panel:open-assist", () => handlersRef.current.onOpenAssist()),
        listen("panel:hide", () => handlersRef.current.onHide()),
        listen<unknown>("panel:visibility", (e) => {
          const v = (e.payload as { visibility?: unknown } | null)?.visibility;
          if (v === "team" || v === "private") handlersRef.current.onTeam?.(v);
        }),
        listen<unknown>(OPEN_IN_ASSISTANT_EVENT, (e) => {
          const app = decodeOpenInAssistant(e.payload);
          if (app) handlersRef.current.onOpenInAssistant(app);
        }),
      ]);
      if (disposed) { for (const un of uns) un(); return; }
      unlistens = uns;
      // Emit-on-mount: if main reloaded while the panel was already open, the
      // panel's `panel:ready` went to a page that no longer exists, so nothing
      // would ever ask for the first snapshot.
      scheduler.flush();
    })();

    return () => {
      disposed = true;
      for (const un of unlistens) un();
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, []);

  useEffect(() => {
    schedulerRef.current?.push(buildSnapshot(inputs, origin));
    // App passes an inline object literal, so `inputs` is a new identity every
    // render — depend on the fields, which are primitives or state-held objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputs.state, inputs.sawLive, inputs.captionsPhase, inputs.legStatus, inputs.degradedLegs,
    inputs.micMuted, inputs.dual, inputs.startedAt, inputs.name, inputs.folderSeed, inputs.eventId,
    inputs.source, inputs.history, inputs.notes, inputs.visuals, inputs.assistEnabled, inputs.assists, inputs.panelHideKey, inputs.assistants,
    inputs.assistantChosen, inputs.sheet, inputs.team]);

  // The panel starts hidden on the Rust side, so only a TRANSITION may move it.
  const shown = inputs.state !== "disconnected";
  const prevShownRef = useRef(shown);
  useEffect(() => {
    if (prevShownRef.current === shown) return;
    prevShownRef.current = shown;
    void invoke(shown ? "panel_show" : "panel_hide").catch(() => {});
  }, [shown]);
}
