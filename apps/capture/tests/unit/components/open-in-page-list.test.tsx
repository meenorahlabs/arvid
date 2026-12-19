// @vitest-environment jsdom
// "Open in…" on a finished meeting's page (components/blocks/open-in-menu.tsx, `placement="down"`): the same view as
// on the notes bar, its list a layer inside the button's own wrapper that opens downward and right-aligned, as wide as
// its longest line and at least as wide as the button, its room from the button down to the window's bottom; the main
// window's keys and words. Without the placement the main window's list opens upward, as on the notes bar, and the
// panel keeps its own list, downward and as wide as its row.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { OpenInMenu } from "@/components/blocks/open-in-menu";
import { makeT } from "@/shell/services";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const list = () => screen.queryByRole("menu");
const items = () => Array.from(list()!.querySelectorAll<HTMLElement>('[role^="menuitem"]'));

describe("the list on a meeting's page", () => {
  it("opens downward and right-aligned, a layer inside the button's own wrapper, never in the flow, with the room down to the window's bottom", () => {
    const { container } = render(
      <div>
        <p>Elsewhere</p>
        <OpenInMenu t={makeT("en")} placement="down" assistants={["claude", "cowork", "codex"]} chosen="claude" onOpen={vi.fn()} onHowTo={vi.fn()} />
      </div>,
    );
    const arrow = screen.getByRole("button", { name: "Choose another assistant" });
    fireEvent.click(arrow);
    const wrapper = list()!.parentElement!;
    expect(wrapper.classList.contains("relative")).toBe(true);
    expect(wrapper.contains(arrow)).toBe(true);
    expect(container.contains(list())).toBe(true);
    const classes = list()!.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["absolute", "right-0", "top-full", "z-20", "w-max", "min-w-full"]));
    expect(classes.filter((c) => c === "bottom-full" || c === "w-full")).toEqual([]);
    // jsdom lays nothing out: the wrapper's bottom is 0, so the room is the window's height less 8.
    expect(list()!.style.maxHeight).toBe(`${window.innerHeight - 8}px`);
  });

  it("has the main window's keys and words: Enter opens it on the first line, End goes to How to add it, Esc closes it and gives focus back, a pick reports its key", () => {
    const onOpen = vi.fn();
    render(<OpenInMenu t={makeT("en")} placement="down" assistants={["claude", "cowork", "codex"]} chosen={null} onOpen={onOpen} onHowTo={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Open in…" });
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
    expect(document.activeElement).toBe(items()[0]);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement!.textContent).toBe("How to add it");
    expect(list()!.lastElementChild!.textContent).toBe("Needs the Arvid plugin · How to add it");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect([list(), document.activeElement]).toEqual([null, button]);
    fireEvent.click(button);
    fireEvent.click(within(list()!).getByRole("menuitemradio", { name: "Cowork" }));
    expect(onOpen.mock.calls).toEqual([["cowork"]]);
    expect(list()).toBeNull();
  });

  it("without the placement the main window's list opens upward, as on the notes bar, and the panel keeps its own", () => {
    render(<OpenInMenu t={makeT("en")} assistants={["claude"]} chosen={null} onOpen={vi.fn()} onHowTo={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    expect(list()!.className.split(/\s+/)).toEqual(expect.arrayContaining(["absolute", "right-0", "bottom-full"]));
    cleanup();
    render(<OpenInMenu t={makeT("en")} panel placement="down" assistants={["claude"]} chosen={null} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    expect(list()!.className.split(/\s+/)).toEqual(expect.arrayContaining(["top-full", "w-full", "min-w-[min(13.75rem,100cqw)]"]));
  });
});
