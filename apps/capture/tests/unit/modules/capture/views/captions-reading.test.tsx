/* @vitest-environment jsdom */
// The live text is what a person reads during a meeting: the original at full strength when nothing is translated, who
// spoke as a coloured mark, and a list that stays where the person scrolled to instead of jumping to the bottom.
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { CaptionsSection } from "@/modules/capture/views/captions";
import type { Captions } from "@arvid/core/hooks/useCaptions";

afterEach(() => cleanup());

type Line = Captions["history"][number];
function captions(history: Line[]): Captions {
  return {
    source: { text: "", isFinal: true },
    translations: {},
    history,
    summaries: [],
    finalsCount: 0,
    translationFrames: 0,
    phase: "live",
    endReason: null,
    sttDegraded: false,
    sttDegradedLegs: { you: false, them: false, unattributed: false },
    sttDegradedEpisodes: 0,
    orphanInterimDrops: 0,
  };
}
const said = (text: string, ts: number, speaker?: "you" | "them"): Line => ({ kind: "source", text, ts, ...(speaker ? { speaker } : {}) }) as Line;

const words = (text: string) => screen.getByText(text);

describe("live text: how it reads", () => {
  it("the original is at full strength when nothing is translated", () => {
    renderInShell(<CaptionsSection captions={captions([said("Mars går fint.", 1, "you")])} isLive />);
    expect(words("Mars går fint.").className).toContain("text-foreground");
    expect(words("Mars går fint.").className).not.toContain("text-foreground/55");
  });

  it("with a translation, the original sits back and the translation is full strength", () => {
    const lines = [said("Mars går fint.", 1, "you"), { kind: "translation", text: "March is fine.", ts: 2, lang: "en" } as Line];
    renderInShell(<CaptionsSection captions={captions(lines)} isLive />);
    expect(words("Mars går fint.").className).toContain("text-foreground/55");
    expect(words("March is fine.").className).not.toContain("text-foreground/55");
  });

  it("keeps a single unfilled speaker label in the margin for each turn", () => {
    const lines = [said("One", 1, "you"), said("Two", 2, "you"), said("Three", 3, "them"), said("Four", 4, "you")];
    const { container } = renderInShell(<CaptionsSection captions={captions(lines)} isLive />);
    const marks = [...container.querySelectorAll("[data-slot=speaker-mark]")];
    expect(marks.map((mark) => mark.textContent)).toEqual(["You", "Them", "You"]);
    for (const mark of marks) expect(mark.className).not.toMatch(/(^|\s)bg-/);
    expect(marks[0].nextElementSibling?.textContent).toBe("OneTwo");
  });

  it("who spoke is a mark with a word, You or Them", () => {
    const { container } = renderInShell(<CaptionsSection captions={captions([said("a", 1, "you"), said("b", 2, "them")])} isLive />);
    const marks = [...container.querySelectorAll("[data-slot=speaker-mark]")];
    expect(marks.map((m) => [m.getAttribute("data-speaker"), m.textContent])).toEqual([["you", "You"], ["them", "Them"]]);
  });
});

describe("live text: following the newest line", () => {
  function sized(el: HTMLElement) {
    // jsdom has no layout: give the list a height and a content height.
    Object.defineProperty(el, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => 1000 });
  }

  it("follows the newest line while the person is at the bottom", () => {
    const { container, rerender } = renderInShell(<CaptionsSection captions={captions([said("a", 1)])} isLive />);
    const list = container.querySelector<HTMLElement>("[data-slot=captions-scroll]")!;
    sized(list);
    rerender(<CaptionsSection captions={captions([said("a", 1), said("b", 2)])} isLive />);
    expect(list.scrollTop).toBe(1000);
    expect(screen.queryByText("↓ Latest")).toBeNull();
  });

  it("keeps following when a full history replaces the oldest line", () => {
    const { container, rerender } = renderInShell(<CaptionsSection captions={captions([said("a", 1)])} isLive />);
    const list = container.querySelector<HTMLElement>("[data-slot=captions-scroll]")!;
    sized(list);
    rerender(<CaptionsSection captions={captions([said("b", 2)])} isLive />);
    expect(list.scrollTop).toBe(1000);
  });

  it("stays still when the person has scrolled up, and Latest brings them back", () => {
    const { container, rerender } = renderInShell(<CaptionsSection captions={captions([said("a", 1)])} isLive />);
    const list = container.querySelector<HTMLElement>("[data-slot=captions-scroll]")!;
    sized(list);
    list.scrollTop = 300;
    fireEvent.scroll(list);
    rerender(<CaptionsSection captions={captions([said("a", 1), said("b", 2)])} isLive />);
    expect(list.scrollTop).toBe(300);
    act(() => { fireEvent.click(screen.getByText("↓ Latest")); });
    expect(list.scrollTop).toBe(1000);
    expect(screen.queryByText("↓ Latest")).toBeNull();
  });
});
