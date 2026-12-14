/* @vitest-environment jsdom */
// The leg dot's screen-reader text, which is also what a copy of the page
// carries: the side in plain words ("Your microphone", "The call's sound") and
// its state in plain words ("working", "muted", "partly heard", "not heard"),
// never "leg" or a state's code name. The dot's states and timings are
// leg-status-dot.test.tsx's.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { LEG_DOWN_DEBOUNCE_MS, LegStatusDot } from "@/components/blocks/leg-status-dot";

afterEach(() => { cleanup(); vi.useRealTimers(); });
const sr = (c: HTMLElement) => c.querySelector(".sr-only")?.textContent ?? "";

describe("LegStatusDot: plain screen-reader words", () => {
  it("working, muted and partly heard, on both sides", () => {
    const rows: Array<[Parameters<typeof LegStatusDot>[0], string]> = [
      [{ side: "you", up: true, degraded: false }, "Your microphone: working"],
      [{ side: "them", up: true, degraded: false }, "The call's sound: working"],
      [{ side: "you", up: true, degraded: false, muted: true }, "Your microphone: muted"],
      [{ side: "you", up: true, degraded: true }, "Your microphone: partly heard"],
      [{ side: "them", up: true, degraded: true }, "The call's sound: partly heard"],
    ];
    for (const [props, words] of rows) {
      const { container, unmount } = render(<LegStatusDot {...props} />);
      expect(sr(container), words).toBe(words);
      expect(sr(container)).not.toMatch(/leg|\bok\b|degraded|down/);
      unmount();
    }
  });

  it("not heard, once a side has been down past the debounce", () => {
    vi.useFakeTimers();
    const { container } = render(<LegStatusDot side="them" up={false} degraded={false} />);
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS + 1); });
    expect(sr(container)).toBe("The call's sound: not heard");
  });
});
