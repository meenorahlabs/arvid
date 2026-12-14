// @vitest-environment jsdom
// A screenshot's reading in three parts, as the extract prompt asks for it: one line naming what the screenshot
// shows, the text line by line, then after one empty line one paragraph on what is shown but is not text. The parts
// are told apart by their place only, and every reader shows them with no code of its own: the image row and the
// panel show the first line; the larger view shows every line with the empty one dropped, so the paragraph is its
// last line, however long; visual.txt keeps one line per image, ending " ¶ " and the paragraph. When the screen has
// little or no text, the first line and the paragraph are all there is.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, within } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { renderInShell } from "../../../helpers/renderInShell";
import { useVisualContext } from "@/modules/capture/hooks/useVisualContext";
import { formatVisualLine, type DescribeImage, type VisualEntry } from "@/modules/capture/lib/visualContext";
import type { PanelVisual } from "@/modules/capture/lib/panelBridge";
import { PanelImages } from "@/modules/capture/panel/PanelImages";
import { ImagesView } from "@/modules/capture/views/images-view";
import { VisualsSection } from "@/modules/capture/views/visuals";
import { makeT } from "@/shell/services";

const PART_1 = "Et salgsark med salg per produkt og kvartal.";
const PART_2 = [
  "Produkt | Q1 | Q2 | Q3 | Q4",
  "Basic | 380 | 400 | 420 | 450",
  "Pro | 610 | 640 | 700 | 760",
  "Team | 220 | 240 | 260 | 310",
];
const PART_3 =
  "Søylediagrammet under tabellen viser at salget stiger hvert kvartal, og Q4 er høyest for alle produktene. " +
  "Q4-kolonnen er markert med gult, og Pro-raden står i fet skrift. Ved Basic-tallet for Q2 står et lite rødt " +
  "varseltegn, og tabellen fyller den øvre halvdelen av bildet mens diagrammet fyller den nedre.";
/** The reading as the vendor writes it: the empty line before part 3, with Windows line ends around it. */
const RAW = `${PART_1}\n${PART_2.join("\n")}\r\n\r\n${PART_3}`;
/** Every line but the empty one, in order: the form the hook keeps on the entry. */
const LINES = [PART_1, ...PART_2, PART_3];
const ENTRY = LINES.join("\n");

const AT = new Date(2026, 8, 8, 10, 42, 13);
const shot = (text: string): VisualEntry => ({ id: "s", file: "photo_04.png", takenAt: AT, source: "screen", kind: "screenshot", status: "described", text });

afterEach(() => { cleanup(); });

const rowLine = (text: string) => {
  renderInShell(<VisualsSection entries={[shot(text)]} enabled onImage={() => true} onCamera={vi.fn()} onScreenshot={vi.fn()} screenshotsRead />);
  return screen.getByRole("listitem").children[2].textContent;
};
const panelLine = (text: string) => {
  const v: PanelVisual = { id: "s", file: "photo_04.png", at: AT.toISOString(), source: "screen", kind: "screenshot", status: "described", text };
  render(<PanelImages visuals={[v]} enabled images={{ notice: null, sending: [], take: vi.fn(), paste: vi.fn() }} t={makeT("en")} screenshotsRead />);
  return screen.getByRole("listitem").lastElementChild!.textContent;
};
/** The lines the larger view shows for the one screenshot (its picture never arrives, so every paragraph is text). */
const largerViewLines = (text: string) => {
  renderInShell(<ImagesView open entries={[shot(text)]} screenshotsRead readImage={() => new Promise<Uint8Array | null>(() => {})} onClose={() => {}} />);
  const item = within(screen.getByRole("dialog", { name: "All images" })).getByRole("listitem");
  return Array.from(item.querySelectorAll("p")).map((p) => p.textContent);
};

describe("a three-part reading through the hook", () => {
  const ROOT = "arvid-capture/events";
  /** One Date for every render: the hook keys its writer on the start, so a new one each render would never settle. */
  const STARTED = new Date(2026, 8, 8, 10, 30, 0);
  const TARGET = `${ROOT}/capture_2026-09-08_103000/visual.txt`;
  const visualTxt = () => {
    const writes = vi.mocked(writeTextFile).mock.calls.filter(([p]) => p === `${TARGET}.tmp`);
    return writes.length ? String(writes.at(-1)![1]) : null;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 8, 10, 31, 4));
    vi.mocked(writeTextFile).mockClear();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("keeps every line but the empty one with part 3 last, and visual.txt holds it on one line ending ' ¶ ' and part 3", async () => {
    const describeImage: DescribeImage = async () => ({ text: RAW });
    const { result } = renderHook(() => useVisualContext({ sessionName: "capture", startedAt: STARTED, live: true, rootDir: ROOT, describe: describeImage }));
    act(() => { result.current.addImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png", "screen", "screenshot"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(result.current.entries[0]).toMatchObject({ kind: "screenshot", status: "described", text: ENTRY });
    const body = visualTxt();
    expect(body).toBe(`[10:31:04] photo_01.png: ${LINES.join(" ¶ ")}\n`);
    expect(body!.split("\n")).toHaveLength(2);
    expect(body!.endsWith(` ¶ ${PART_3}\n`)).toBe(true);
  });
});

describe("each reader of a three-part reading", () => {
  it("the image row shows the first line only", () => {
    expect(rowLine(ENTRY)).toBe(PART_1);
  });

  it("the panel shows the first line only", () => {
    expect(panelLine(ENTRY)).toBe(PART_1);
  });

  it("the larger view shows every line, none of them empty, with part 3 last and whole, even if the empty line were kept", () => {
    for (const text of [ENTRY, RAW]) {
      const shown = largerViewLines(text);
      expect(shown).toEqual(LINES);
      expect(shown.at(-1)).toBe(PART_3);
      cleanup();
    }
  });

  it("with little or no text on the screen, the first line and part 3 are all there is, in every reader", () => {
    const first = "Et skjermbilde av et kart.";
    const paragraph = "Kartet viser tre ruter i ulike farger, og den røde ruten er markert som raskest.";
    const entry = `${first}\n${paragraph}`;
    expect(rowLine(entry)).toBe(first);
    cleanup();
    expect(panelLine(entry)).toBe(first);
    cleanup();
    expect(largerViewLines(`${first}\n\n${paragraph}`)).toEqual([first, paragraph]);
    expect(formatVisualLine(shot(entry))).toBe(`[10:42:13] photo_04.png: ${first} ¶ ${paragraph}\n`);
  });
});
