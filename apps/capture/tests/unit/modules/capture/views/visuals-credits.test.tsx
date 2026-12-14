/* @vitest-environment jsdom */
// A photo (or a screenshot) refused at the minus limit carries `photoLimit
// {credits, limit}` (the open describer's reading of photos_used on a credits
// meeting): its line in the photo list and in the panel's Images tab says
// "Photo not added. Top up to add more photos." for every limit, a
// never-paid account's (limit 0) too, and the photo list has "Top up" beside
// it, which opens Billing as "Buy more photos" does. Every other limit's
// words are today's; visual.txt and meeting.json keep "failed".
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { VisualsSection } from "@/modules/capture/views/visuals";
import { PanelImages } from "@/modules/capture/panel/PanelImages";
import { visualsOf } from "@/modules/capture/lib/panelBridge";
import {
  formatVisualLine, photoLimitOf, photoLimitText, visualsProvenance, type PhotoLimit, type VisualEntry,
} from "@/modules/capture/lib/visualContext";
import { makeT } from "@/shell/services";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

afterEach(() => { cleanup(); });

const failed = (photoLimit?: PhotoLimit, id = "v"): VisualEntry => ({
  id, file: "photo_07.png", takenAt: new Date(2026, 10, 30, 14, 30, 0), source: "paste",
  status: "failed", failure: "failed", ...(photoLimit ? { photoLimit } : {}),
});
const AT_LIMIT = { kind: "credits", limit: 600 } as PhotoLimit;
const NEVER_PAID = { kind: "credits", limit: 0 } as PhotoLimit;
const LIMIT_WORDS = "Photo not added. Top up to add more photos.";
const NB_WORDS = "Bildet ble ikke lagt til. Fyll på for å ta flere bilder.";
const nbT = (key: MessageKey, params?: Record<string, string | number>) =>
  (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));

describe("photoLimitOf reads {credits, limit} strictly", () => {
  const ROWS: Array<[string, unknown, unknown]> = [
    ["limit 600", { kind: "credits", limit: 600 }, { kind: "credits", limit: 600 }],
    ["limit 0", { kind: "credits", limit: 0 }, { kind: "credits", limit: 0 }],
    ["limit 100 000", { kind: "credits", limit: 100_000 }, { kind: "credits", limit: 100_000 }],
    ["no limit", { kind: "credits" }, undefined],
    ["limit -1", { kind: "credits", limit: -1 }, undefined],
    ["limit 100 001", { kind: "credits", limit: 100_001 }, undefined],
    ["limit 1.5", { kind: "credits", limit: 1.5 }, undefined],
    ["limit \"600\"", { kind: "credits", limit: "600" }, undefined],
    ["limit true", { kind: "credits", limit: true }, undefined],
  ];
  for (const [name, value, want] of ROWS) {
    it(`${name}`, () => {
      expect(photoLimitOf(Object.assign(new Error("x"), { photoLimit: value }))).toEqual(want);
    });
  }
});

describe("photoLimitText for the credits limit", () => {
  it("en: one sentence for every limit, a never-paid account's too; the photos limit keeps today's", () => {
    const t = makeT("en");
    expect(photoLimitText(AT_LIMIT, t)).toBe(LIMIT_WORDS);
    expect(photoLimitText({ kind: "credits", limit: 100_000 } as PhotoLimit, t)).toBe(LIMIT_WORDS);
    expect(photoLimitText(NEVER_PAID, t)).toBe(LIMIT_WORDS);
    expect(photoLimitText({ kind: "photos" }, t)).toBe("You've used your photos.");
  });

  it("nb: the authored words, the same for every limit", () => {
    expect(photoLimitText(AT_LIMIT, nbT, "nb")).toBe(NB_WORDS);
    expect(photoLimitText({ kind: "credits", limit: 100_000 } as PhotoLimit, nbT, "nb")).toBe(NB_WORDS);
    expect(photoLimitText(NEVER_PAID, nbT, "nb")).toBe(NB_WORDS);
  });

  it("en.ts and nb.ts hold the sentence", () => {
    expect(en["capture.visual.creditsLimit" as MessageKey]).toBe(LIMIT_WORDS);
    expect(nb["capture.visual.creditsLimit" as MessageKey]).toBe(NB_WORDS);
  });
});

describe("VisualsSection — a photo refused at the minus limit", () => {
  it("the words and \"Top up\", which asks once", () => {
    const onBuyPhotos = vi.fn();
    renderInShell(<VisualsSection onCamera={vi.fn()} onScreenshot={vi.fn()} entries={[failed(AT_LIMIT)]} enabled onImage={() => true} onBuyPhotos={onBuyPhotos} />);
    const [item] = screen.getAllByRole("listitem");
    expect(within(item).getByText(LIMIT_WORDS)).toBeTruthy();
    expect(within(item).queryByText("no description — failed")).toBeNull();
    expect(within(item).queryByRole("button", { name: "Buy more photos" })).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Top up" }));
    expect(onBuyPhotos).toHaveBeenCalledTimes(1);
  });

  it("on a Norwegian system (locale nb, English words) the same words: no number in them", () => {
    renderInShell(
      <VisualsSection onCamera={vi.fn()} onScreenshot={vi.fn()} entries={[failed({ kind: "credits", limit: 1000 } as PhotoLimit)]} enabled onImage={() => true} onBuyPhotos={vi.fn()} />,
      { shell: stubShell({ locale: "nb" }) },
    );
    const [item] = screen.getAllByRole("listitem");
    expect(item.textContent).toContain(LIMIT_WORDS);
    expect(item.textContent).not.toMatch(/\d{3}/);
  });

  it("a never-paid account's (limit 0): the same words with \"Top up\"", () => {
    renderInShell(<VisualsSection onCamera={vi.fn()} onScreenshot={vi.fn()} entries={[failed(NEVER_PAID)]} enabled onImage={() => true} onBuyPhotos={vi.fn()} />);
    const [item] = screen.getAllByRole("listitem");
    expect(within(item).getByText(LIMIT_WORDS)).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Top up" })).toBeTruthy();
  });

  it("without a way to open Billing (the team build), the words alone", () => {
    renderInShell(<VisualsSection onCamera={vi.fn()} onScreenshot={vi.fn()} entries={[failed(AT_LIMIT)]} enabled onImage={() => true} />);
    const [item] = screen.getAllByRole("listitem");
    expect(within(item).getByText(LIMIT_WORDS)).toBeTruthy();
    expect(within(item).queryByRole("button")).toBeNull();
  });

  it("a {photos} refusal keeps today's \"Buy more photos\"; the hour's keeps no button", () => {
    renderInShell(<VisualsSection onCamera={vi.fn()} onScreenshot={vi.fn()} entries={[
      failed({ kind: "photos" }, "a"), failed({ kind: "hour", minutes: 25 }, "b"),
    ]} enabled onImage={() => true} onBuyPhotos={vi.fn()} />);
    const [photos, hour] = screen.getAllByRole("listitem");
    expect(within(photos).getByRole("button", { name: "Buy more photos" })).toBeTruthy();
    expect(within(photos).queryByRole("button", { name: "Top up" })).toBeNull();
    expect(within(hour).queryByRole("button")).toBeNull();
  });

  it("the record is today's failed photo: visual.txt's line and meeting.json's", () => {
    const entry = failed(AT_LIMIT);
    expect(formatVisualLine(entry)).toBe("[14:30:00] photo_07.png: (not added — no credits left)\n");
    expect(visualsProvenance([entry])).toEqual([
      { file: "photo_07.png", takenAt: entry.takenAt.toISOString(), source: "paste", status: "failed", failure: "failed" },
    ]);
  });
});

describe("PanelImages — the same words, no button", () => {
  it("the panel's line of a photo refused at the limit, and of a never-paid account's", () => {
    const images = { notice: null, sending: [], take: vi.fn(), paste: vi.fn() };
    render(<PanelImages visuals={visualsOf([failed(AT_LIMIT, "a"), failed(NEVER_PAID, "b")])} enabled images={images} t={makeT("en")} />);
    expect(screen.getAllByRole("listitem").map((li) => li.lastElementChild!.textContent)).toEqual([LIMIT_WORDS, LIMIT_WORDS]);
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
  });
});
