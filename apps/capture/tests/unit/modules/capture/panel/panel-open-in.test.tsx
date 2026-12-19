// @vitest-environment jsdom
// "Open in…" in the meeting panel: shown only while the meeting records and main offers at least one assistant (the
// snapshot's `assistants`), dead while main is unreachable, like Hide. It has a row of its own under "Take a photo" and
// "Screenshot", always one height, and joins their row only where all three fit with their words (a container query
// on the row). Its list opens downward over the recording notice and the transcript, a layer in the header that moves
// nothing: the offered assistants in main's order, then the quiet plugin line, which links nowhere in the panel. The
// button names what main chose (`assistantChosen`) only while main offers it; the panel stores nothing. A click on the
// button, the arrow or a line moves no focus and never asks Rust for the keyboard (the panel is a non-activating window
// beside a call). A pick only asks main, with the key and nothing else (`panel:open-in-assistant`).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
  emit: vi.fn(async () => {}),
}));
import { emit, emitTo } from "@tauri-apps/api/event";
import { PanelView } from "@/modules/capture/panel/PanelView";
import { usePanelSnapshot } from "@/modules/capture/panel/usePanelSnapshot";
import { makeT, type Locale } from "@/shell/services";
import type { PanelPhase, PanelSnapshot } from "@/modules/capture/lib/panelBridge";

afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

const PHASES: PanelPhase[] = ["idle", "starting", "live", "reconnecting", "interrupted", "finalizing", "ended"];
const RECORDING = new Set<PanelPhase>(["live", "reconnecting", "interrupted"]);

function snap(over: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    v: 1, origin: "o", seq: 1, sentAt: 0, phase: "live",
    legStatus: { you: true, them: true }, degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false, dual: false, startedAt: null, name: "Kundemøte Fjordlys", eventId: "e1", interim: null,
    tail: [], notes: [], visuals: [], visualsTotal: 0, imagesOpen: true, assistEnabled: true, assists: [], screenshotsRead: false,
    hideKey: null, assistants: ["claude", "cowork"], assistantChosen: null, sheet: null, ...over,
  };
}
type Over = { stale?: boolean; snapshot?: Partial<PanelSnapshot>; locale?: Locale };
function view(over: Over = {}) {
  const onOpenInAssistant = vi.fn();
  const onKeyboard = vi.fn();
  const el = (o: Over) => (
    <PanelView snapshot={snap(o.snapshot)} stale={o.stale ?? false} elapsedSeconds={0} t={makeT(o.locale ?? "en")}
      onStop={vi.fn()} onNote={vi.fn()} onVisual={vi.fn(async () => "ok" as const)} onCamera={vi.fn()} onScreenshot={vi.fn()}
      onOpenImages={vi.fn()} onAsk={vi.fn()} onOpenAssist={vi.fn()} onHide={vi.fn()} onShowMain={vi.fn()} onMoveDisplay={vi.fn()}
      onKeyboard={onKeyboard} onOpenInAssistant={onOpenInAssistant} />
  );
  const r = render(el(over));
  return { onOpenInAssistant, onKeyboard, rerender: (o: Over) => r.rerender(el({ ...over, ...o })) };
}
const openIn = (name = "Open in…") => screen.queryByRole("button", { name });
const menu = () => screen.getByRole("menu");
const lines = () => within(menu()).getAllByRole("menuitemradio").map((b) => b.textContent);

describe("the panel's Open in… button", () => {
  it("shows only while the meeting records and main offers an assistant", () => {
    for (const phase of PHASES) {
      view({ snapshot: { phase } });
      expect(openIn() !== null, phase).toBe(RECORDING.has(phase));
      cleanup();
    }
    for (const assistants of [[], undefined] as const) {
      view({ snapshot: { assistants: assistants as never } });
      expect(openIn(), String(assistants)).toBeNull();
      cleanup();
    }
  });

  it("has a row of its own under Take a photo and Screenshot, one fixed height, and joins their row only where all three fit", () => {
    view();
    const header = document.querySelector("header")!;
    const photo = within(header).getByRole("button", { name: "Take a photo" });
    const wrapper = within(header).getByRole("button", { name: "Open in…" }).closest("div.relative") as HTMLElement;
    expect(wrapper.parentElement).toBe(photo.parentElement);
    expect(wrapper.className.split(/\s+/)).toEqual(expect.arrayContaining(["h-[34px]", "basis-full", "@min-[440px]:basis-auto"]));
    let row: HTMLElement | null = photo.parentElement;
    while (row && !row.classList.contains("@container")) row = row.parentElement;
    expect(row !== null && header.contains(row)).toBe(true);
  });

  it("its list floats over the notice and the transcript: a layer in the header that adds no row and moves nothing", () => {
    view();
    const header = document.querySelector("header")!;
    const shape = () => Array.from(header.querySelectorAll("*"))
      .filter((el) => !el.closest('[role="menu"]') && !(el instanceof SVGElement))
      .map((el) => `${el.tagName} ${el.getAttribute("class") ?? ""}`);
    const before = shape();
    const tabpanel = screen.getByRole("tabpanel");
    fireEvent.click(within(header).getByRole("button", { name: "Open in…" }));
    expect(header.contains(menu())).toBe(true);
    expect(menu().className.split(/\s+/)).toEqual(expect.arrayContaining(["absolute", "right-0", "top-full", "z-20", "w-full", "min-w-[min(13.75rem,100cqw)]"]));
    expect(shape()).toEqual(before);
    expect(screen.getByRole("tabpanel")).toBe(tabpanel);
  });

  it("lists the offered assistants in main's order, then the quiet plugin line, which links nowhere; a key main does not know is not shown", () => {
    view({ snapshot: { assistants: ["chatgpt", "claude", "cowork", "code", "codex", "Claude"] as never } });
    fireEvent.click(openIn()!);
    expect(lines()).toEqual(["Claude", "Cowork", "Codex"]);
    expect(menu().lastElementChild!.textContent).toBe("Needs the Arvid plugin");
    expect(within(menu()).queryByRole("menuitem")).toBeNull();
    expect(menu().querySelector("a")).toBeNull();
    expect(menu().textContent).not.toContain("How to add it");
    // The plugin's name is the build's (Arvid Staging names its own), never written in the view.
    const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../src/components/blocks/open-in-menu.tsx"), "utf8");
    expect(src).toContain("PLUGIN.name");
  });

  it("names what main chose, only while main offers it, and one click asks main to open it", () => {
    const v = view({ snapshot: { assistantChosen: "cowork" } });
    fireEvent.click(screen.getByRole("button", { name: "Open in Cowork" }));
    expect(v.onOpenInAssistant.mock.calls).toEqual([["cowork"]]);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose another assistant" }));
    expect(within(menu()).getByRole("menuitemradio", { name: "Cowork" }).getAttribute("aria-checked")).toBe("true");
    for (const chosen of ["codex", "code", undefined, null]) {
      cleanup();
      view({ snapshot: { assistantChosen: chosen as never } });
      expect(openIn(), String(chosen)).not.toBeNull();
    }
    // The panel keeps no choice of its own: a choice in this window's store changes nothing while main names none.
    cleanup();
    localStorage.setItem("arvid-capture.openIn", "cowork");
    view({ snapshot: { assistantChosen: null } });
    expect(openIn(), "the panel reads no store").not.toBeNull();
    expect(screen.queryByRole("button", { name: "Open in Cowork" })).toBeNull();
  });

  it("a pick asks main once with its key and closes the list", () => {
    const v = view();
    fireEvent.click(openIn()!);
    fireEvent.click(within(menu()).getByRole("menuitemradio", { name: "Cowork" }));
    expect(v.onOpenInAssistant.mock.calls).toEqual([["cowork"]]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("a click on the button, the arrow or a line moves no focus and never asks for the keyboard", () => {
    const v = view({ snapshot: { assistantChosen: "claude" } });
    (document.activeElement as HTMLElement | null)?.blur();
    const before = document.activeElement;
    const arrow = screen.getByRole("button", { name: "Choose another assistant" });
    fireEvent.pointerDown(arrow);
    fireEvent.click(arrow);
    const line = within(menu()).getByRole("menuitemradio", { name: "Cowork" });
    fireEvent.pointerDown(line);
    fireEvent.click(line);
    const left = screen.getByRole("button", { name: "Open in Claude" });
    fireEvent.pointerDown(left);
    fireEvent.click(left);
    expect(document.activeElement).toBe(before);
    expect(v.onKeyboard).not.toHaveBeenCalled();
    expect(v.onOpenInAssistant.mock.calls).toEqual([["cowork"], ["claude"]]);
  });

  it("the list closes on a press in the transcript, a change of tab, and when main goes out of reach; dead then, as Hide is", () => {
    const v = view();
    fireEvent.click(openIn()!);
    expect(menu()).not.toBeNull();
    fireEvent.pointerDown(screen.getByRole("tabpanel"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(openIn()!);
    expect(menu()).not.toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(openIn()!);
    expect(menu()).not.toBeNull();
    v.rerender({ stale: true });
    expect(screen.queryByRole("menu")).toBeNull();
    expect((openIn() as HTMLButtonElement).disabled).toBe(true);
  });

  it("speaks Norwegian with the labels as product names", () => {
    view({ locale: "nb", snapshot: { assistantChosen: "claude" } });
    expect(openIn("Åpne i Claude")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Velg en annen assistent" }));
    expect(lines()).toEqual(["Claude", "Cowork"]);
    expect(menu().lastElementChild!.textContent).toBe("Trenger Arvid-tillegget");
  });
});

describe("the panel's request", () => {
  it("asks main, and only main, with the key and nothing else", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    act(() => { result.current.sendOpenInAssistant("cowork"); });
    expect(vi.mocked(emitTo).mock.calls.filter((c) => c[1] === "panel:open-in-assistant"))
      .toEqual([["main", "panel:open-in-assistant", { app: "cowork" }]]);
    expect(emit).not.toHaveBeenCalledWith("panel:open-in-assistant", expect.anything());
  });
});

describe("the panel's press", () => {
  it("a press on the button, the arrow or a line holds back the press's default, so the call keeps its keyboard on a real panel", () => {
    view({ snapshot: { assistantChosen: "claude" } });
    const arrow = screen.getByRole("button", { name: "Choose another assistant" });
    expect(fireEvent.mouseDown(arrow)).toBe(false);
    fireEvent.click(arrow);
    expect(fireEvent.mouseDown(within(menu()).getByRole("menuitemradio", { name: "Cowork" }))).toBe(false);
    expect(fireEvent.mouseDown(screen.getByRole("button", { name: "Open in Claude" }))).toBe(false);
  });
});
