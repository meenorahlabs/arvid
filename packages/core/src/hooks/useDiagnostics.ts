// Subscribes to the shared EventStream and parses server telemetry frames into
// diagnostics panel state. Does NOT own an EventSource — accepts an injected
// EventStream (from useEventStream), following the same pattern as useCaptions.

import { useEffect, useRef, useState } from "react";
import type { EventStream } from "@arvid/core/hooks/useEventStream";
import type { StageState } from "@arvid/core/lib/diagnostics-format";

export interface DiagnosticsState {
  listeners: { byLang: Record<string, number>; total: number };
  hinterpreter: Record<string, boolean>;           // lang → connected
  stt: { state: StageState; changedAt: number | null };
  translate: Record<string, { state: StageState; changedAt: number | null }>;
}

function buildSeed(targetLanguages: string[]): DiagnosticsState {
  const byLang: Record<string, number> = {};
  const hinterpreter: Record<string, boolean> = {};
  const translate: Record<string, { state: StageState; changedAt: number | null }> = {};
  for (const lang of targetLanguages) {
    byLang[lang] = 0;
    hinterpreter[lang] = false;
    translate[lang] = { state: "ok", changedAt: null };
  }
  return {
    listeners: { byLang, total: 0 },
    hinterpreter,
    stt: { state: "ok", changedAt: null },
    translate,
  };
}

// Inject the stream + target languages (to seed every lang) + an optional
// clock for tests.
export function useDiagnostics(
  stream: EventStream,
  enabled: boolean,
  targetLanguages: string[],
  now?: () => number,
): DiagnosticsState {
  // Stable key so the effect doesn't re-fire when the array identity changes
  // every render (e.g. inline literal []).
  const langsKey = targetLanguages.join(",");

  // Keep a ref to the injected clock so the parse callback always sees the
  // latest value without needing to be in the effect deps.
  const nowRef = useRef(now ?? Date.now);
  nowRef.current = now ?? Date.now;

  const [state, setState] = useState<DiagnosticsState>(() =>
    buildSeed(targetLanguages),
  );

  useEffect(() => {
    // Rebuild seed from the current (possibly changed) lang set.
    const seed = buildSeed(langsKey.split(",").filter(Boolean));

    if (!enabled) {
      setState(seed);
      return;
    }

    const onCaption = (e: MessageEvent<string>) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object") return;
      const msg = parsed as { type?: string };
      const ts = nowRef.current();

      switch (msg.type) {
        case "listeners": {
          const f = msg as {
            type: "listeners";
            by_lang: Record<string, number>;
            total: number;
          };
          setState((prev) => ({
            ...prev,
            listeners: { byLang: { ...f.by_lang }, total: f.total },
          }));
          break;
        }

        case "hinterpreter": {
          const f = msg as {
            type: "hinterpreter";
            lang: string;
            connected: boolean;
          };
          setState((prev) => ({
            ...prev,
            hinterpreter: { ...prev.hinterpreter, [f.lang]: f.connected },
          }));
          break;
        }

        case "diagnostics_snapshot": {
          const f = msg as {
            type: "diagnostics_snapshot";
            listeners: { by_lang: Record<string, number>; total: number };
            hinterpreter: Record<string, true>;   // connected-only
            interpreter_health?: Record<string, string>;
          };

          const langs = langsKey.split(",").filter(Boolean);

          // Recompute hinterpreter for every target lang: present=true, absent=false.
          const newHinterpreter: Record<string, boolean> = {};
          for (const lang of langs) {
            newHinterpreter[lang] = f.hinterpreter[lang] === true;
          }

          // Recompute translate for every target lang.
          const health = f.interpreter_health ?? {};
          const newTranslate: Record<
            string,
            { state: StageState; changedAt: number | null }
          > = {};
          for (const lang of langs) {
            const rawState = health[lang];
            const newState: StageState =
              rawState === "degraded" ? "degraded" : "ok";
            newTranslate[lang] = {
              state: newState,
              changedAt: newState !== "ok" ? ts : null,
            };
          }

          setState((prev) => ({
            ...prev,
            listeners: {
              byLang: { ...f.listeners.by_lang },
              total: f.listeners.total,
            },
            hinterpreter: newHinterpreter,
            translate: newTranslate,
          }));
          break;
        }

        case "interpreter_degraded":
        case "interpreter_recovered": {
          const f = msg as {
            type: "interpreter_degraded" | "interpreter_recovered";
            lang: string;
          };
          const newState: StageState =
            f.type === "interpreter_degraded" ? "degraded" : "ok";
          setState((prev) => ({
            ...prev,
            translate: {
              ...prev.translate,
              [f.lang]: { state: newState, changedAt: ts },
            },
          }));
          break;
        }

        case "stt_degraded":
        case "stt_recovered": {
          const newState: StageState =
            msg.type === "stt_degraded" ? "degraded" : "ok";
          setState((prev) => ({
            ...prev,
            stt: { state: newState, changedAt: ts },
          }));
          break;
        }

        default:
          // All other frame types (transcript, translation, summary, etc.) ignored.
          break;
      }
    };

    const unsubscribe = stream.subscribe(onCaption);
    return unsubscribe;
    // langsKey is the stable join of targetLanguages — see note above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream, enabled, langsKey]);

  return state;
}
