// The dot on the transcript tab (lib/transcriptDot.ts) says what the transcript's words are doing, not the microphone:
// grey while the meeting is live and nothing is said yet; green and pulsing while words come in (a new line or a change
// to the line still forming, within the last 3 seconds); green and still after that; amber where part of what is said
// is not being written down; and no dot once the meeting is not live (after Stop).
import { describe, expect, it } from "vitest";
import { transcriptDot, type DotState } from "@/modules/capture/lib/transcriptDot";

const T0 = 1_797_498_360_000;
const dot = (over: Partial<Parameters<typeof transcriptDot>[0]> = {}): DotState =>
  transcriptDot({ live: true, degraded: false, lines: 0, forming: "", changedAt: null, now: T0, ...over });

describe("the transcript's dot", () => {
  it("live with nothing said yet: waiting (grey)", () => {
    expect(dot()).toBe("waiting");
  });

  it("a forming line of spaces is nothing said", () => {
    expect(dot({ forming: "   " })).toBe("waiting");
  });

  it("words came in: incoming up to 2,999 ms after the last change, quiet from 3,000", () => {
    expect(dot({ lines: 1, changedAt: T0, now: T0 })).toBe("incoming");
    expect(dot({ lines: 1, changedAt: T0, now: T0 + 2_999 })).toBe("incoming");
    expect(dot({ lines: 1, changedAt: T0, now: T0 + 3_000 })).toBe("quiet");
  });

  it("a change to the line still forming counts as words coming in", () => {
    expect(dot({ forming: "Vi starter med", changedAt: T0, now: T0 + 10 })).toBe("incoming");
  });

  it("words before and none for 3 seconds: quiet, also with only a forming line, and with lines that were there before any change was seen", () => {
    expect(dot({ lines: 4, changedAt: T0 - 60_000 })).toBe("quiet");
    expect(dot({ forming: "Vi starter", changedAt: null })).toBe("quiet");
    expect(dot({ lines: 4, changedAt: null })).toBe("quiet");
  });

  it("part of what is said is not written down: degraded (amber), ahead of words coming in and of nothing said", () => {
    expect(dot({ degraded: true, lines: 1, changedAt: T0, now: T0 + 5 })).toBe("degraded");
    expect(dot({ degraded: true })).toBe("degraded");
  });

  it("not live (after Stop): none, whatever else holds", () => {
    expect(dot({ live: false })).toBe("none");
    expect(dot({ live: false, degraded: true, lines: 3, changedAt: T0, now: T0 + 1 })).toBe("none");
  });
});
