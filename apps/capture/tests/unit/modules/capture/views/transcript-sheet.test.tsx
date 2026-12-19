// @vitest-environment jsdom
// The meeting screen's work area (views/transcript-sheet.tsx). The notes card takes the whole width; wherever the
// transcript column used to show, a "Transcript" tab sits on the card's right edge, outside the card, with a dot that
// says what the transcript's words are doing. The tab, ⇧⌘T (Ctrl+Shift+T on Windows) or Enter on the tab opens the
// transcript as a sheet: beside the notes from an outer width of 904 px, with a draggable gap; over the right part of
// the notes below that, ending above the notes' bottom bar. A pointer click on the tab, on › or on the gap keeps the
// caret in the notes. Esc closes the over sheet from anywhere, unless something else took that Esc. The sheet is
// today's transcript (who spoke in the margin, "↓ Latest", the sentence when part of what is said is not written
// down, translation rows) under a header of its own, and it is not in the page while closed. Each meeting starts from
// the person's Settings choice: as the choice (`open: null`), the sheet shows beside the notes wherever the window is
// wide enough for beside and stays behind the tab otherwise, never over the notes, until the person opens or closes
// it. The work area measures its own box before the first paint, and a sheet already shown then has no slide.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { WorkArea, isSheetKey, sheetKeyLabel } from "@/modules/capture/views/transcript-sheet";
import { CaptionsSection } from "@/modules/capture/views/captions";
import { OpenInMenu } from "@/components/blocks/open-in-menu";
import { notesShare, sheetLayout } from "@/modules/capture/lib/sheetLayout";
import type { SheetState } from "@/modules/capture/hooks/useSheetState";
import { makeT, useShell } from "@/shell/services";
import type { Captions } from "@arvid/core/hooks/useCaptions";

type Line = Captions["history"][number];
function captions(history: Line[] = [], forming = "", degraded = false): Captions {
  return {
    source: { text: forming, isFinal: forming === "" },
    translations: {},
    history,
    summaries: [],
    finalsCount: history.length,
    translationFrames: 0,
    phase: "live",
    endReason: null,
    sttDegraded: degraded,
    sttDegradedLegs: { you: false, them: false, unattributed: false },
    sttDegradedEpisodes: 0,
    orphanInterimDrops: 0,
  };
}
const said = (text: string, ts: number, speaker?: "you" | "them"): Line => ({ kind: "source", text, ts, ...(speaker ? { speaker } : {}) }) as Line;
const LINES = [said("Vi starter med budsjettet.", 1, "them"), said("Greit, jeg har tallene.", 2, "you")];

// jsdom has no ResizeObserver: this one reports the width a test chooses, at once and on resize().
let WIDTH = 1400;
const observed: { el: Element; cb: ResizeObserverCallback; ro: object }[] = [];
const entry = (el: Element) => ({ target: el, borderBoxSize: [{ inlineSize: WIDTH, blockSize: 700 }], contentRect: { width: WIDTH, height: 700 } }) as unknown as ResizeObserverEntry;
class FakeResizeObserver {
  private readonly cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe(el: Element) { observed.push({ el, cb: this.cb, ro: this }); this.cb([entry(el)], this as unknown as ResizeObserver); }
  unobserve(el: Element) { const i = observed.findIndex((o) => o.ro === this && o.el === el); if (i >= 0) observed.splice(i, 1); }
  disconnect() { for (let i = observed.length - 1; i >= 0; i--) if (observed[i].ro === this) observed.splice(i, 1); }
}
const measured = (w: number) => { WIDTH = w; vi.stubGlobal("ResizeObserver", FakeResizeObserver); };
const resize = (w: number) => act(() => { WIDTH = w; for (const o of [...observed]) o.cb([entry(o.el)], o.ro as ResizeObserver); });

function Notes() {
  const { t } = useShell();
  return (
    <section aria-label="My notes" className="flex min-h-0 flex-1 flex-col">
      <textarea aria-label="Notes" defaultValue="10:02  Agenda" />
      <OpenInMenu t={t} assistants={["claude"]} chosen={null} onOpen={() => {}} />
    </section>
  );
}
type HostProps = { showTab?: boolean; recording?: boolean; lines?: Line[]; forming?: string; degraded?: boolean; mac?: boolean; widths?: (number | null)[] };
function Host({ showTab = true, recording = true, lines = [], forming = "", degraded = false, mac = true, widths }: HostProps) {
  const [sheet, setSheet] = useState<{ open: boolean; width: number | null }>({ open: false, width: null });
  return (
    <WorkArea notes={<Notes />} captions={captions(lines, forming, degraded)} isLive={recording} recording={recording} showTab={showTab}
      sheet={sheet} onOpen={(open) => setSheet((s) => ({ ...s, open }))}
      onWidth={(width) => { widths?.push(width); setSheet((s) => ({ ...s, width })); }} mac={mac} />
  );
}
const mount = (props: HostProps = {}, locale: "en" | "nb" = "en") =>
  renderInShell(<Host {...props} />, { shell: stubShell({ locale, t: makeT(locale) }) });

const tab = () => document.querySelector<HTMLElement>('[data-slot="sheet-tab"]');
const sheet = () => document.querySelector<HTMLElement>('[data-slot="transcript-sheet"]');
const area = () => document.querySelector<HTMLElement>('[data-slot="work-area"]')!;
const notesColumn = () => document.querySelector<HTMLElement>('[data-slot="notes-column"]')!;
const handle = () => document.querySelector<HTMLElement>('[data-slot="sheet-handle"]');
const hide = () => screen.getByRole("button", { name: "Hide transcript" });
const field = () => screen.getByRole("textbox", { name: "Notes" });
const dots = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="sheet-dot"]'));
const classes = (el: Element) => el.className.split(/\s+/);
/** A mouse click: the press (whose default the view must prevent), then the click. Answers whether the press's default was allowed. */
const mouse = (el: Element) => { let allowed = true; act(() => { allowed = fireEvent.mouseDown(el); fireEvent.click(el, { detail: 1 }); }); return allowed; };
/** Enter or Space on a button: a click with no pointer (`detail` 0). */
const keyboard = (el: Element) => act(() => { fireEvent.click(el, { detail: 0 }); });
const press = (target: Element | Window, init: KeyboardEventInit) => { let allowed = true; act(() => { allowed = fireEvent.keyDown(target, init); }); return allowed; };
const MAC_KEY = { key: "T", metaKey: true, shiftKey: true };
const WIN_KEY = { key: "T", ctrlKey: true, shiftKey: true };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  observed.length = 0;
  document.querySelectorAll('[aria-modal="true"]').forEach((el) => el.remove());
});

describe("the tab", () => {
  it("shows only where the transcript column would: idle there is no tab, no sheet, and the right padding is as before (24 px)", () => {
    mount({ showTab: false });
    expect(tab()).toBeNull();
    expect(sheet()).toBeNull();
    expect(classes(area())).toContain("pr-6");
    expect(classes(area())).not.toContain("pr-10");
  });

  it("where it shows: a button named Show transcript, closed, naming the sheet it opens, its hover words with the key; outside the card, with the word written top to bottom inside it, and 40 px of room", () => {
    mount();
    const el = tab()!;
    expect(el).toBe(screen.getByRole("button", { name: "Show transcript" }));
    expect([el.getAttribute("aria-expanded"), el.getAttribute("title")]).toEqual(["false", "Show transcript (⇧⌘T)"]);
    expect(el.getAttribute("aria-controls")).toBeTruthy();
    expect(notesColumn().contains(el), "never inside the card, which would cut it").toBe(false);
    expect(notesColumn().compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING, "after the notes card in the tab order").not.toBe(0);
    expect(classes(el)).toContain("absolute");
    expect([el.style.top, el.style.right]).toEqual(["48px", "6px"]);
    const word = within(el).getByText("Transcript");
    expect(classes(word)).toContain("[writing-mode:vertical-rl]");
    expect(classes(word)).toContain("text-[13px]");
    expect(el.className).not.toContain("writing-mode");
    expect(classes(area())).toContain("pr-10");
  });

  it("on Windows the hover words name Ctrl+Shift+T", () => {
    mount({ mac: false });
    expect(tab()!.getAttribute("title")).toBe("Show transcript (Ctrl+Shift+T)");
  });

  it("in Norwegian: Transkripsjon on the tab, Vis transkripsjon (⇧⌘T), and Skjul transkripsjon on ›", () => {
    mount({}, "nb");
    const el = screen.getByRole("button", { name: "Vis transkripsjon" });
    expect(el.getAttribute("title")).toBe("Vis transkripsjon (⇧⌘T)");
    expect(within(el).getByText("Transkripsjon")).toBeTruthy();
    keyboard(el);
    const close = screen.getByRole("button", { name: "Skjul transkripsjon" });
    expect(close.getAttribute("title")).toBe("Skjul transkripsjon (⇧⌘T)");
    expect(screen.getByRole("complementary", { name: "Transkripsjon" })).toBeTruthy();
    expect(screen.getByText("Ingenting er sagt ennå")).toBeTruthy();
  });

  it("a click opens the sheet over the notes while no width is known (no ResizeObserver), and the tab goes while it is open", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    expect(() => mount()).not.toThrow();
    mouse(tab()!);
    expect(sheet()).not.toBeNull();
    expect(sheet()!.getAttribute("data-mode")).toBe("over");
    expect(tab()).toBeNull();
    expect(screen.getByRole("complementary", { name: "Transcript" })).toBe(sheet());
  });

  it("the sheet is not in the page while closed, so each opening starts from the newest line", () => {
    mount({ lines: LINES });
    expect(sheet()).toBeNull();
    mouse(tab()!);
    expect(sheet()).not.toBeNull();
    mouse(hide());
    expect(sheet()).toBeNull();
    expect(screen.queryByText("Vi starter med budsjettet.")).toBeNull();
  });
});

describe("beside and over, from the measured width", () => {
  it("at 1400 the sheet opens beside with the widths sheetLayout gives, as inline styles; the right padding is 24 px again; the handle sits between", () => {
    measured(1400);
    mount();
    mouse(tab()!);
    const { notes, sheet: wide } = sheetLayout(1400, null);
    expect(sheet()!.getAttribute("data-mode")).toBe("beside");
    expect(notesColumn().style.width).toBe(`${notes}px`);
    expect(sheet()!.style.width).toBe(`${wide}px`);
    expect(classes(area())).toContain("pr-6");
    expect(notesColumn().nextElementSibling).toBe(handle());
    expect(handle()!.nextElementSibling).toBe(sheet());
    expect(classes(notesColumn()), "the card fills the column's height, so its bar sits at the bottom").toEqual(expect.arrayContaining(["grid", "grid-rows-[minmax(0,1fr)]"]));
    expect(classes(notesColumn())).not.toContain("flex-col");
  });

  it("at 903 it opens over: the notes keep their width, the sheet lies over their right part 24 px from the edge, its bottom just above the notes' bar (33 px and the card's border), no handle", () => {
    measured(903);
    mount();
    mouse(tab()!);
    const s = sheet()!;
    expect(s.getAttribute("data-mode")).toBe("over");
    expect(classes(s)).toContain("absolute");
    expect([s.style.top, s.style.right, s.style.bottom, s.style.width]).toEqual(["20px", "24px", "54px",`${sheetLayout(903, null).sheet}px`]);
    expect(notesColumn().style.width).toBe("");
    expect(handle()).toBeNull();
    expect(classes(area())).toContain("pr-10");
  });

  it("the same window gives the same mode closed and open; a resize while open turns beside into over and back, the sheet stays open and the dragged width is kept", () => {
    measured(972);
    mount();
    expect(area().getAttribute("data-mode")).toBe("beside");
    mouse(tab()!);
    expect(area().getAttribute("data-mode")).toBe("beside");
    press(handle()!, { key: "ArrowLeft" });
    expect(sheet()!.style.width).toBe("378px");
    resize(880);
    expect(sheet()!.getAttribute("data-mode")).toBe("over");
    expect(sheet()!.style.width).toBe(`${sheetLayout(880, 378).sheet}px`);
    expect(handle()).toBeNull();
    resize(1400);
    expect(sheet()!.getAttribute("data-mode")).toBe("beside");
    expect(sheet()!.style.width).toBe("378px");
  });
});

describe("the drag handle", () => {
  it("is a vertical separator named Notes and transcript width, valued as the notes' share in percent", () => {
    measured(972);
    mount();
    mouse(tab()!);
    const h = screen.getByRole("separator", { name: "Notes and transcript width" });
    expect(h).toBe(handle());
    expect([h.getAttribute("aria-orientation"), h.tabIndex]).toEqual(["vertical", 0]);
    expect([h.getAttribute("aria-valuenow"), h.getAttribute("aria-valuemin"), h.getAttribute("aria-valuemax")]).toEqual(["60", "58", "67"]);
    expect(classes(h)).toContain("cursor-col-resize");
    expect(classes(h), "a touch drag stays the handle's, not the page's panning").toContain("touch-none");
    expect(h.querySelector('[data-slot="sheet-grip"]'), "the gap shows a grip, so it reads as something to drag").not.toBeNull();
  });

  it("← and → move it 16 px; Home and End go to the limits and one step more stays there; Enter goes back to the default split", () => {
    measured(972);
    const widths: (number | null)[] = [];
    mount({ widths });
    mouse(tab()!);
    const width = () => sheet()!.style.width;
    expect(press(handle()!, { key: "End" })).toBe(false);
    expect(width()).toBe("300px");
    expect(handle()!.getAttribute("aria-valuenow")).toBe("67");
    press(handle()!, { key: "ArrowRight" });
    expect(width()).toBe("300px");
    press(handle()!, { key: "Home" });
    expect(width()).toBe("384px");
    expect(handle()!.getAttribute("aria-valuenow")).toBe("58");
    press(handle()!, { key: "ArrowLeft" });
    expect(width()).toBe("384px");
    press(handle()!, { key: "ArrowRight" });
    expect(width()).toBe("368px");
    expect(handle()!.getAttribute("aria-valuenow")).toBe(String(notesShare(972, 368)));
    press(handle()!, { key: "Enter" });
    expect(width()).toBe("362px");
    expect(widths.at(-1)).toBeNull();
  });

  it("a double click goes back to the default split", () => {
    measured(972);
    const widths: (number | null)[] = [];
    mount({ widths });
    mouse(tab()!);
    press(handle()!, { key: "ArrowRight" });
    expect(sheet()!.style.width).toBe("346px");
    act(() => { fireEvent.doubleClick(handle()!); });
    expect(sheet()!.style.width).toBe("362px");
    expect(widths.at(-1)).toBeNull();
  });

  it("a pointer drag changes the width within the limits, takes and releases the pointer, and selects no text while it runs", () => {
    measured(972);
    const take = vi.fn();
    const release = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: take });
    Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { configurable: true, value: release });
    try {
      mount();
      mouse(tab()!);
      const h = handle()!;
      act(() => { fireEvent.pointerDown(h, { clientX: 600, pointerId: 7, button: 0 }); });
      expect(take).toHaveBeenCalledWith(7);
      expect(classes(area())).toContain("select-none");
      act(() => { fireEvent.pointerMove(h, { clientX: 590, pointerId: 7 }); });
      expect(sheet()!.style.width).toBe("372px");
      act(() => { fireEvent.pointerMove(h, { clientX: 560, pointerId: 7 }); });
      expect(sheet()!.style.width, "held at the most the notes allow").toBe("384px");
      act(() => { fireEvent.pointerMove(h, { clientX: 700, pointerId: 7 }); });
      expect(sheet()!.style.width, "held at the sheet's least").toBe("300px");
      act(() => { fireEvent.pointerUp(h, { clientX: 700, pointerId: 7 }); });
      expect(release).toHaveBeenCalledWith(7);
      expect(classes(area())).not.toContain("select-none");
      act(() => { fireEvent.pointerMove(h, { clientX: 400, pointerId: 7 }); });
      expect(sheet()!.style.width, "no drag after the pointer is up").toBe("300px");
    } finally {
      delete (HTMLElement.prototype as { setPointerCapture?: unknown }).setPointerCapture;
      delete (HTMLElement.prototype as { releasePointerCapture?: unknown }).releasePointerCapture;
    }
  });

  it("without pointer capture (jsdom has none) the drag still works and throws nothing", () => {
    measured(972);
    mount();
    mouse(tab()!);
    const h = handle()!;
    expect(() => act(() => {
      fireEvent.pointerDown(h, { clientX: 600, pointerId: 3, button: 0 });
      fireEvent.pointerMove(h, { clientX: 580, pointerId: 3 });
      fireEvent.pointerUp(h, { clientX: 580, pointerId: 3 });
    })).not.toThrow();
    expect(sheet()!.style.width).toBe("382px");
  });
});

describe("the keyboard and focus", () => {
  it("a mouse click on the tab, on › and on the handle keeps the caret in the notes: each press's default is prevented", () => {
    measured(1400);
    mount();
    field().focus();
    expect(mouse(tab()!)).toBe(false);
    expect(document.activeElement).toBe(field());
    expect(mouse(handle()!)).toBe(false);
    expect(document.activeElement).toBe(field());
    expect(mouse(hide())).toBe(false);
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("a keyboard opening (Enter or Space give a click with no pointer) moves focus to ›; a close from inside the sheet moves it to the tab", () => {
    mount();
    tab()!.focus();
    keyboard(tab()!);
    expect(document.activeElement).toBe(hide());
    keyboard(hide());
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(tab());
  });

  it("⇧⌘T opens and closes without moving focus on a Mac; Ctrl+Shift+T there does nothing", () => {
    mount();
    field().focus();
    expect(press(field(), MAC_KEY)).toBe(false);
    expect(sheet()).not.toBeNull();
    expect(document.activeElement).toBe(field());
    press(field(), { ...MAC_KEY, key: "t" });
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(field());
    press(field(), WIN_KEY);
    expect(sheet()).toBeNull();
  });

  it("Ctrl+Shift+T opens and closes on Windows; ⇧⌘T there does nothing", () => {
    mount({ mac: false });
    press(window, MAC_KEY);
    expect(sheet()).toBeNull();
    press(window, WIN_KEY);
    expect(sheet()).not.toBeNull();
    press(window, WIN_KEY);
    expect(sheet()).toBeNull();
  });

  it("the key and Esc do nothing while a dialog is open, the key nothing when something already took it or where no tab shows", () => {
    const { unmount } = mount();
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    press(window, MAC_KEY);
    expect(sheet()).toBeNull();
    dialog.remove();
    const taken = new KeyboardEvent("keydown", { ...MAC_KEY, bubbles: true, cancelable: true });
    taken.preventDefault();
    act(() => { window.dispatchEvent(taken); });
    expect(sheet()).toBeNull();
    mouse(tab()!);
    expect(sheet()!.getAttribute("data-mode")).toBe("over");
    document.body.appendChild(dialog);
    press(window, { key: "Escape" });
    expect(sheet(), "a dialog's Esc is the dialog's, whichever listener runs first").not.toBeNull();
    dialog.remove();
    unmount();
    mount({ showTab: false });
    press(window, MAC_KEY);
    expect(sheet()).toBeNull();
  });

  it("the listener goes with the view: after unmount the key changes nothing and throws nothing", () => {
    const onOpen = vi.fn();
    const { unmount } = renderInShell(
      <WorkArea notes={<Notes />} captions={captions()} isLive recording showTab sheet={{ open: false, width: null }} onOpen={onOpen} onWidth={() => {}} mac />,
    );
    press(window, MAC_KEY);
    expect(onOpen).toHaveBeenCalledWith(true);
    unmount();
    expect(() => press(window, MAC_KEY)).not.toThrow();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("Esc closes the over sheet from anywhere, focus in the notes too, and a close from outside the sheet leaves focus where it was", () => {
    mount();
    field().focus();
    press(field(), MAC_KEY);
    expect(sheet()!.getAttribute("data-mode")).toBe("over");
    expect(press(field(), { key: "Escape" })).toBe(false);
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("Esc from inside the over sheet closes it and moves focus to the tab", () => {
    mount();
    keyboard(tab()!);
    press(document.activeElement!, { key: "Escape" });
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(tab());
  });

  it("Esc does nothing beside: the sheet is a peer of the notes there, not a layer", () => {
    measured(1400);
    mount();
    field().focus();
    press(field(), MAC_KEY);
    expect(press(field(), { key: "Escape" })).toBe(true);
    expect(sheet()).not.toBeNull();
  });

  it("an Esc the Open in… list took closes only the list; the next Esc closes the over sheet", () => {
    mount();
    press(window, MAC_KEY);
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Open in…" })); });
    const list = screen.getByRole("menu");
    press(list, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(sheet(), "the list's Esc is its own").not.toBeNull();
    press(field(), { key: "Escape" });
    expect(sheet()).toBeNull();
  });
});

describe("the dot", () => {
  it("says the words, not the microphone: grey while nothing is said, green and pulsing (its opacity, and only where motion is welcome) while words come in, still from 3 seconds after; one timer, gone after unmount", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-18T10:02:00Z"));
    const r = mount();
    expect(dots().map((d) => d.getAttribute("data-state"))).toEqual(["waiting"]);
    r.rerender(<Host lines={LINES.slice(0, 1)} />);
    const dot = dots()[0];
    expect(dot.getAttribute("data-state")).toBe("incoming");
    expect(classes(dot.parentElement!), "every state sits in one fixed box, so the word never moves").toEqual(expect.arrayContaining(["size-4", "items-center", "justify-center"]));
    expect(classes(dot)).toContain("motion-safe:animate-pulse");
    expect(classes(dot)).not.toContain("animate-pulse");
    expect(dot.className).not.toMatch(/scale/);
    act(() => { vi.advanceTimersByTime(2_999); });
    expect(dots()[0].getAttribute("data-state")).toBe("incoming");
    act(() => { vi.advanceTimersByTime(1); });
    expect(dots()[0].getAttribute("data-state")).toBe("quiet");
    expect(classes(dots()[0])).not.toContain("motion-safe:animate-pulse");
    r.rerender(<Host lines={LINES.slice(0, 1)} forming="Greit, jeg" />);
    expect(dots()[0].getAttribute("data-state"), "the line still forming counts").toBe("incoming");
    r.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the next meeting starts grey again: words from the last meeting, then Clear, leave no green before anyone speaks", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-18T10:02:00Z"));
    const r = mount({ lines: LINES });
    r.rerender(<Host lines={[...LINES, said("Neste punkt.", 3, "them")]} />);
    act(() => { vi.advanceTimersByTime(3_000); });
    r.rerender(<Host recording={false} lines={[...LINES, said("Neste punkt.", 3, "them")]} />);
    r.rerender(<Host recording={false} lines={[]} />);
    act(() => { vi.advanceTimersByTime(60_000); });
    r.rerender(<Host lines={[]} />);
    expect(dots().map((d) => d.getAttribute("data-state"))).toEqual(["waiting"]);
  });

  it("amber where part of what is said is not written down, and then the tab's hover words add the strip's sentence", () => {
    mount({ degraded: true, lines: LINES });
    expect(dots()[0].getAttribute("data-state")).toBe("degraded");
    expect(tab()!.getAttribute("title")).toBe("Show transcript (⇧⌘T)\nArvid may miss some of what is said right now. It keeps listening.");
  });

  it("no dot after Stop; the tab stays while a transcript is on screen", () => {
    mount({ recording: false, lines: LINES });
    expect(tab()).not.toBeNull();
    expect(dots()).toEqual([]);
  });

  it("the dot is hidden from screen readers and the tab's name is the same in every state", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const r = mount();
    const seen: string[] = [];
    const look = () => {
      seen.push(dots()[0]?.getAttribute("data-state") ?? "none");
      expect(screen.getByRole("button", { name: "Show transcript" })).toBe(tab());
      for (const d of dots()) expect(d.getAttribute("aria-hidden")).toBe("true");
    };
    look();
    r.rerender(<Host lines={LINES.slice(0, 1)} />);
    look();
    act(() => { vi.advanceTimersByTime(3_000); });
    look();
    r.rerender(<Host lines={LINES.slice(0, 1)} degraded />);
    look();
    r.rerender(<Host lines={LINES.slice(0, 1)} recording={false} />);
    look();
    expect(seen).toEqual(["waiting", "incoming", "quiet", "degraded", "none"]);
  });

  it("the same dot sits in the sheet's header", () => {
    mount({ degraded: true, lines: LINES });
    keyboard(tab()!);
    expect(dots().map((d) => d.getAttribute("data-state"))).toEqual(["degraded"]);
    expect(sheet()!.contains(dots()[0])).toBe(true);
  });
});

describe("the sheet", () => {
  it("holds today's transcript: Transcript once, in its header; who spoke in the margin; translation rows; the sentence when part is not written down; ↓ Latest when scrolled up", () => {
    const translated = { kind: "translation", text: "We start with the budget.", ts: 1, lang: "en" } as Line;
    mount({ lines: [LINES[0], translated, LINES[1]], degraded: true });
    keyboard(tab()!);
    const s = sheet()!;
    expect(within(s).getAllByText("Transcript")).toHaveLength(1);
    expect(classes(within(s).getByText("Transcript")), "the header word in sentence case, today's label look").toEqual(expect.arrayContaining(["text-xs", "font-medium", "text-muted-foreground"]));
    expect(classes(within(s).getByText("Transcript"))).not.toContain("uppercase");
    expect(s.querySelectorAll('[data-slot="speaker-mark"]').length).toBeGreaterThan(0);
    expect(within(s).getByText("We start with the budget.")).toBeTruthy();
    expect(within(s).getByText(makeT("en")("capture.captions.degraded"))).toBeTruthy();
    const scroll = s.querySelector<HTMLElement>('[data-slot="captions-scroll"]')!;
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, get: () => 1000 });
    scroll.scrollTop = 100;
    act(() => { fireEvent.scroll(scroll); });
    expect(within(s).getByText("↓ Latest")).toBeTruthy();
  });

  it("an empty sheet says Nothing said yet", () => {
    mount();
    keyboard(tab()!);
    expect(within(sheet()!).getByText("Nothing said yet")).toBeTruthy();
  });

  it("slides in only where motion is welcome", () => {
    mount();
    keyboard(tab()!);
    expect(classes(sheet()!)).toEqual(expect.arrayContaining(["motion-safe:animate-in", "motion-safe:slide-in-from-right"]));
    expect(classes(sheet()!)).not.toContain("animate-in");
  });

  it("› is named Hide transcript, with the key in its hover words", () => {
    mount({ mac: false });
    keyboard(tab()!);
    expect(hide().getAttribute("title")).toBe("Hide transcript (Ctrl+Shift+T)");
  });

  it("CaptionsSection elsewhere still draws its own Transcript label", () => {
    renderInShell(<CaptionsSection captions={captions(LINES)} isLive />);
    expect(screen.getByText("Transcript")).toBeTruthy();
  });
});

describe("the key's two forms", () => {
  it("⇧⌘T on a Mac, Ctrl+Shift+T elsewhere; Alt or the other modifier makes it no key", () => {
    const k = (over: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }>) =>
      ({ key: "T", metaKey: false, ctrlKey: false, shiftKey: true, altKey: false, ...over });
    expect([isSheetKey(k({ metaKey: true }), true), isSheetKey(k({ metaKey: true, key: "t" }), true)]).toEqual([true, true]);
    expect([isSheetKey(k({ ctrlKey: true }), true), isSheetKey(k({ metaKey: true, altKey: true }), true), isSheetKey(k({ metaKey: true, ctrlKey: true }), true)]).toEqual([false, false, false]);
    expect([isSheetKey(k({ ctrlKey: true }), false), isSheetKey(k({ metaKey: true }), false), isSheetKey(k({ ctrlKey: true, shiftKey: false }), false)]).toEqual([true, false, false]);
    expect(isSheetKey(k({ metaKey: true, key: "y" }), true)).toBe(false);
    expect([sheetKeyLabel(true), sheetKeyLabel(false)]).toEqual(["⇧⌘T", "Ctrl+Shift+T"]);
  });
});

// The start state (`open: null`, as the Settings choice): the person has not opened or closed the sheet in this
// meeting. The host starts there unless a test gives another state, and records what the view asks of onOpen.
function StartHost({ start = { open: null, width: null }, opens, mac = true }: { start?: SheetState; opens?: boolean[]; mac?: boolean }) {
  const [sheet, setSheet] = useState<SheetState>(start);
  return (
    <WorkArea notes={<Notes />} captions={captions(LINES)} isLive recording showTab sheet={sheet}
      onOpen={(open) => { opens?.push(open); setSheet((s) => ({ ...s, open })); }}
      onWidth={(width) => setSheet((s) => ({ ...s, width }))} mac={mac} />
  );
}
const start = (props: { start?: SheetState; opens?: boolean[]; mac?: boolean } = {}) => renderInShell(<StartHost {...props} />);
/** The work area's own box as the browser lays it out before the first paint (jsdom lays out nothing: 0); no ResizeObserver. */
let BOX = 0;
/** In order: "measured" each time the work area's own box is read, "after paint" from a plain effect in the notes. */
const marks: string[] = [];
const laidOut = (w: number) => {
  BOX = w;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const ofArea = this.getAttribute("data-slot") === "work-area";
    if (ofArea) marks.push("measured");
    const width = ofArea ? BOX : 0;
    return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: width ? 700 : 0, width, height: width ? 700 : 0, toJSON: () => ({}) } as DOMRect;
  });
};
/** The notes with a plain effect: React runs it after the browser paints, and a child's before its parent's. */
function PaintedNotes() {
  useEffect(() => { marks.push("after paint"); }, []);
  return <Notes />;
}
const SLIDE = ["motion-safe:animate-in", "motion-safe:duration-[220ms]", "motion-safe:slide-in-from-right"];
const slide = (el: Element) => classes(el).filter((c) => SLIDE.includes(c)).sort();
const fresh = () => { cleanup(); observed.length = 0; };

describe("the start state: as the Settings choice, until the person opens or closes the sheet", () => {
  it("shows beside the notes at 1400 and at 972, with no tab", () => {
    for (const w of [1400, 972]) {
      measured(w);
      start();
      expect(sheet()?.getAttribute("data-mode"), `at ${w}`).toBe("beside");
      expect(sheet()!.style.width).toBe(`${sheetLayout(w, null).sheet}px`);
      expect([tab(), handle() !== null], `at ${w}`).toEqual([null, true]);
      fresh();
    }
  });

  it("stays behind the tab at 880 and at 752, never over the notes", () => {
    for (const w of [880, 752]) {
      measured(w);
      start();
      expect(sheet(), `at ${w}`).toBeNull();
      expect(tab()?.getAttribute("aria-expanded"), `at ${w}`).toBe("false");
      expect(area().getAttribute("data-mode")).toBe("over");
      fresh();
    }
  });

  it("903 keeps it behind the tab; 904 and 905 show it beside (the layout's own point)", () => {
    for (const [w, mode] of [[903, null], [904, "beside"], [905, "beside"]] as const) {
      measured(w);
      start();
      expect(sheet()?.getAttribute("data-mode") ?? null, `at ${w}`).toBe(mode);
      fresh();
    }
  });

  it("with no width measured yet it shows the tab and no sheet", () => {
    start();
    expect([sheet(), tab() !== null]).toEqual([null, true]);
  });

  it("a resize 752 → 1400 → 752 shows it beside, then hides it again; it is never drawn over the notes", () => {
    measured(752);
    start();
    const modes = [sheet()?.getAttribute("data-mode") ?? null];
    for (const w of [1400, 752, 880, 972]) {
      resize(w);
      modes.push(sheet()?.getAttribute("data-mode") ?? null);
    }
    expect(modes).toEqual([null, "beside", null, null, "beside"]);
  });

  it("a click on the tab while it is hidden (752) opens it over the notes, the person's own opening: it stays open beside and over as the window changes", () => {
    measured(752);
    const opens: boolean[] = [];
    start({ opens });
    mouse(tab()!);
    expect(opens).toEqual([true]);
    expect(sheet()!.getAttribute("data-mode")).toBe("over");
    resize(1400);
    expect(sheet()!.getAttribute("data-mode")).toBe("beside");
    resize(752);
    expect(sheet()!.getAttribute("data-mode")).toBe("over");
  });

  it("› while it shows beside closes it, and no widening brings it back", () => {
    measured(1400);
    const opens: boolean[] = [];
    start({ opens });
    mouse(hide());
    expect([opens, sheet()]).toEqual([[false], null]);
    resize(752);
    resize(1400);
    expect([sheet(), tab() !== null]).toEqual([null, true]);
  });

  it("⇧⌘T while it shows beside closes it, and a resize does not bring it back; while it is hidden at 752 the key opens it over", () => {
    measured(1400);
    const opens: boolean[] = [];
    start({ opens });
    expect(press(window, MAC_KEY)).toBe(false);
    expect([opens, sheet()]).toEqual([[false], null]);
    resize(752);
    resize(1400);
    expect(sheet()).toBeNull();
    fresh();
    measured(752);
    const hidden: boolean[] = [];
    start({ opens: hidden });
    press(window, MAC_KEY);
    expect([hidden, sheet()?.getAttribute("data-mode")]).toEqual([[true], "over"]);
  });

  it("Esc at 752 does nothing while it is hidden", () => {
    measured(752);
    const opens: boolean[] = [];
    start({ opens });
    expect(press(window, { key: "Escape" })).toBe(true);
    expect([opens, sheet(), tab() !== null]).toEqual([[], null, true]);
  });

  it("a dragged width does not count as opening: narrowed, it goes behind the tab; widened again, it shows at the dragged width, held to the new window's limits", () => {
    measured(1400);
    const opens: boolean[] = [];
    start({ opens });
    press(handle()!, { key: "Home" });
    expect(sheet()!.style.width).toBe("560px");
    resize(752);
    expect(sheet(), "the drag said how wide, not keep it over the notes").toBeNull();
    resize(1400);
    expect(sheet()!.style.width).toBe("560px");
    resize(972);
    expect(sheet()!.style.width).toBe("384px");
    expect(opens).toEqual([]);
  });

  it("closing it with focus inside puts focus on the tab; a keyboard opening from the hidden state puts focus on ›; a resize moves no focus", () => {
    measured(1400);
    start();
    act(() => { hide().focus(); });
    keyboard(hide());
    expect(document.activeElement).toBe(tab());
    fresh();
    measured(752);
    start();
    act(() => { field().focus(); });
    resize(1400);
    expect(document.activeElement, "shown by a widening: focus stays in the notes").toBe(field());
    resize(752);
    expect(document.activeElement, "hidden by a narrowing: focus stays in the notes").toBe(field());
    keyboard(tab()!);
    expect(document.activeElement).toBe(hide());
  });

  it("with no ResizeObserver, the work area measures its own box before the first paint: at 1400 the sheet is beside right after mount; with nothing laid out (0) it is not measured and the tab shows", () => {
    laidOut(1400);
    start();
    expect([sheet()?.getAttribute("data-mode"), area().getAttribute("data-mode"), tab()]).toEqual(["beside", "beside", null]);
    fresh();
    laidOut(0);
    start();
    expect([sheet(), tab() !== null, area().getAttribute("data-mode")]).toEqual([null, true, "over"]);
  });

  it("the work area reads its own box before the first paint: before any plain effect of the notes inside it", () => {
    laidOut(1400);
    marks.length = 0;
    renderInShell(
      <WorkArea notes={<PaintedNotes />} captions={captions(LINES)} isLive recording showTab sheet={{ open: null, width: null }}
        onOpen={() => {}} onWidth={() => {}} mac />,
    );
    expect(marks, "the notes' plain effect ran").toContain("after paint");
    expect(marks[0], "measured in the commit, not in a plain effect after the paint").toBe("measured");
  });

  it("a sheet already shown when the work area mounts is drawn in place, with no slide: as the choice, one the person opened (back from Home), and one opened over the notes in a narrow window", () => {
    laidOut(1400);
    start();
    expect(slide(sheet()!)).toEqual([]);
    fresh();
    start({ start: { open: true, width: 450 } });
    expect(sheet()!.style.width).toBe("450px");
    expect(slide(sheet()!)).toEqual([]);
    fresh();
    laidOut(752);
    start({ start: { open: true, width: null } });
    expect(sheet()!.getAttribute("data-mode")).toBe("over");
    expect(slide(sheet()!)).toEqual([]);
  });

  it("a sheet that opens while the work area is on screen slides in: the person's opening, again after a close, and a widening", () => {
    laidOut(1400);
    start({ start: { open: false, width: null } });
    expect(sheet()).toBeNull();
    mouse(tab()!);
    expect(slide(sheet()!)).toEqual(SLIDE);
    mouse(hide());
    keyboard(tab()!);
    expect(slide(sheet()!)).toEqual(SLIDE);
    fresh();
    vi.restoreAllMocks();
    measured(752);
    start();
    resize(1400);
    expect(slide(sheet()!)).toEqual(SLIDE);
  });
});
