// @vitest-environment jsdom
// The notes page's bottom bar ("Notes saved") keeps its height to the pixel with the "Open in…" button at its right
// end: one fixed height (33 px, today's 8 + 16 + 8 and the 1-px line above it), its content centred, no padding a
// 24-px button could grow, and no wrap; the status words never wrap and never give way, and what sits at the right is
// in a part that may shrink. Without tabs the card is as before: the scroll area keeps today's classes.
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { NotesSection } from "@/modules/capture/views/notes";

afterEach(() => { cleanup(); });

const STATUS = "Notes saved";
function page(barEnd?: ReactNode) {
  renderInShell(
    <NotesSection details={{ name: "Kundemøte Fjordlys", participants: "", topic: "", references: "" }} onDetails={vi.fn()}
      titleLocked={false} notes={[]} onNotes={vi.fn()} onFlush={vi.fn()} statusLine={STATUS} barEnd={barEnd} />,
  );
  const section = screen.getByRole("textbox", { name: /meeting title/i }).closest("section")!;
  return { section, bar: section.lastElementChild as HTMLElement, status: screen.getByText(STATUS) };
}
const classes = (el: Element) => el.className.split(/\s+/).filter(Boolean);

describe("the notes page's bottom bar", () => {
  it("has one fixed height, its content centred, and never wraps, with and without what sits at its right", () => {
    for (const end of [undefined, <button type="button">Open in…</button>]) {
      const { bar, status } = page(end);
      expect(classes(bar)).toEqual(expect.arrayContaining(["flex", "h-[33px]", "shrink-0", "items-center", "border-t"]));
      for (const never of ["py-2", "flex-wrap", "h-auto"]) expect(classes(bar), never).not.toContain(never);
      expect(status.parentElement).toBe(bar);
      expect(classes(status)).toEqual(expect.arrayContaining(["shrink-0", "whitespace-nowrap"]));
      cleanup();
    }
  });

  it("what sits at its right comes after the status words, in a part that may shrink", () => {
    const { bar, status } = page(<button type="button">Open in…</button>);
    const end = screen.getByRole("button", { name: "Open in…" }).parentElement!;
    expect(end.parentElement).toBe(bar);
    expect(status.nextElementSibling).toBe(end);
    expect(classes(end)).toEqual(expect.arrayContaining(["min-w-0", "flex-1", "justify-end"]));
  });

  it("without tabs the card is as before: the scroll area keeps today's classes and nothing sits above it", () => {
    const { section } = page();
    expect(classes(section.firstElementChild!).sort()).toEqual(["flex-1", "min-h-0", "overflow-y-auto", "pb-6", "pt-8", "px-9"].sort());
    expect(section.children).toHaveLength(2);
    expect(screen.queryByRole("tablist")).toBeNull();
  });
});
