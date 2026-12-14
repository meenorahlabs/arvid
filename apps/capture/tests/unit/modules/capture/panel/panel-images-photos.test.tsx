/* @vitest-environment jsdom */
// The panel's Images tab says why a photo was refused, as the main window's
// photo list does: the panel's wire carries the entry's `photoLimit`
// (`visualsOf`, only when there is one), and the tab shows the same words from
// the same choice (`photoLimitText`). The panel has no way to open a web page,
// so "You've used your photos." stands alone there; "Buy more photos" is in
// the main window. Every other line is today's.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PanelImages } from "@/modules/capture/panel/PanelImages";
import { visualsOf, type PanelVisual } from "@/modules/capture/lib/panelBridge";
import type { PhotoLimit } from "@/modules/capture/lib/visualContext";
import { makeT } from "@/shell/services";

afterEach(() => { cleanup(); });

const AT = new Date(2026, 8, 8, 10, 31);
const images = { notice: null, sending: [], take: vi.fn(), paste: vi.fn() };
const entry = (id: string, photoLimit?: PhotoLimit) => ({
  id, file: `photo_${id}.png`, takenAt: AT, source: "paste" as const, status: "failed" as const, failure: "failed" as const,
  ...(photoLimit ? { photoLimit } : {}),
});

describe("visualsOf carries the photo limit", () => {
  it("a refused entry's photoLimit travels as it is; an entry without one has no such key", () => {
    const LIMITS: PhotoLimit[] = [{ kind: "photos" }, { kind: "hour", minutes: 25 }, { kind: "meeting" }, { kind: "trial", limit: 20 }];
    const out = visualsOf([...LIMITS.map((l, i) => entry(String(i), l)), entry("plain")]);
    expect(out.map((v) => v.photoLimit)).toEqual([...LIMITS, undefined]);
    expect("photoLimit" in out[4]).toBe(false);
    expect(out[0]).toEqual({ id: "0", file: "photo_0.png", at: AT.toISOString(), source: "paste", status: "failed", failure: "failed", photoLimit: { kind: "photos" } });
  });
});

describe("PanelImages — the line of a refused photo", () => {
  function lines(visuals: PanelVisual[]): string[] {
    render(<PanelImages visuals={visuals} enabled images={images} t={makeT("en")} />);
    return screen.getAllByRole("listitem").map((li) => li.lastElementChild!.textContent ?? "");
  }

  it("shows each limit's words, and today's words for every other photo", () => {
    expect(lines(visualsOf([
      entry("01", { kind: "photos" }),
      entry("02", { kind: "hour", minutes: 25 }),
      entry("03", { kind: "hour", minutes: 1 }),
      entry("04", { kind: "meeting" }),
      entry("05", { kind: "trial", limit: 20 }),
      entry("06"),
      { ...entry("07"), failure: "unavailable" as const },
      { id: "08", file: "photo_08.png", takenAt: AT, source: "paste" as const, status: "described" as const, text: "A whiteboard." },
    ]))).toEqual([
      "You've used your photos.",
      "You've used this hour's photos. More in 25 minutes.",
      "You've used this hour's photos. More in 1 minute.",
      "You've used this meeting's photos.",
      "You've used the trial's 20 photos.",
      "no description — failed",
      "no description — not available",
      "A whiteboard.",
    ]);
  });

  it("the panel's line has no button of its own: \"Buy more photos\" is the main window's", () => {
    lines(visualsOf([entry("01", { kind: "photos" })]));
    expect(screen.queryByRole("button", { name: "Buy more photos" })).toBeNull();
  });
});
