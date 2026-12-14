// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useCaptions } from "@arvid/core/hooks/useCaptions";
import { createLocalBus } from "@/modules/capture/activity/direct/localBus";
import { useLocalStream } from "@/modules/capture/activity/direct/useLocalStream";

describe("useLocalStream", () => {
  it("is connected exactly when enabled, whatever the url is", () => {
    const bus = createLocalBus();
    // With no gateway the url helper gives null; the stream must still open.
    const on = renderHook(() => useLocalStream(null, true, undefined, bus));
    expect(on.result.current.connected).toBe(true);
    const off = renderHook(() => useLocalStream("http://x/api/events/e/stream", false, undefined, bus));
    expect(off.result.current.connected).toBe(false);
  });

  it("hands subscribers the frames as caption events", () => {
    const bus = createLocalBus();
    bus.reset(false);
    const { result } = renderHook(() => useLocalStream(null, true, undefined, bus));
    const got: string[] = [];
    result.current.subscribe((e) => got.push(e.data));
    bus.push({ leg: "you", kind: "final", text: "Hi" });
    expect(JSON.parse(got[0])).toMatchObject({ type: "transcript", text: "Hi", id: 1 });
  });

  it("keeps the same stream object while enabled does not change", () => {
    const bus = createLocalBus();
    const { result, rerender } = renderHook(() => useLocalStream(null, true, undefined, bus));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it("an unsubscribe stops delivery", () => {
    const bus = createLocalBus();
    bus.reset(false);
    const { result } = renderHook(() => useLocalStream(null, true, undefined, bus));
    const got: string[] = [];
    const off = result.current.subscribe((e) => got.push(e.data));
    off();
    bus.push({ leg: "you", kind: "final", text: "Hi" });
    expect(got).toEqual([]);
  });

  it("delivers nothing while disabled: no replay on a subscribe, no live frames", () => {
    const bus = createLocalBus();
    bus.reset(false);
    bus.push({ leg: "you", kind: "final", text: "One" });
    const { result } = renderHook(() => useLocalStream(null, false, undefined, bus));
    const got: string[] = [];
    result.current.subscribe((e) => got.push(e.data));
    bus.push({ leg: "you", kind: "final", text: "Two" });
    expect(got).toEqual([]);
  });

  it("stops delivering to a subscriber that is still attached when enabled goes false", () => {
    const bus = createLocalBus();
    bus.reset(false);
    const { result, rerender } = renderHook(({ on }) => useLocalStream(null, on, undefined, bus), { initialProps: { on: true } });
    const got: string[] = [];
    result.current.subscribe((e) => got.push(e.data));
    rerender({ on: false });
    bus.push({ leg: "you", kind: "final", text: "Late" });
    expect(got).toEqual([]);
  });

  it("after event_end closes the stream, the captions keep one summary and one degraded episode", async () => {
    const bus = createLocalBus();
    bus.reset(true);
    const { result, rerender } = renderHook(
      ({ open }) => {
        const stream = useLocalStream(null, open, undefined, bus);
        return useCaptions(stream, true, 0, "local-1");
      },
      { initialProps: { open: true } },
    );
    const { act } = await import("@testing-library/react");
    act(() => {
      bus.push({ leg: "them", kind: "degraded", text: "x" });
      bus.push({ leg: "you", kind: "final", text: "Hi" });
      bus.streamEnded();
      bus.summary("no", "Sammendrag");
      bus.eventEnd();
    });
    expect(result.current.summaries).toHaveLength(1);
    expect(result.current.sttDegradedEpisodes).toBe(1);
    // The session closes the stream on event_end; the captions re-subscribe.
    rerender({ open: false });
    expect(result.current.summaries).toHaveLength(1);
    expect(result.current.sttDegradedEpisodes).toBe(1);
  });
});
