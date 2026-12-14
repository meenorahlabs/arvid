import { describe, it, expect } from "vitest";
import { asLiveEvent, createLocalBus } from "@/modules/capture/activity/direct/localBus";

// The bus turns the transcriber's events into the server's caption frames, so
// the unchanged caption, save and recap code reads them as it reads the relay's.
const collect = (bus: ReturnType<typeof createLocalBus>) => {
  const frames: Array<Record<string, unknown>> = [];
  bus.subscribe((data) => frames.push(JSON.parse(data)));
  return frames;
};
const clock = () => { let t = 1_000; return () => (t += 10); };

describe("the local bus", () => {
  it("passes interims through as they come, unnumbered", () => {
    const bus = createLocalBus(clock());
    bus.reset(false);
    const frames = collect(bus);
    bus.push({ leg: "you", kind: "interim", text: "hel" });
    bus.push({ leg: "you", kind: "interim", text: "hello" });
    expect(frames).toEqual([
      { type: "transcript", text: "hel", isFinal: false },
      { type: "transcript", text: "hello", isFinal: false },
    ]);
  });

  it("numbers finals from 1 with a timestamp, across both sides", () => {
    const bus = createLocalBus(clock());
    bus.reset(true);
    const frames = collect(bus);
    bus.push({ leg: "you", kind: "final", text: "Hi there" });
    bus.push({ leg: "them", kind: "final", text: "Hello" });
    bus.push({ leg: "you", kind: "final", text: "Fine" });
    expect(frames).toEqual([
      { type: "transcript", text: "Hi there", isFinal: true, id: 1, ts: 1_010, speaker: "you" },
      { type: "transcript", text: "Hello", isFinal: true, id: 2, ts: 1_020, speaker: "them" },
      { type: "transcript", text: "Fine", isFinal: true, id: 3, ts: 1_030, speaker: "you" },
    ]);
  });

  it("interleaves the two sides in the order they arrive", () => {
    const bus = createLocalBus(clock());
    bus.reset(true);
    const frames = collect(bus);
    bus.push({ leg: "them", kind: "interim", text: "a" });
    bus.push({ leg: "you", kind: "interim", text: "b" });
    bus.push({ leg: "them", kind: "final", text: "a." });
    expect(frames.map((f) => [f.speaker, f.isFinal])).toEqual([["them", false], ["you", false], ["them", true]]);
  });

  it("tags no speaker in a single-stream meeting", () => {
    const bus = createLocalBus(clock());
    bus.reset(false);
    const frames = collect(bus);
    bus.push({ leg: "you", kind: "final", text: "Solo" });
    expect("speaker" in frames[0]).toBe(false);
  });

  it("drops an empty final and does not spend an id on it", () => {
    const bus = createLocalBus(clock());
    bus.reset(false);
    const frames = collect(bus);
    bus.push({ leg: "you", kind: "final", text: "   " });
    bus.push({ leg: "you", kind: "final", text: "Real" });
    expect(frames).toHaveLength(1);
    expect(frames[0].id).toBe(1);
  });

  it("keeps the finals for the summary, with the side, in order", () => {
    const bus = createLocalBus(clock());
    bus.reset(true);
    bus.push({ leg: "you", kind: "interim", text: "x" });
    bus.push({ leg: "you", kind: "final", text: " Hi there " });
    bus.push({ leg: "them", kind: "final", text: "Hello" });
    const lines = bus.finals();
    expect(lines.map((l) => [l.speaker, l.text])).toEqual([["you", "Hi there"], ["them", "Hello"]]);
    // Clock time, as the prompt and the server's lines show it.
    expect(lines.every((l) => /^\d\d:\d\d:\d\d$/.test(l.ts))).toBe(true);
  });

  it("gives a single-stream meeting a summary input with no sides", () => {
    const bus = createLocalBus(clock());
    bus.reset(false);
    bus.push({ leg: "you", kind: "final", text: "Solo" });
    expect(bus.finals()[0].speaker).toBeUndefined();
  });

  it("sends stt_degraded and stt_recovered with the side, and every repeat of a degraded", () => {
    const bus = createLocalBus(clock());
    bus.reset(true);
    const frames = collect(bus);
    bus.push({ leg: "them", kind: "degraded", text: "first reason" });
    bus.push({ leg: "them", kind: "degraded", text: "the real reason" });
    bus.push({ leg: "them", kind: "recovered", text: "" });
    expect(frames).toEqual([
      { type: "stt_degraded", speaker: "them" },
      { type: "stt_degraded", speaker: "them" },
      { type: "stt_recovered", speaker: "them" },
    ]);
  });

  it("never puts a reason or a transcript word in a degraded frame", () => {
    const bus = createLocalBus(clock());
    bus.reset(true);
    const frames = collect(bus);
    bus.push({ leg: "you", kind: "degraded", text: "Sign in again" });
    expect(JSON.stringify(frames)).not.toContain("Sign in again");
  });

  it("emits nothing for a closed side", () => {
    const bus = createLocalBus(clock());
    bus.reset(true);
    const frames = collect(bus);
    bus.push({ leg: "you", kind: "closed", text: "" });
    expect(frames).toEqual([]);
  });

  it("ends with stream_ended, summary and event_end frames", () => {
    const bus = createLocalBus(clock());
    bus.reset(false);
    const frames = collect(bus);
    bus.streamEnded();
    bus.summary("no", "Et kort sammendrag");
    bus.eventEnd();
    expect(frames).toEqual([
      { type: "stream_ended" },
      { type: "summary", lang: "no", text: "Et kort sammendrag" },
      { type: "event_end" },
    ]);
  });

  it("replays the kept frames, not the interims, to a subscriber that comes late", () => {
    const bus = createLocalBus(clock());
    bus.reset(false);
    bus.push({ leg: "you", kind: "interim", text: "x" });
    bus.push({ leg: "you", kind: "final", text: "One" });
    const frames = collect(bus);
    expect(frames.map((f) => f.text)).toEqual(["One"]);
  });

  it("starts a new meeting from nothing: ids, finals and replay", () => {
    const bus = createLocalBus(clock());
    bus.reset(false);
    bus.push({ leg: "you", kind: "final", text: "Old" });
    bus.reset(false);
    expect(bus.finals()).toEqual([]);
    const frames = collect(bus);
    expect(frames).toEqual([]);
    bus.push({ leg: "you", kind: "final", text: "New" });
    expect(frames[0].id).toBe(1);
  });

  it("stops sending to a subscriber that left", () => {
    const bus = createLocalBus(clock());
    bus.reset(false);
    const seen: string[] = [];
    const off = bus.subscribe((d) => seen.push(d));
    off();
    bus.push({ leg: "you", kind: "final", text: "x" });
    expect(seen).toEqual([]);
  });

  it("counts meetings: every reset is a new one", () => {
    const bus = createLocalBus(clock());
    const g0 = bus.generation();
    bus.reset(false);
    const g1 = bus.generation();
    bus.reset(true);
    expect(g1).toBe(g0 + 1);
    expect(bus.generation()).toBe(g1 + 1);
  });
});

describe("asLiveEvent", () => {
  it("takes only the transcriber's shape", () => {
    expect(asLiveEvent({ leg: "you", kind: "final", text: "a" })).toEqual({ leg: "you", kind: "final", text: "a" });
    for (const bad of [null, 1, {}, { leg: "x", kind: "final", text: "a" }, { leg: "you", kind: "nope", text: "a" }, { leg: "you", kind: "final" }]) {
      expect(asLiveEvent(bad)).toBeNull();
    }
  });
});
