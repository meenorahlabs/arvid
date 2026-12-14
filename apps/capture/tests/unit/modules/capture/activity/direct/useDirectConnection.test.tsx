// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { createLocalBus } from "@/modules/capture/activity/direct/localBus";
import { useDirectConnection, type DirectDeps } from "@/modules/capture/activity/direct/useDirectConnection";

type Handler = (e: { payload: unknown }) => void;
const SIGN_IN = "Sign in again in Settings to use AI";

const NODE = { name: "you-24k" } as never;
const THEM = { name: "them-24k" } as never;

interface Rig {
  deps: DirectDeps;
  log: string[];
  calls: Array<{ cmd: string; args: unknown; opts: unknown }>;
  frames: Array<Record<string, unknown>>;
  traces: Array<{ type: string; data: unknown }>;
  emit: (payload: unknown) => void;
  invokeImpl: Record<string, (args: unknown) => Promise<unknown>>;
  audio: { stop: ReturnType<typeof vi.fn>; push: (leg: "you" | "them", fill: number) => void };
  audioFactory: ReturnType<typeof vi.fn>;
  bus: ReturnType<typeof createLocalBus>;
}

function rig(): Rig {
  const log: string[] = [];
  const calls: Rig["calls"] = [];
  const bus = createLocalBus(() => Date.now());
  const frames: Rig["frames"] = [];
  bus.subscribe((d) => { const f = JSON.parse(d); frames.push(f); log.push(`frame:${f.type}`); });
  let handler: Handler | null = null;
  const invokeImpl: Rig["invokeImpl"] = {
    ai_live_start: async () => {},
    ai_live_audio: async () => {},
    ai_live_stop: async () => {},
    ai_summarize: async () => "A short summary.",
  };
  const stop = vi.fn(() => { log.push("audio.stop"); });
  let onParcel: (leg: "you" | "them", p: Uint8Array) => void = () => {};
  const audioFactory = vi.fn(async (o: { onParcel: typeof onParcel }) => {
    onParcel = o.onParcel;
    log.push("audio.build");
    return { node: NODE, themNode: THEM, stop };
  });
  const deps: DirectDeps = {
    invoke: (async (cmd: string, args?: unknown, opts?: unknown) => {
      calls.push({ cmd, args, opts });
      log.push(`call:${cmd}`);
      const impl = invokeImpl[cmd];
      if (!impl) throw new Error(`unexpected ${cmd}`);
      return impl(args);
    }) as DirectDeps["invoke"],
    listen: (async (_e: string, h: Handler) => { log.push("listen"); handler = h; return () => { log.push("unlisten"); }; }) as DirectDeps["listen"],
    audio: audioFactory as unknown as DirectDeps["audio"],
    bus,
    now: () => Date.now(),
  };
  const traces: Rig["traces"] = [];
  return {
    deps, log, calls, frames, traces, bus, invokeImpl, audioFactory,
    emit: (payload) => handler?.({ payload }),
    audio: { stop, push: (leg, fill) => onParcel(leg, new Uint8Array(3200).fill(fill)) },
  };
}

const START = {
  baseUrl: "", customerToken: "", eventName: "Standup", sourceLang: "no",
  audioSource: { kind: "meeting" as const, deviceId: "d1", includeMic: true },
};

function mount(r: Rig) {
  return renderHook(() => useDirectConnection({ onTrace: (type, data) => r.traces.push({ type, data }) }, r.deps));
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

async function startLive(r: Rig, opts: Partial<typeof START> & Record<string, unknown> = {}) {
  const h = mount(r);
  await act(async () => { await h.result.current.start({ ...START, ...opts } as never); });
  return h;
}

describe("useDirectConnection: start", () => {
  it("stays connecting until ai_live_start returns, then goes live with a local event id", async () => {
    const r = rig();
    let release!: () => void;
    r.invokeImpl.ai_live_start = () => new Promise((res) => { release = () => res(undefined); });
    const h = mount(r);
    let started!: Promise<void>;
    await act(async () => { started = h.result.current.start(START as never); await vi.advanceTimersByTimeAsync(0); });
    expect(h.result.current.state).toBe("connecting");
    expect(r.audioFactory).not.toHaveBeenCalled();
    // A long start is still connecting: never disconnected, no rollup clock for the session.
    await act(async () => { await vi.advanceTimersByTimeAsync(70_000); });
    expect(h.result.current.state).toBe("connecting");
    await act(async () => { release(); await started; });
    expect(h.result.current.state).toBe("live");
    expect(h.result.current.eventId).toMatch(/^local-\d+$/);
    expect(h.result.current.error).toBeNull();
  });

  it("listens for the transcriber's events before it starts it", async () => {
    const r = rig();
    await startLive(r);
    expect(r.log.indexOf("listen")).toBeGreaterThanOrEqual(0);
    expect(r.log.indexOf("listen")).toBeLessThan(r.log.indexOf("call:ai_live_start"));
  });

  it("opens one side for a single-stream meeting, in the language chosen", async () => {
    const r = rig();
    await startLive(r);
    expect(r.calls.find((c) => c.cmd === "ai_live_start")!.args).toEqual({ req: { legs: [{ leg: "you", lang: "no" }] } });
  });

  it("opens both sides, each in its own language, for a dual meeting", async () => {
    const r = rig();
    await startLive(r, { allowDual: true, sourceLanguages: { you: "no", them: "en" } });
    expect(r.calls.find((c) => c.cmd === "ai_live_start")!.args).toEqual({
      req: { legs: [{ leg: "you", lang: "no" }, { leg: "them", lang: "en" }] },
    });
  });

  it("records nothing and shows the reason when the start is refused", async () => {
    const r = rig();
    r.invokeImpl.ai_live_start = async () => { throw SIGN_IN; };
    const h = await startLive(r);
    expect(h.result.current.state).toBe("disconnected");
    expect(h.result.current.error).toBe(SIGN_IN);
    expect(h.result.current.eventId).toBeNull();
    expect(h.result.current.audioNode).toBeNull();
    expect(r.audioFactory).not.toHaveBeenCalled();
    expect(r.frames).toEqual([]);
    expect(r.log).toContain("unlisten");
    // The refusal reaches the screen but never the trace.
    expect(JSON.stringify(r.traces)).not.toContain(SIGN_IN);
  });

  it("stops the transcriber and reports it when the microphone cannot start", async () => {
    const r = rig();
    r.audioFactory.mockRejectedValueOnce(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    const h = await startLive(r);
    expect(h.result.current.state).toBe("disconnected");
    expect(h.result.current.error).toBeTruthy();
    expect(r.log).toContain("call:ai_live_stop");
    expect(r.log).toContain("unlisten");
  });

  it("a stop during the start waits for it, then ends without a summary or frames", async () => {
    const r = rig();
    let release!: () => void;
    r.invokeImpl.ai_live_start = () => new Promise((res) => { release = () => res(undefined); });
    const h = mount(r);
    let started!: Promise<void>;
    await act(async () => { started = h.result.current.start(START as never); await vi.advanceTimersByTimeAsync(0); });
    act(() => { h.result.current.stop(); });
    await flush();
    expect(h.result.current.state).toBe("connecting");
    await act(async () => { release(); await started; await vi.advanceTimersByTimeAsync(3_000); });
    expect(h.result.current.state).toBe("disconnected");
    expect(r.audioFactory).not.toHaveBeenCalled();
    expect(r.log).toContain("call:ai_live_stop");
    expect(r.log).not.toContain("call:ai_summarize");
    expect(r.frames).toEqual([]);
  });

  it("hands the relay hook's shape to the session, with harmless defaults", async () => {
    const r = rig();
    const h = await startLive(r);
    const v = h.result.current;
    expect(v.legStatus).toEqual({ you: true, them: null });
    expect(v.micMute).toEqual({ muted: false, closedMs: 0, since: null });
    expect(v.autoEndWarning).toBeNull();
    expect(v.assistEnabled).toBe(false);
    expect(v.hinterpreterKey).toBeNull();
    expect(v.access).toBeNull();
    expect(typeof v.continueEvent).toBe("function");
    expect(typeof v.dismissAutoEndWarning).toBe("function");
    expect(typeof v.retry).toBe("function");
    await expect(v.continueEvent()).resolves.toBeUndefined();
  });
});

describe("useDirectConnection: the live meeting", () => {
  it("turns the transcriber's events into caption frames", async () => {
    const r = rig();
    await startLive(r);
    act(() => { r.emit({ leg: "you", kind: "interim", text: "hel" }); r.emit({ leg: "you", kind: "final", text: "Hello" }); });
    expect(r.frames).toEqual([
      { type: "transcript", text: "hel", isFinal: false },
      expect.objectContaining({ type: "transcript", text: "Hello", isFinal: true, id: 1 }),
    ]);
  });

  it("ignores an event that is not the transcriber's shape", async () => {
    const r = rig();
    await startLive(r);
    act(() => { r.emit(null); r.emit({ leg: "x", kind: "final", text: "a" }); r.emit({ leg: "you", kind: "nope", text: "a" }); r.emit({ leg: "you", kind: "final" }); });
    expect(r.frames).toEqual([]);
  });

  it("a degraded side raises the reason, drops its light, and a repeat updates the reason", async () => {
    const r = rig();
    const h = await startLive(r, { allowDual: true, sourceLanguages: { you: "no", them: "en" } });
    act(() => { r.emit({ leg: "them", kind: "degraded", text: "Reconnecting" }); });
    expect(h.result.current.warning).toBe("Reconnecting");
    expect(h.result.current.legStatus.them).toBe(false);
    expect(h.result.current.legStatus.you).toBe(true);
    act(() => { r.emit({ leg: "them", kind: "degraded", text: SIGN_IN }); });
    expect(h.result.current.warning).toBe(SIGN_IN);
    expect(r.frames.filter((f) => f.type === "stt_degraded")).toHaveLength(2);
    act(() => { r.emit({ leg: "them", kind: "recovered", text: "" }); });
    expect(h.result.current.warning).toBeNull();
    expect(h.result.current.legStatus.them).toBe(true);
    // The reason is for the screen, not for the trace.
    expect(JSON.stringify(r.traces)).not.toContain(SIGN_IN);
  });

  it("keeps the other side's reason up when one side recovers", async () => {
    const r = rig();
    const h = await startLive(r, { allowDual: true, sourceLanguages: { you: "no", them: "en" } });
    act(() => { r.emit({ leg: "you", kind: "degraded", text: "A" }); r.emit({ leg: "them", kind: "degraded", text: "B" }); });
    act(() => { r.emit({ leg: "them", kind: "recovered", text: "" }); });
    expect(h.result.current.warning).toBe("A");
  });

  it("sends the audio parcels one awaited call at a time, with the side in a header", async () => {
    const r = rig();
    const releases: Array<() => void> = [];
    let inFlight = 0; let max = 0;
    r.invokeImpl.ai_live_audio = () => new Promise((res) => { inFlight++; max = Math.max(max, inFlight); releases.push(() => { inFlight--; res(undefined); }); });
    await startLive(r, { allowDual: true, sourceLanguages: { you: "no", them: "en" } });
    act(() => { r.audio.push("you", 1); r.audio.push("them", 2); r.audio.push("you", 3); });
    await flush();
    expect(r.calls.filter((c) => c.cmd === "ai_live_audio")).toHaveLength(1);
    while (releases.length) { releases.shift()!(); await flush(); await flush(); }
    const sent = r.calls.filter((c) => c.cmd === "ai_live_audio");
    expect(sent).toHaveLength(3);
    expect(sent.map((c) => (c.opts as { headers: { leg: string } }).headers.leg)).toEqual(["you", "them", "you"]);
    expect(sent.map((c) => (c.args as Uint8Array)[0])).toEqual([1, 2, 3]);
    expect(max).toBe(1);
  });
});

describe("useDirectConnection: stop", () => {
  const live = async (r: Rig) => {
    const h = await startLive(r, { allowDual: true, sourceLanguages: { you: "no", them: "en" } });
    act(() => {
      r.emit({ leg: "you", kind: "final", text: "Hi there" });
      r.emit({ leg: "them", kind: "final", text: "Hello" });
    });
    r.log.length = 0;
    return h;
  };
  const stopAndFinish = async (h: ReturnType<typeof mount>, ms = 700) => {
    act(() => { h.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  };

  it("stops the audio, then the transcriber, then sends stream_ended, the summary and event_end", async () => {
    const r = rig();
    const h = await live(r);
    await stopAndFinish(h);
    const order = r.log.filter((l) => ["audio.stop", "call:ai_live_stop", "frame:stream_ended", "call:ai_summarize", "frame:summary", "frame:event_end"].includes(l));
    expect(order).toEqual(["audio.stop", "call:ai_live_stop", "frame:stream_ended", "call:ai_summarize", "frame:summary", "frame:event_end"]);
    expect(h.result.current.state).toBe("disconnected");
    expect(h.result.current.audioNode).toBeNull();
    expect(h.result.current.themNode).toBeNull();
    expect(r.log).toContain("unlisten");
  });

  it("asks for the summary from the YOU/THEM lines, in the language of the meeting", async () => {
    const r = rig();
    const h = await live(r);
    await stopAndFinish(h);
    const call = r.calls.find((c) => c.cmd === "ai_summarize")!;
    const req = (call.args as { req: { lines: Array<{ text: string; speaker: string; ts: string }>; langName: string } }).req;
    expect(req.langName).toBe("Norwegian");
    expect(req.lines.map((l) => [l.speaker, l.text])).toEqual([["you", "Hi there"], ["them", "Hello"]]);
    expect(r.frames.find((f) => f.type === "summary")).toEqual({ type: "summary", lang: "no", text: "A short summary." });
  });

  it("sends event_end even when the summary fails, and traces no text", async () => {
    const r = rig();
    r.invokeImpl.ai_summarize = async () => { throw "Vertex said: secret words"; };
    const h = await live(r);
    await stopAndFinish(h);
    expect(r.frames.map((f) => f.type)).toEqual(expect.arrayContaining(["stream_ended", "event_end"]));
    expect(r.frames.some((f) => f.type === "summary")).toBe(false);
    expect(r.frames.at(-1)).toEqual({ type: "event_end" });
    const t = JSON.stringify(r.traces);
    expect(t).toContain("summary");
    expect(t).not.toContain("secret words");
    expect(t).not.toContain("Hi there");
  });

  it("keeps the state live through the flush, then gives a summary that never answers 15 s, ending before the 20 s rollup", async () => {
    const r = rig();
    r.invokeImpl.ai_summarize = () => new Promise(() => {});
    const h = await live(r);
    act(() => { h.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    // Inside the flush the meeting is still live, so the transcript saver keeps writing.
    expect(h.result.current.state).toBe("live");
    // The nodes stay until the state goes, so the recorders see both change in one commit.
    expect(h.result.current.audioNode).toBe(NODE);
    expect(h.result.current.themNode).toBe(THEM);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    // The rollup's 20 s clock starts here.
    expect(h.result.current.state).toBe("disconnected");
    expect(h.result.current.audioNode).toBeNull();
    expect(h.result.current.themNode).toBeNull();
    expect(h.result.current.eventId).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
    expect(r.frames.some((f) => f.type === "event_end")).toBe(false);
    // The 15 s cap, then the 250 ms gap before event_end, even with no summary written.
    await act(async () => { await vi.advanceTimersByTimeAsync(1_100); });
    expect(r.frames.some((f) => f.type === "event_end")).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(r.frames.at(-1)).toEqual({ type: "event_end" });
    expect(r.frames.some((f) => f.type === "summary")).toBe(false);
  });

  it("with the stop, the audio and the summary all hanging, event_end is 15.25 s after disconnected at the latest", async () => {
    const r = rig();
    r.invokeImpl.ai_live_stop = () => new Promise(() => {});
    r.invokeImpl.ai_summarize = () => new Promise(() => {});
    r.invokeImpl.ai_live_audio = () => new Promise(() => {});
    const h = await live(r);
    act(() => { r.audio.push("you", 1); });
    act(() => { h.result.current.stop(); });
    // 0.5 s drain + 2 s transcriber stop + 0.1 s settle.
    await act(async () => { await vi.advanceTimersByTimeAsync(2_550); });
    expect(h.result.current.state).toBe("live");
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(h.result.current.state).toBe("disconnected");
    await act(async () => { await vi.advanceTimersByTimeAsync(15_300); });
    expect(r.frames.at(-1)).toEqual({ type: "event_end" });
  });

  it("puts a quarter second between the summary and event_end", async () => {
    const r = rig();
    const h = await live(r);
    act(() => { h.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(r.frames.some((f) => f.type === "summary")).toBe(true);
    expect(r.frames.some((f) => f.type === "event_end")).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(260); });
    expect(r.frames.at(-1)).toEqual({ type: "event_end" });
  });

  it("a final the transcriber flushes at Stop arrives while the state is still live", async () => {
    const r = rig();
    let stateAtFlush = "";
    let h!: ReturnType<typeof mount>;
    r.invokeImpl.ai_live_stop = async () => {
      r.emit({ leg: "you", kind: "final", text: "Last words" });
      stateAtFlush = h.result.current.state;
    };
    h = await live(r);
    await stopAndFinish(h);
    expect(stateAtFlush).toBe("live");
    expect(r.frames.some((f) => f.text === "Last words")).toBe(true);
    const req = (r.calls.find((c) => c.cmd === "ai_summarize")!.args as { req: { lines: Array<{ text: string }> } }).req;
    expect(req.lines.map((l) => l.text)).toContain("Last words");
  });

  it("keeps listening 50 ms after the transcriber's stop answered", async () => {
    const r = rig();
    const h = await live(r);
    act(() => { h.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    r.emit({ leg: "you", kind: "final", text: "Straggler" });
    await act(async () => { await vi.advanceTimersByTimeAsync(40); });
    r.emit({ leg: "you", kind: "final", text: "Straggler two" });
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    const req = (r.calls.find((c) => c.cmd === "ai_summarize")!.args as { req: { lines: Array<{ text: string }> } }).req;
    expect(req.lines.map((l) => l.text)).toEqual(expect.arrayContaining(["Straggler", "Straggler two"]));
  });

  it("drops a summary that answers after event_end", async () => {
    const r = rig();
    let answer!: (t: string) => void;
    r.invokeImpl.ai_summarize = () => new Promise((res) => { answer = res as (t: string) => void; });
    const h = await live(r);
    await stopAndFinish(h, 18_000);
    expect(r.frames.at(-1)).toEqual({ type: "event_end" });
    const before = r.frames.length;
    await act(async () => { answer("Too late"); await vi.advanceTimersByTimeAsync(10); });
    expect(r.frames).toHaveLength(before);
  });

  it("writes no summary for a meeting with no words, but still ends it", async () => {
    const r = rig();
    const h = await startLive(r);
    r.log.length = 0;
    await stopAndFinish(h);
    expect(r.log).not.toContain("call:ai_summarize");
    expect(r.frames.map((f) => f.type)).toEqual(["stream_ended", "event_end"]);
  });

  it("a second stop does nothing", async () => {
    const r = rig();
    const h = await live(r);
    act(() => { h.result.current.stop(); h.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(r.calls.filter((c) => c.cmd === "ai_live_stop")).toHaveLength(1);
    expect(r.calls.filter((c) => c.cmd === "ai_summarize")).toHaveLength(1);
  });

  it("sends no audio after the stop", async () => {
    const r = rig();
    const h = await live(r);
    act(() => { h.result.current.stop(); });
    const before = r.calls.filter((c) => c.cmd === "ai_live_audio").length;
    act(() => { r.audio.push("you", 5); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(r.calls.filter((c) => c.cmd === "ai_live_audio")).toHaveLength(before);
  });

  it("a Start pressed during the previous meeting's tail starts at once and drops that tail's frames", async () => {
    const r = rig();
    let answer!: (t: string) => void;
    r.invokeImpl.ai_summarize = () => new Promise((res) => { answer = res as (t: string) => void; });
    const h = await live(r);
    act(() => { h.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(h.result.current.state).toBe("disconnected");
    const before = r.frames.length;
    await act(async () => { await h.result.current.start(START as never); });
    expect(h.result.current.state).toBe("live");
    expect(r.calls.filter((c) => c.cmd === "ai_live_start")).toHaveLength(2);
    // Meeting 1's summary answers, and its tail ends: neither reaches meeting 2.
    await act(async () => { answer("Old summary"); await vi.advanceTimersByTimeAsync(20_000); });
    const after = r.frames.slice(before);
    expect(after.some((f) => f.type === "summary" || f.type === "event_end" || f.type === "stream_ended")).toBe(false);
    act(() => { r.emit({ leg: "you", kind: "final", text: "Second meeting" }); });
    expect(r.frames.at(-1)).toMatchObject({ type: "transcript", id: 1, text: "Second meeting" });
  });

  it("a Cancel pressed before the sockets are asked for never calls ai_live_start", async () => {
    const r = rig();
    let listenDone!: () => void;
    const realListen = r.deps.listen;
    r.deps.listen = (async (e: string, hnd: never) => {
      await new Promise<void>((res) => { listenDone = res; });
      return realListen(e, hnd);
    }) as DirectDeps["listen"];
    const h = mount(r);
    let started!: Promise<void>;
    await act(async () => { started = h.result.current.start(START as never); await vi.advanceTimersByTimeAsync(0); });
    act(() => { h.result.current.stop(); });
    await act(async () => { listenDone(); await started; });
    expect(r.calls.some((c) => c.cmd === "ai_live_start")).toBe(false);
    expect(h.result.current.state).toBe("disconnected");
    expect(r.log).toContain("unlisten");
  });

  it("a Stop pressed while the microphone opens releases it and stops the transcriber", async () => {
    const r = rig();
    let built!: () => void;
    const stop = vi.fn();
    r.audioFactory.mockImplementationOnce(async () => {
      await new Promise<void>((res) => { built = res; });
      return { node: null as never, themNode: null as never, stop };
    });
    const h = mount(r);
    let started!: Promise<void>;
    await act(async () => { started = h.result.current.start(START as never); await vi.advanceTimersByTimeAsync(0); });
    act(() => { h.result.current.stop(); });
    await act(async () => { built(); await started; await vi.advanceTimersByTimeAsync(3_000); });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(r.log).toContain("call:ai_live_stop");
    expect(h.result.current.state).toBe("disconnected");
    expect(h.result.current.eventId).toBeNull();
    expect(r.frames).toEqual([]);
  });

  it("leaving the screen mid-meeting stops the audio, the transcriber and the listener", async () => {
    const r = rig();
    const h = await live(r);
    h.unmount();
    expect(r.audio.stop).toHaveBeenCalledTimes(1);
    expect(r.log).toContain("call:ai_live_stop");
    expect(r.log).toContain("unlisten");
  });

  it("traces a failing audio call once by class, and the count at the stop, never the text", async () => {
    const r = rig();
    r.invokeImpl.ai_live_audio = async () => { throw "Live text is not running: private detail"; };
    const h = await live(r);
    act(() => { r.audio.push("you", 1); });
    await flush();
    act(() => { r.audio.push("you", 2); });
    await flush();
    await stopAndFinish(h);
    const sends = r.traces.filter((t) => t.type === "audio_send");
    expect(sends.length).toBe(2);
    expect(sends[0].data).toEqual({ at: "error", kind: "string" });
    expect(sends[1].data).toEqual({ at: "stop", failures: 2 });
    expect(JSON.stringify(r.traces)).not.toContain("private detail");
  });

  it("gives each summary line a clock time, HH:MM:SS", async () => {
    const r = rig();
    const h = await live(r);
    await stopAndFinish(h);
    const req = (r.calls.find((c) => c.cmd === "ai_summarize")!.args as { req: { lines: Array<{ ts: string }> } }).req;
    expect(req.lines.every((l) => /^\d\d:\d\d:\d\d$/.test(l.ts))).toBe(true);
  });

  it("after a quick re-Start the old tail's summary trace lines are not written", async () => {
    const r = rig();
    let answer!: (t: string) => void;
    r.invokeImpl.ai_summarize = () => new Promise((res) => { answer = res as (t: string) => void; });
    const h = await live(r);
    act(() => { h.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await act(async () => { await h.result.current.start(START as never); });
    r.traces.length = 0;
    await act(async () => { answer("Old summary"); await vi.advanceTimersByTimeAsync(20_000); });
    expect(r.traces.filter((t) => t.type === "summary")).toEqual([]);
  });

  it("a summary that times out after a re-Start leaves no trace line either", async () => {
    const r = rig();
    r.invokeImpl.ai_summarize = () => new Promise(() => {});
    const h = await live(r);
    act(() => { h.result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await act(async () => { await h.result.current.start(START as never); });
    r.traces.length = 0;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(r.traces.filter((t) => t.type === "summary")).toEqual([]);
  });
});
