// @vitest-environment jsdom
// The main window's image row stays short (Ruling 31): it shows the lines it
// is given (the meeting view gives it the latest 3), the link "All N images"
// when the meeting has more than 3, and no scroll box; its list keeps one
// height whatever the count, so Notes keep their place.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { VisualsSection } from "@/modules/capture/views/visuals";
import type { VisualEntry } from "@/modules/capture/lib/visualContext";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

afterEach(() => { cleanup(); });

const AT = new Date(2026, 8, 8, 10, 42, 13);
const e = (n: number): VisualEntry => ({ id: `v${n}`, file: `photo_0${n}.png`, takenAt: AT, source: "paste", status: "described", text: `Photo ${n}.` });
function row(entries: VisualEntry[], total: number) {
  const onAll = vi.fn();
  const utils = renderInShell(<VisualsSection entries={entries} total={total} onAll={onAll} enabled onImage={() => true} onCamera={vi.fn()} onScreenshot={vi.fn()} />);
  return { onAll, ...utils };
}
const SCROLL = /\boverflow-(y-|x-)?(auto|scroll)\b/;

describe("the short row", () => {
  it("3 images of 3: three lines and no link", () => {
    row([e(1), e(2), e(3)], 3);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /^All \d+ images$/ })).toBeNull();
  });

  it("the latest 3 of 12: three lines and 'All 12 images', which opens the larger view once", () => {
    const r = row([e(7), e(8), e(9)], 12);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "All 12 images" }));
    expect(r.onAll).toHaveBeenCalledTimes(1);
  });

  it("4 images: the link counts all 4", () => {
    row([e(2), e(3), e(4)], 4);
    expect(screen.getByRole("button", { name: "All 4 images" })).not.toBeNull();
  });

  it("no scroll box anywhere in the row", () => {
    const { container } = row([e(1), e(2), e(3)], 12);
    for (const el of Array.from(container.querySelectorAll("*"))) expect(el.getAttribute("class") ?? "").not.toMatch(SCROLL);
  });

  it("the list keeps one height whatever the count: the same element and classes for 1, 2 and 3 lines, with or without the link", () => {
    const classes: string[] = [];
    for (const [entries, total] of [[[e(1)], 1], [[e(1), e(2)], 2], [[e(1), e(2), e(3)], 3], [[e(4), e(5), e(6)], 9]] as const) {
      row([...entries], total);
      classes.push(screen.getByRole("list").getAttribute("class") ?? "");
      cleanup();
    }
    expect(new Set(classes).size).toBe(1);
    expect(classes[0]).toMatch(/\bh-/);
  });

  it("the link's words in English and Norwegian (authored, not switched on)", () => {
    const table = { en: en as Record<string, string>, nb: nb as Record<string, string> };
    expect([table.en["capture.visual.allImages"], table.nb["capture.visual.allImages"]]).toEqual(["All {count} images", "Alle {count} bilder"]);
  });
});
