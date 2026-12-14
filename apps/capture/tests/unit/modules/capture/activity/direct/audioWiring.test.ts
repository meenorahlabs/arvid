import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The wiring is tested against fakes of the browser's audio classes: which
// source feeds which node, the gain and limiter values, and that nothing is
// left behind when the graph is stopped or fails to build.
const tauri = vi.hoisted(() => ({ invoke: vi.fn(async (_c: string, _a?: unknown) => {}) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: tauri.invoke,
  Channel: class { onmessage: unknown = null; },
}));

import { buildAudioGraph } from "@/modules/capture/activity/direct/audioGraph";

class FakeNode {
  connected: FakeNode[] = [];
  disconnectCalls = 0;
  port = { postMessage: vi.fn(), onmessage: null as unknown };
  connect(t: FakeNode) { this.connected.push(t); return t; }
  disconnect() { this.disconnectCalls += 1; }
}
class FakeWorkletNode extends FakeNode {
  constructor(public ctx: FakeContext, public name: string, public opts?: { processorOptions?: { targetRate?: number } }) {
    super();
    ctx.nodes.push(this);
  }
  get rate() { return this.opts?.processorOptions?.targetRate; }
}
class FakeGain extends FakeNode { gain = { value: 0 }; }
class FakeLimiter extends FakeNode {
  threshold = { value: 0 }; knee = { value: 0 }; ratio = { value: 0 }; attack = { value: 0 }; release = { value: 0 };
}
class FakeSource extends FakeNode { constructor(public stream: unknown) { super(); } }
class FakeContext {
  static all: FakeContext[] = [];
  nodes: FakeWorkletNode[] = [];
  gain!: FakeGain; limiter!: FakeLimiter; sources: FakeSource[] = [];
  closed = 0;
  onstatechange: unknown = null;
  state = "running";
  audioWorklet = { addModule: vi.fn(async () => {}) };
  constructor() { FakeContext.all.push(this); }
  createGain() { return (this.gain = new FakeGain()); }
  createDynamicsCompressor() { return (this.limiter = new FakeLimiter()); }
  createMediaStreamSource(stream: unknown) { const s = new FakeSource(stream); this.sources.push(s); return s; }
  async close() { this.closed += 1; }
  resume = vi.fn(async () => {});
  pcm(rate: number) { return this.nodes.filter((n) => n.name === "pcm-processor" && n.rate === rate); }
  get system() { return this.nodes.find((n) => n.name === "system-player")!; }
}
class FakePort { onmessage: unknown = null; close = vi.fn(); }
class FakeChannel { static all: FakeChannel[] = []; port1 = new FakePort(); port2 = new FakePort(); constructor() { FakeChannel.all.push(this); } }

const track = () => ({ muted: false, readyState: "live", onmute: null as unknown, onunmute: null as unknown, stop: vi.fn() });
let tracks: ReturnType<typeof track>[];
const getUserMedia = vi.fn();

beforeEach(() => {
  FakeContext.all = []; FakeChannel.all = []; tracks = [];
  tauri.invoke.mockReset(); tauri.invoke.mockImplementation(async () => {});
  getUserMedia.mockReset();
  getUserMedia.mockImplementation(async () => { const t = track(); tracks.push(t); return { getAudioTracks: () => [t], getTracks: () => [t] }; });
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  vi.stubGlobal("MessageChannel", FakeChannel);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
});
afterEach(() => { vi.unstubAllGlobals(); });

const build = (over: Partial<Parameters<typeof buildAudioGraph>[0]> = {}) =>
  buildAudioGraph({ deviceId: "d1", includeMic: true, dual: true, onParcel: vi.fn(), ...over });
const ctx = () => FakeContext.all[0];
const set = (nodes: FakeNode[]) => new Set(nodes);

describe("buildAudioGraph wiring", () => {
  it("a two-party meeting: the microphone feeds only the you nodes, the meeting sound only the them nodes", async () => {
    await build({ dual: true });
    const c = ctx();
    const [you24, you16, them24, them16] = [c.pcm(24000)[0], c.pcm(16000)[0], c.pcm(24000)[1], c.pcm(16000)[1]];
    expect(c.pcm(24000)).toHaveLength(2);
    expect(c.pcm(16000)).toHaveLength(2);
    expect(set(c.sources[0].connected)).toEqual(set([you24, you16]));
    expect(set(c.limiter.connected)).toEqual(set([them24, them16]));
  });

  it("a meeting in the room: the microphone and the meeting sound both feed the one mix", async () => {
    const g = await build({ dual: false });
    const c = ctx();
    expect(c.pcm(24000)).toHaveLength(1);
    expect(c.pcm(16000)).toHaveLength(1);
    const mix = [c.pcm(24000)[0], c.pcm(16000)[0]];
    expect(set(c.sources[0].connected)).toEqual(set(mix));
    expect(set(c.limiter.connected)).toEqual(set(mix));
    expect(g.themNode).toBeNull();
    expect(g.node).toBe(c.pcm(24000)[0]);
  });

  it("without the microphone, only the meeting sound is wired", async () => {
    await build({ includeMic: false });
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(ctx().sources).toHaveLength(0);
  });

  it("boosts the meeting sound by 24 and limits it hard", async () => {
    await build();
    const c = ctx();
    expect(c.gain.gain.value).toBe(24);
    expect(c.limiter.threshold.value).toBe(-6);
    expect(c.limiter.knee.value).toBe(0);
    expect(c.limiter.ratio.value).toBe(20);
    expect(c.limiter.attack.value).toBe(0.003);
    expect(c.limiter.release.value).toBe(0.1);
    expect(c.system.connected).toEqual([c.gain]);
    expect(c.gain.connected).toEqual([c.limiter]);
  });

  it("opens the tap and asks the microphone by the chosen device", async () => {
    await build();
    expect(tauri.invoke).toHaveBeenCalledWith("meeting_system_connect", expect.anything());
    expect(getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { exact: "d1" } } });
  });

  it("joins the 16 kHz frames of each side into 100 ms parcels for that side", async () => {
    const parcels: Array<[string, number]> = [];
    await build({ onParcel: (leg, p) => parcels.push([leg, p.byteLength]) });
    // Channels, in order: you sink, you wire, them sink, them wire.
    const [, youWire, , themWire] = FakeChannel.all;
    for (let i = 0; i < 5; i++) (youWire.port1.onmessage as (e: { data: ArrayBuffer }) => void)({ data: new ArrayBuffer(640) });
    for (let i = 0; i < 10; i++) (themWire.port1.onmessage as (e: { data: ArrayBuffer }) => void)({ data: new ArrayBuffer(640) });
    expect(parcels).toEqual([["you", 3200], ["them", 3200], ["them", 3200]]);
  });
});

describe("buildAudioGraph teardown", () => {
  it("stop releases the tap, the tracks, every node and port, and the context", async () => {
    const g = await build();
    const c = ctx();
    tauri.invoke.mockClear();
    g.stop();
    expect(tauri.invoke).toHaveBeenCalledWith("meeting_system_disconnect");
    expect(tracks.every((t) => t.stop.mock.calls.length === 1)).toBe(true);
    for (const n of [...c.pcm(24000), ...c.pcm(16000), c.system, c.gain, c.limiter]) expect(n.disconnectCalls, "node").toBeGreaterThanOrEqual(1);
    for (const ch of FakeChannel.all) expect(ch.port1.close).toHaveBeenCalledTimes(1);
    expect(c.closed).toBe(1);
  });

  it("a microphone that cannot be opened leaves nothing behind", async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    await expect(build()).rejects.toThrow();
    const c = ctx();
    expect(c.closed).toBe(1);
    expect(tauri.invoke).not.toHaveBeenCalledWith("meeting_system_connect", expect.anything());
    for (const n of [...c.pcm(24000), ...c.pcm(16000)]) expect(n.disconnectCalls).toBeGreaterThanOrEqual(1);
    for (const ch of FakeChannel.all) expect(ch.port1.close).toHaveBeenCalledTimes(1);
  });

  it("a tap that cannot be opened releases the microphone too", async () => {
    tauri.invoke.mockImplementation(async (cmd: string) => { if (cmd === "meeting_system_connect") throw new Error("no tap"); });
    await expect(build()).rejects.toThrow("no tap");
    const c = ctx();
    expect(tracks.every((t) => t.stop.mock.calls.length === 1)).toBe(true);
    expect(c.closed).toBe(1);
    for (const n of [...c.pcm(24000), ...c.pcm(16000)]) expect(n.disconnectCalls).toBeGreaterThanOrEqual(1);
    for (const ch of FakeChannel.all) expect(ch.port1.close).toHaveBeenCalledTimes(1);
  });

  it("a stop is safe to repeat", async () => {
    const g = await build();
    g.stop();
    expect(() => g.stop()).not.toThrow();
    expect(ctx().closed).toBe(1);
  });
});
