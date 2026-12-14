// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, act, cleanup } from "@testing-library/react";
import {
  LegStatusDot,
  LEG_DOWN_DEBOUNCE_MS,
  LEG_STARTUP_GRACE_MS,
  legDegraded,
} from "@/components/blocks/leg-status-dot";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function dotState(container: HTMLElement, leg: string): string | undefined {
  return (container.querySelector(`[data-leg="${leg}"]`) as HTMLElement | null)
    ?.dataset.state;
}

/** The shape span — the one that carries the glyph's box and colour. */
function glyphClass(container: HTMLElement, leg: string): string {
  return (container.querySelector(`[data-leg="${leg}"] > span[aria-hidden]`) as HTMLElement | null)
    ?.className ?? "";
}

describe("LegStatusDot", () => {
  it("shows ok when the leg is up and nothing is degraded, with a text alternative for screen readers", () => {
    const { container } = render(
      <LegStatusDot side="you" up={true} degraded={false} />,
    );
    expect(dotState(container, "you")).toBe("ok");
    // Colour+title alone is invisible to a screen reader (a bare span is
    // role=generic and cannot be aria-named) — the sr-only text is the
    // accessible signal.
    const sr = container.querySelector(".sr-only");
    expect(sr?.textContent).toBe("Your microphone: working");
    // The three square glyphs share one box; only the bar opts out of it.
    expect(glyphClass(container, "you")).toContain("size-2");
  });

  it("shows degraded when the leg is up but the server reported degradation", () => {
    const { container } = render(
      <LegStatusDot side="them" up={true} degraded={true} />,
    );
    expect(dotState(container, "them")).toBe("degraded");
  });

  it("DEBOUNCES down: a closed socket shows ok until the debounce elapses, then down", () => {
    vi.useFakeTimers();
    const { container } = render(
      <LegStatusDot side="them" up={false} degraded={false} />,
    );
    // A reconnect blip (MEE-159 backoff starts at 1.5s) must not strobe.
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS - 500); });
    expect(dotState(container, "them")).toBe("ok");
    act(() => { vi.advanceTimersByTime(600); });
    expect(dotState(container, "them")).toBe("down");
  });

  it("a never-up leg (null) gets the LONGER startup grace, not the down-debounce — an unknown leg is not a known-down leg (delta review)", () => {
    // A dual meeting's them WS + the server's second STT pipe can take more
    // than the 4s debounce to reach ready; a red flash at the start of a
    // healthy meeting would be a false alarm on every slow start. A leg
    // that has carried NOTHING deep into a live session is still called
    // down eventually — PCM flows continuously once the leg works.
    vi.useFakeTimers();
    const { container } = render(
      <LegStatusDot side="you" up={null} degraded={false} />,
    );
    expect(dotState(container, "you")).toBe("ok");
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS + 100); });
    expect(dotState(container, "you")).toBe("ok"); // no cold-start flash
    act(() => {
      vi.advanceTimersByTime(LEG_STARTUP_GRACE_MS - LEG_DOWN_DEBOUNCE_MS + 100);
    });
    expect(dotState(container, "you")).toBe("down");
  });

  it("a KNOWN-down leg (false) keeps the short debounce — grace is for the unknown state only", () => {
    vi.useFakeTimers();
    const { container } = render(
      <LegStatusDot side="them" up={false} degraded={false} />,
    );
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS + 100); });
    expect(dotState(container, "them")).toBe("down");
  });

  it("recovery from a SHOWN down is instant", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <LegStatusDot side="them" up={false} degraded={false} />,
    );
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS + 100); });
    expect(dotState(container, "them")).toBe("down");
    rerender(<LegStatusDot side="them" up={true} degraded={false} />);
    expect(dotState(container, "them")).toBe("ok");
  });

  it("a blip that recovers INSIDE the debounce window disarms the pending timer — the dot must not latch red later (review: the cleanup is load-bearing)", () => {
    // The first version of this test advanced past the debounce BEFORE
    // flipping up, so the timer had already fired and `return () =>
    // clearTimeout(t)` could be deleted with everything green. Here the
    // timer is genuinely pending at the flip: without the cleanup it fires
    // while up===true, the effect (deps [up]) never re-runs, and the dot
    // shows red for the rest of the meeting on a healthy leg.
    vi.useFakeTimers();
    const { container, rerender } = render(
      <LegStatusDot side="them" up={false} degraded={false} />,
    );
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS - 2000); });
    expect(dotState(container, "them")).toBe("ok"); // still inside the window
    rerender(<LegStatusDot side="them" up={true} degraded={false} />);
    expect(dotState(container, "them")).toBe("ok");
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS * 3); });
    expect(dotState(container, "them")).toBe("ok");
  });

  // ── amber channel: onset instant, CLEAR debounced (review item 6) ──
  // Against a MEE-163 server a flapping leg broadcasts recovered on every
  // pipe start and degraded on every death; an instant clear would strobe
  // amber↔green at the flap rate — the exact strobing the down-debounce
  // exists to prevent, arriving through the other input. This also covers
  // the audio-then-die-every-cycle flap the reviewer raised: the socket
  // side stays below the down-debounce forever, but the amber side now
  // holds through the flap instead of blinking green.

  it("degraded onset is INSTANT", () => {
    const { container, rerender } = render(
      <LegStatusDot side="them" up={true} degraded={false} />,
    );
    rerender(<LegStatusDot side="them" up={true} degraded={true} />);
    expect(dotState(container, "them")).toBe("degraded");
  });

  it("degraded CLEAR is debounced: recovered shows only after the window", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <LegStatusDot side="them" up={true} degraded={true} />,
    );
    expect(dotState(container, "them")).toBe("degraded");
    rerender(<LegStatusDot side="them" up={true} degraded={false} />);
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS - 500); });
    expect(dotState(container, "them")).toBe("degraded"); // still amber
    act(() => { vi.advanceTimersByTime(600); });
    expect(dotState(container, "them")).toBe("ok");
  });

  it("a degrade flap (true→false→true inside the window) holds amber and never blinks green", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <LegStatusDot side="them" up={true} degraded={true} />,
    );
    rerender(<LegStatusDot side="them" up={true} degraded={false} />);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(dotState(container, "them")).toBe("degraded");
    rerender(<LegStatusDot side="them" up={true} degraded={true} />);
    // The pending clear-timer must be disarmed by the re-onset: without the
    // effect cleanup it fires later while degraded===true and the dot shows
    // green over a degraded leg with nothing left to correct it.
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS * 3); });
    expect(dotState(container, "them")).toBe("degraded");
  });

  it("down outranks degraded — transport death is the stronger claim", () => {
    vi.useFakeTimers();
    const { container } = render(
      <LegStatusDot side="them" up={false} degraded={true} />,
    );
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS + 100); });
    expect(dotState(container, "them")).toBe("down");
  });

  // ── muted: the OS took the microphone (MEE-227) ──
  // Not a network guess and not the user's mute button: the UA says the mic
  // source stopped supplying audio. Onset and clear are both INSTANT — there
  // is nothing to debounce in an OS fact, and once the user has taken the
  // device back the dot must stop accusing them immediately.

  it("muted onset is INSTANT and carries its own sr text", () => {
    const { container } = render(
      <LegStatusDot side="you" up={true} degraded={false} muted={true} />,
    );
    expect(dotState(container, "you")).toBe("muted");
    expect(container.querySelector(".sr-only")?.textContent).toBe("Your microphone: muted");
    // Colour is never the only signal: the fourth state needs the fourth
    // SILHOUETTE, or muted and degraded are the same amber pixel. The bar owns
    // its OWN box — `size-2` must not be emitted beside it. twMerge does not
    // collapse `size-2 h-0.5 w-2` (it only merges the other way), so with both
    // classes present the 8×2 bar exists purely at the mercy of which rule
    // Tailwind happens to emit last. That is a cascade accident, not a design.
    expect(glyphClass(container, "you")).toContain("h-0.5");
    expect(glyphClass(container, "you")).toContain("w-2");
    expect(glyphClass(container, "you")).not.toContain("rotate-45");
    expect(glyphClass(container, "you")).not.toContain("size-2");
  });

  it("muted CLEAR is instant too — no debounce to sit through once the mic is back", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <LegStatusDot side="you" up={true} degraded={false} muted={true} />,
    );
    expect(dotState(container, "you")).toBe("muted");
    rerender(<LegStatusDot side="you" up={true} degraded={false} muted={false} />);
    // No timer advanced: the dot is already green.
    expect(dotState(container, "you")).toBe("ok");
  });

  it("muted outranks degraded — a silenced mic is certain and actionable, a remote degrade is a guess", () => {
    const { container } = render(
      <LegStatusDot side="you" up={true} degraded={true} muted={true} />,
    );
    expect(dotState(container, "you")).toBe("muted");
  });

  it("down outranks muted — a dead transport makes every other claim stale", () => {
    vi.useFakeTimers();
    const { container } = render(
      <LegStatusDot side="you" up={false} degraded={false} muted={true} />,
    );
    // Before the debounce the mute is the strongest thing known.
    expect(dotState(container, "you")).toBe("muted");
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS + 100); });
    expect(dotState(container, "you")).toBe("down");
  });

  it("omitting `muted` leaves the three existing states exactly as they were", () => {
    const { container } = render(
      <LegStatusDot side="them" up={true} degraded={false} />,
    );
    expect(dotState(container, "them")).toBe("ok");
  });
});

describe("legDegraded", () => {
  const legs = (you: boolean, them: boolean, unattributed: boolean) =>
    ({ you, them, unattributed });

  it("attributed degradation marks only its own leg (MEE-163 servers)", () => {
    expect(legDegraded(legs(false, true, false), "them")).toBe(true);
    expect(legDegraded(legs(false, true, false), "you")).toBe(false);
  });

  it("an UNATTRIBUTED degrade (pre-MEE-163 speakerless frame) means 'possibly this leg' for every leg — matching the banner instead of contradicting it", () => {
    expect(legDegraded(legs(false, false, true), "you")).toBe(true);
    expect(legDegraded(legs(false, false, true), "them")).toBe(true);
  });

  it("no degradation anywhere: false for both legs", () => {
    expect(legDegraded(legs(false, false, false), "you")).toBe(false);
    expect(legDegraded(legs(false, false, false), "them")).toBe(false);
  });
});
