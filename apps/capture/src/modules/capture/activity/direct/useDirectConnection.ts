// The open build's meeting connection: the relay hook's shape, answered by the
// transcriber that runs in the app (the Rust `ai_live_*` commands) instead of
// a server relay.
//
//   Start  listen for `ai:live`, then `ai_live_start`. The hook stays
//          `connecting` until that returns, which can take over a minute (a
//          token refresh, the dial and the setup, with a retry): it never sets
//          `disconnected` and no end-of-meeting clock starts before then. A
//          refusal ("Sign in again in Settings to use AI") fails the Start
//          before any audio is recorded. Only then the microphone and the
//          meeting's sound are opened, and the state goes `live`.
//   Audio  100 ms parcels of 16 kHz sound, one awaited `ai_live_audio` call at
//          a time (audioGraph.ts).
//   Stop   the audio is stopped at once. The state and the nodes stay as
//          they are through the transcriber's flush
//          (2.6 s at most), so the last words reach transcript.txt; then it is
//          `disconnected` and the summary tail runs: 15.25 s at the worst,
//          under the session's 20 s rollup (stopTail.ts).
//
// Nothing is traced that is a word of the meeting, a reason or an error text.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { classifyStartError, startErrorMessage, type ConnectionState } from "@arvid/core/lib/relay-events";
import { MIC_MUTE_IDLE, type MicMuteState } from "@arvid/core/lib/mic-mute";
import { buildAudioGraph, createParcelSender, type AudioGraph, type AudioGraphOptions } from "./audioGraph";
import { asLiveEvent, sessionBus, type Leg, type LocalBus } from "./localBus";
import { LIVE_STOP_CAP_MS, race, runStopTail } from "./stopTail";

export { SUMMARY_CAP_MS, LIVE_STOP_CAP_MS, SENDER_DRAIN_CAP_MS, EVENT_SETTLE_MS, SUMMARY_WRITE_GAP_MS } from "./stopTail";

const LIVE_EVENT = "ai:live";

export interface DirectDeps {
  invoke: (cmd: string, args?: unknown, opts?: { headers?: Record<string, string> }) => Promise<unknown>;
  listen: (event: string, handler: (e: { payload: unknown }) => void) => Promise<() => void>;
  audio: (o: AudioGraphOptions) => Promise<AudioGraph>;
  bus: LocalBus;
  now: () => number;
}

const DEFAULT_DEPS: DirectDeps = {
  invoke: tauriInvoke as DirectDeps["invoke"],
  listen: tauriListen as DirectDeps["listen"],
  audio: buildAudioGraph,
  bus: sessionBus,
  now: () => Date.now(),
};

/** What the session passes to Start. The gateway fields are accepted and unused. */
export interface DirectStartOptions {
  baseUrl?: string;
  customerToken?: string;
  eventName?: string;
  sourceLang?: string;
  sourceLanguages?: { you?: string; them?: string };
  targetLanguages?: string[];
  pipeline?: "broadcast" | "meeting";
  audioSource: { kind: "meeting"; deviceId: string; includeMic: boolean };
  allowDual?: boolean;
}

export interface DirectConnectionOptions {
  onTrace?: (type: string, data?: unknown) => void;
}

/** `live` stays the state through the Stop's flush; `stopping` is the hook's own word for it. */
type Phase = "disconnected" | "connecting" | "live" | "stopping";

export function useDirectConnection(opts: DirectConnectionOptions = {}, deps: DirectDeps = DEFAULT_DEPS) {
  const onTraceRef = useRef(opts.onTrace);
  onTraceRef.current = opts.onTrace;
  const trace = (type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break capture */ }
  };
  const depsRef = useRef(deps);
  depsRef.current = deps;

  const [state, setState] = useState<ConnectionState>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [audioNode, setAudioNode] = useState<AudioWorkletNode | null>(null);
  const [themNode, setThemNode] = useState<AudioWorkletNode | null>(null);
  const [eventId, setEventId] = useState<string | null>(null);
  const [legStatus, setLegStatus] = useState<{ you: boolean | null; them: boolean | null }>({ you: null, them: null });
  const [micMute, setMicMute] = useState<MicMuteState>(MIC_MUTE_IDLE);

  const phaseRef = useRef<Phase>("disconnected");
  const cancelRef = useRef(false);
  const runRef = useRef<{
    graph: AudioGraph; sender: ReturnType<typeof createParcelSender>; unlisten: () => void; lang: string;
  } | null>(null);
  // The reason each degraded side gave last; the warning shows the newest.
  const reasonsRef = useRef<Partial<Record<Leg, string>>>({});

  const setLeg = (leg: Leg, up: boolean) =>
    setLegStatus((prev) => (prev[leg] === up ? prev : { ...prev, [leg]: up }));

  const onLive = (payload: unknown) => {
    const ev = asLiveEvent(payload);
    if (!ev) return;
    depsRef.current.bus.push(ev);
    switch (ev.kind) {
      case "interim":
      case "final":
        setLeg(ev.leg, true);
        break;
      case "degraded":
        reasonsRef.current[ev.leg] = ev.text;
        setLeg(ev.leg, false);
        setWarning(ev.text);
        break;
      case "recovered": {
        delete reasonsRef.current[ev.leg];
        setLeg(ev.leg, true);
        const left = Object.values(reasonsRef.current);
        setWarning(left.length > 0 ? left[left.length - 1] : null);
        break;
      }
      case "closed":
        setLeg(ev.leg, false);
        break;
    }
  };

  const toDisconnected = () => {
    phaseRef.current = "disconnected";
    setState("disconnected");
  };

  /** A Start that did not get as far as `live`: the transcriber, if it is up, is stopped. */
  const abandon = async (unlisten: () => void, stopTranscriber: boolean) => {
    if (stopTranscriber) {
      const r = await race(depsRef.current.invoke("ai_live_stop"), LIVE_STOP_CAP_MS);
      if (r.kind !== "ok") trace("startup_step", { step: "ai_live_stop", at: "error" });
    }
    unlisten();
    toDisconnected();
  };

  const start = useCallback(async (o: DirectStartOptions): Promise<void> => {
    if (phaseRef.current !== "disconnected") return;
    phaseRef.current = "connecting";
    cancelRef.current = false;
    setState("connecting");
    setError(null);
    setWarning(null);
    setEventId(null);
    setLegStatus({ you: null, them: null });
    setMicMute(MIC_MUTE_IDLE);
    reasonsRef.current = {};
    const d = depsRef.current;

    const dual = o.allowDual === true && o.audioSource.kind === "meeting";
    const lang = o.sourceLang ?? "en";
    const legs = dual
      ? [{ leg: "you", lang: o.sourceLanguages?.you ?? lang }, { leg: "them", lang: o.sourceLanguages?.them ?? lang }]
      : [{ leg: "you", lang }];
    // A new meeting: the bus moves on, and an earlier meeting's tail ends silently.
    d.bus.reset(dual);

    let unlisten: () => void = () => {};
    try {
      trace("startup_step", { step: "ai_live_start", at: "enter" });
      // Listen first, so no event of the first second is missed.
      unlisten = await d.listen(LIVE_EVENT, (e) => onLive(e.payload));
      // A Cancel pressed while that was awaited: the sockets are never asked for.
      if (cancelRef.current) { await abandon(unlisten, false); return; }
      await d.invoke("ai_live_start", { req: { legs } });
      trace("startup_step", { step: "ai_live_start", at: "ok" });
    } catch (e) {
      trace("startup_step", { step: "ai_live_start", at: "error", ...classifyStartError(e, "ai_live_start") });
      unlisten();
      setError(startErrorMessage(e));
      toDisconnected();
      return;
    }
    // A Stop pressed during the Start waited for it; the transcriber is up now, so it is stopped.
    if (cancelRef.current) { await abandon(unlisten, true); return; }

    const sender = createParcelSender(
      async (leg, parcel) => { await d.invoke("ai_live_audio", parcel, { headers: { leg } }); },
      // The first failure only, by class: the text of an error is not the trace's.
      (e) => { if (sender.failures() === 1) trace("audio_send", { at: "error", kind: e instanceof Error ? e.name : typeof e }); },
    );
    let graph: AudioGraph;
    try {
      graph = await d.audio({
        deviceId: o.audioSource.deviceId,
        includeMic: o.audioSource.includeMic,
        dual,
        onParcel: sender.push,
        trace,
        onMicMute: (f) => setMicMute(f),
      });
    } catch (e) {
      sender.close();
      trace("startup_step", { step: "audio", at: "error", ...classifyStartError(e, "audio") });
      setError(startErrorMessage(e));
      await abandon(unlisten, true);
      return;
    }
    if (cancelRef.current) { graph.stop(); sender.close(); await abandon(unlisten, true); return; }

    runRef.current = { graph, sender, unlisten, lang };
    setAudioNode(graph.node);
    setThemNode(graph.themNode);
    setLegStatus((prev) => ({ you: prev.you ?? true, them: dual ? (prev.them ?? true) : prev.them }));
    setEventId(`local-${d.now()}`);
    phaseRef.current = "live";
    setState("live");
  }, []);

  const stop = useCallback(() => {
    if (phaseRef.current === "connecting") { cancelRef.current = true; return; }
    const run = runRef.current;
    if (phaseRef.current !== "live" || !run) return;
    runRef.current = null;
    phaseRef.current = "stopping";
    // The audio first: nothing is recorded or sent after the Stop. The state and
    // the nodes stay as they are through the transcriber's flush, so the
    // transcript saver writes the last words; the nodes drop with the state.
    run.graph.stop();
    run.sender.close();
    void runStopTail({
      invoke: depsRef.current.invoke,
      bus: depsRef.current.bus,
      trace,
      sender: run.sender,
      unlisten: run.unlisten,
      lang: run.lang,
      // The nodes go with the state, in one commit, as in the relay: a recorder
      // that saw its node go while the meeting was still live would rename its
      // file (the two-party names depend on the them node) and write the last chunk to it.
      onFlushed: () => { setAudioNode(null); setThemNode(null); setEventId(null); toDisconnected(); },
    });
  }, []);

  // Leaving the screen ends the meeting's audio and the transcriber, without a summary.
  useEffect(() => () => {
    cancelRef.current = true;
    const run = runRef.current;
    if (!run) return;
    runRef.current = null;
    run.graph.stop();
    run.sender.close();
    run.unlisten();
    void depsRef.current.invoke("ai_live_stop").catch(() => {});
  }, []);

  const retry = useCallback(() => {}, []);
  const continueEvent = useCallback(async () => {}, []);
  const dismissAutoEndWarning = useCallback(() => {}, []);

  return {
    state,
    reconnectAttempt: 0,
    error,
    warning,
    autoEndWarning: null as { reason: "idle" | "max_duration"; secondsRemaining: number } | null,
    start,
    stop,
    retry,
    continueEvent,
    dismissAutoEndWarning,
    audioNode,
    themNode,
    legStatus,
    micMute,
    eventId,
    hinterpreterKey: null as string | null,
    // The relay's field of the same name (the event's access token); no event here has one.
    access: null as string | null,
    assistEnabled: false,
  };
}
