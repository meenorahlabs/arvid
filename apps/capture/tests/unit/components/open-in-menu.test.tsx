// @vitest-environment jsdom
// The "Open in…" button and its list (views/open-in-menu.tsx), one view for the main window's notes bar and the
// meeting panel's row. Without a remembered choice it is one button, "Open in…", that opens the list; with one that
// main offers now it is two: "Open in Claude", which opens it with one click (its hover words say it opens Claude with
// this meeting), and a small arrow, "Choose another assistant", that opens the list. The list is a
// menu: the offered assistants in the table's order, the remembered one ticked, a thin line, then the plugin line; in
// the main window "How to add it" is its last item. It is a layer inside the button's own wrapper, never in the page's
// flow and never a portal, so opening it moves nothing: upward and right-aligned in the main window, downward and as
// wide as the panel in the panel. It closes on a pick, a second click on the arrow, a press elsewhere, a change of the
// panel's tab, and when the button goes dead. In the main window the keys work as in any menu; in the panel opening
// moves no focus. The plugin words beside the button in the main window are never cut mid-sentence: the whole line,
// else "How to add it" alone with the whole sentence as its hover words, else nothing.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { OpenInMenu, PluginWords, pluginStep } from "@/components/blocks/open-in-menu";
import type { AssistantKey } from "@/lib/assistantLink";
import { makeT, type Locale } from "@/shell/services";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const HOVER = "Opens Claude with this meeting, so you can ask about it.";
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../src/components/blocks/open-in-menu.tsx");

type Over = { panel?: boolean; assistants?: AssistantKey[]; chosen?: AssistantKey | null; disabled?: boolean; closeOn?: unknown; locale?: Locale };
function menu(over: Over = {}) {
  const onOpen = vi.fn();
  const onHowTo = vi.fn();
  const el = (o: Over) => (
    <div>
      <p>Elsewhere</p>
      <OpenInMenu t={makeT(o.locale ?? "en")} panel={o.panel ?? false} assistants={o.assistants ?? ["claude", "cowork", "codex"]}
        chosen={o.chosen ?? null} disabled={o.disabled ?? false} closeOn={o.closeOn} onOpen={onOpen}
        onHowTo={o.panel ? undefined : onHowTo} />
    </div>
  );
  const r = render(el(over));
  return { onOpen, onHowTo, container: r.container, rerender: (o: Over) => r.rerender(el({ ...over, ...o })) };
}
const list = () => screen.queryByRole("menu");
const lines = () => within(list()!).getAllByRole("menuitemradio");
const items = () => Array.from(list()!.querySelectorAll<HTMLElement>('[role^="menuitem"]'));

describe("the Open in… button", () => {
  it("with no choice, one button Open in… opens a menu: the offered assistants in the table's order, none ticked, a thin line, then the plugin line with How to add it last", () => {
    const m = menu();
    const button = screen.getByRole("button", { name: "Open in…" });
    expect([button.getAttribute("aria-haspopup"), button.getAttribute("aria-expanded")]).toEqual(["menu", "false"]);
    expect(screen.queryByRole("button", { name: "Choose another assistant" })).toBeNull();
    expect(list()).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-controls")).toBe(list()!.id);
    expect(list()!.getAttribute("aria-label")).toBe("Open in…");
    expect(lines().map((l) => [l.textContent, l.getAttribute("aria-checked")])).toEqual([["Claude", "false"], ["Cowork", "false"], ["Codex", "false"]]);
    expect(within(list()!).getByRole("separator")).not.toBeNull();
    expect(items().at(-1)!.getAttribute("role")).toBe("menuitem");
    expect(items().at(-1)!.textContent).toBe("How to add it");
    expect(list()!.lastElementChild!.textContent).toBe("Needs the Arvid plugin · How to add it");
    expect(m.onOpen).not.toHaveBeenCalled();
  });

  it("with a choice that is offered, Open in Claude opens it with one click and no list; the arrow, Choose another assistant, opens the list with Claude ticked", () => {
    const m = menu({ chosen: "claude" });
    const left = screen.getByRole("button", { name: "Open in Claude" });
    expect(left.getAttribute("title")).toBe(HOVER);
    expect(left.getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(left);
    expect(m.onOpen.mock.calls).toEqual([["claude"]]);
    expect(list()).toBeNull();
    const arrow = screen.getByRole("button", { name: "Choose another assistant" });
    expect([arrow.getAttribute("aria-haspopup"), arrow.getAttribute("aria-expanded")]).toEqual(["menu", "false"]);
    fireEvent.click(arrow);
    expect(arrow.getAttribute("aria-expanded")).toBe("true");
    expect(lines().map((l) => l.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(m.onOpen).toHaveBeenCalledTimes(1);
  });

  it("a choice that is not offered now is no choice: the button says Open in…", () => {
    menu({ assistants: ["claude", "cowork"], chosen: "codex" });
    expect(screen.getByRole("button", { name: "Open in…" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Open in Codex" })).toBeNull();
  });

  it("the list is a layer inside the button's own wrapper, never in the flow or a portal: upward and right-aligned in the main window, downward and full width in the panel, above what follows", () => {
    const m = menu();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    const wrapper = list()!.parentElement!;
    expect(wrapper.classList.contains("relative")).toBe(true);
    expect(wrapper.contains(screen.getByRole("button", { name: "Open in…" }))).toBe(true);
    expect(m.container.contains(list())).toBe(true);
    expect(list()!.className.split(/\s+/)).toEqual(expect.arrayContaining(["absolute", "right-0", "bottom-full", "z-20"]));
    cleanup();
    menu({ panel: true });
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    expect(list()!.parentElement!.classList.contains("relative")).toBe(true);
    expect(list()!.className.split(/\s+/)).toEqual(expect.arrayContaining(["absolute", "right-0", "top-full", "z-20", "w-full", "min-w-[min(13.75rem,100cqw)]"]));
  });

  it("a pick reports its key once and closes the list; How to add it reports once and closes it", () => {
    const m = menu();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    fireEvent.click(within(list()!).getByRole("menuitemradio", { name: "Cowork" }));
    expect(m.onOpen.mock.calls).toEqual([["cowork"]]);
    expect(list()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    fireEvent.click(within(list()!).getByRole("menuitem", { name: "How to add it" }));
    expect(m.onHowTo).toHaveBeenCalledTimes(1);
    expect(list()).toBeNull();
    expect(m.onOpen).toHaveBeenCalledTimes(1);
  });

  it("the list closes on a second click on the arrow, a press elsewhere, a change of closeOn, and when the button goes dead", () => {
    const m = menu({ closeOn: "samtale" });
    const button = () => screen.getByRole("button", { name: "Open in…" });
    fireEvent.click(button());
    fireEvent.click(button());
    expect(list()).toBeNull();
    fireEvent.click(button());
    fireEvent.pointerDown(within(list()!).getByRole("menuitemradio", { name: "Claude" }));
    expect(list()).not.toBeNull();
    fireEvent.pointerDown(screen.getByText("Elsewhere"));
    expect(list()).toBeNull();
    fireEvent.click(button());
    m.rerender({ closeOn: "notater" });
    expect(list()).toBeNull();
    fireEvent.click(button());
    m.rerender({ closeOn: "notater", disabled: true });
    expect(list()).toBeNull();
    expect((button() as HTMLButtonElement).disabled).toBe(true);
    expect(m.onOpen).not.toHaveBeenCalled();
  });

  it("in the main window, Enter, Space or Down on the arrow open the list with focus on the first line; Down and Up go round, Home and End jump, Enter chooses, Esc closes and gives focus back, Tab closes", () => {
    const m = menu({ chosen: "cowork" });
    const arrow = screen.getByRole("button", { name: "Choose another assistant" });
    for (const key of ["Enter", " ", "ArrowDown"]) {
      arrow.focus();
      fireEvent.keyDown(arrow, { key });
      // Space's key-up is held back too: an engine clicks the button on it, which would shut the list again.
      if (key === " ") expect(fireEvent.keyUp(arrow, { key }), "Space's key-up").toBe(false);
      expect(list(), key).not.toBeNull();
      expect(document.activeElement, key).toBe(lines()[0]);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(list(), key).toBeNull();
      expect(document.activeElement, key).toBe(arrow);
    }
    fireEvent.keyDown(arrow, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items()[1]);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(items().at(-1));
    expect(document.activeElement!.textContent).toBe("How to add it");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items()[0]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(items().at(-1));
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(items()[0]);
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(list()).toBeNull();
    expect(m.onOpen).not.toHaveBeenCalled();
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(m.onOpen.mock.calls).toEqual([["cowork"]]);
    expect(list()).toBeNull();
  });

  it("in the panel the list opens with no focus moved, by a click or a key, its lines take one click, and its plugin line has no link", () => {
    const m = menu({ panel: true, chosen: "claude" });
    (document.activeElement as HTMLElement | null)?.blur();
    const before = document.activeElement;
    fireEvent.click(screen.getByRole("button", { name: "Choose another assistant" }));
    expect(document.activeElement).toBe(before);
    fireEvent.click(within(list()!).getByRole("menuitemradio", { name: "Cowork" }));
    expect(m.onOpen.mock.calls).toEqual([["cowork"]]);
    expect(document.activeElement).toBe(before);
    fireEvent.keyDown(screen.getByRole("button", { name: "Choose another assistant" }), { key: "ArrowDown" });
    expect(list()).not.toBeNull();
    expect(document.activeElement).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Choose another assistant" }));
    expect(list()).toBeNull();
    // Space on the arrow opens the list and its key-up is held back, so the engine's click on key-up cannot shut it.
    fireEvent.keyDown(screen.getByRole("button", { name: "Choose another assistant" }), { key: " " });
    expect(fireEvent.keyUp(screen.getByRole("button", { name: "Choose another assistant" }), { key: " " }), "Space's key-up").toBe(false);
    expect(list()).not.toBeNull();
    expect(document.activeElement).toBe(before);
    expect(within(list()!).queryByRole("menuitem")).toBeNull();
    expect(list()!.lastElementChild!.textContent).toBe("Needs the Arvid plugin");
  });

  it("draws nothing when no assistant is offered", () => {
    menu({ assistants: [] });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("speaks Norwegian", () => {
    menu({ locale: "nb" });
    fireEvent.click(screen.getByRole("button", { name: "Åpne i…" }));
    expect(list()!.lastElementChild!.textContent).toBe("Trenger Arvid-tillegget · Slik legger du det til");
    cleanup();
    menu({ locale: "nb", chosen: "claude" });
    expect(screen.getByRole("button", { name: "Åpne i Claude" }).getAttribute("title"))
      .toBe("Åpner Claude med dette møtet, så du kan spørre om det.");
    expect(screen.getByRole("button", { name: "Velg en annen assistent" })).not.toBeNull();
  });
});

describe("the plugin words beside it", () => {
  it("pluginStep: the whole line when it fits to the pixel, else How to add it alone when that fits, else nothing", () => {
    expect(pluginStep(300, 300, 90)).toBe("whole");
    expect(pluginStep(299, 300, 90)).toBe("link");
    expect(pluginStep(90, 300, 90)).toBe("link");
    expect(pluginStep(89, 300, 90)).toBe("none");
    expect(pluginStep(0, 0, 0)).toBe("whole");
  });

  it("are whole sentences, never cut: the whole line with its link, or the link alone with the whole sentence as its hover words, or nothing", () => {
    const onHowTo = vi.fn();
    const words = (room: number, locale: Locale = "en") => {
      cleanup();
      render(<PluginWords t={makeT(locale)} onHowTo={onHowTo} measure={() => ({ room, whole: 300, link: 90 })} />);
      return document.querySelector<HTMLElement>("[data-plugin-words]");
    };
    const whole = words(300)!;
    expect(whole.textContent).toBe("Needs the Arvid plugin · How to add it");
    fireEvent.click(within(whole).getByRole("button", { name: "How to add it" }));
    expect(onHowTo).toHaveBeenCalledTimes(1);
    expect(words(120)!.textContent).toBe("How to add it");
    expect(screen.getByRole("button", { name: "How to add it" }).getAttribute("title")).toBe("Needs the Arvid plugin · How to add it");
    expect(words(80)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(words(120, "nb")!.textContent).toBe("Slik legger du det til");
    expect(screen.getByRole("button", { name: "Slik legger du det til" }).getAttribute("title")).toBe("Trenger Arvid-tillegget · Slik legger du det til");
    expect(readFileSync(SRC, "utf8")).not.toMatch(/\btruncate\b|text-ellipsis|line-clamp/);
  });

  it("is hand-written: no menu library, no portal, no command, the plugin's name only from the build", () => {
    const src = readFileSync(SRC, "utf8");
    expect(src).toContain("PLUGIN.name");
    expect(src).not.toMatch(/createPortal|DropdownMenu|radix-ui|@radix-ui|["'`]Arvid( Staging)?["'`]|assistant_open|assistant_links_get|onKeyboard/);
  });
});

describe("the two-part button's own click", () => {
  it("Open in Claude, clicked while the list is open, opens Claude once and closes the list, in the main window and the panel", () => {
    for (const panel of [false, true]) {
      const m = menu({ panel, chosen: "claude" });
      fireEvent.click(screen.getByRole("button", { name: "Choose another assistant" }));
      expect(list()).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Open in Claude" }));
      expect(m.onOpen.mock.calls).toEqual([["claude"]]);
      expect(list()).toBeNull();
      cleanup();
    }
  });
});

describe("the plugin words when the fonts arrive", () => {
  it("measure again once the fonts are ready and each time more fonts finish loading, and no more once gone", async () => {
    let ready: () => void = () => {};
    const fonts = Object.assign(new EventTarget(), { ready: new Promise<void>((r) => { ready = r; }) });
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    try {
      let whole = 300; // the stand-in font's width, wider than the room
      const measure = vi.fn(() => ({ room: 262, whole, link: 73 }));
      const r = render(<PluginWords t={makeT("en")} onHowTo={vi.fn()} measure={measure} />);
      const step = () => document.querySelector("[data-plugin-words]")?.getAttribute("data-plugin-words") ?? "none";
      expect(step()).toBe("link");
      whole = 251; // the real font: the whole line fits
      await act(async () => { ready(); await fonts.ready; });
      expect(step()).toBe("whole");
      whole = 300;
      act(() => { fonts.dispatchEvent(new Event("loadingdone")); });
      expect(step()).toBe("link");
      r.unmount();
      const calls = measure.mock.calls.length;
      fonts.dispatchEvent(new Event("loadingdone"));
      expect(measure.mock.calls.length).toBe(calls);
    } finally {
      delete (document as { fonts?: unknown }).fonts;
    }
  });
});
