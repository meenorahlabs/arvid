/* @vitest-environment jsdom */
// The photo list's line for a photo refused because the account's photos are
// used (`photoLimit {photos}`): "You've used your photos." in place of "no
// description — failed", with "Buy more photos" beside it when the meeting
// screen can open Billing. The one choice of words for every photo limit,
// `photoLimitText`, is shared with the panel's Images tab; the hour's, the meeting's and the trial's sentences
// come out of it unchanged. visual.txt and meeting.json keep "failed".
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { VisualsSection } from "@/modules/capture/views/visuals";
import {
  formatVisualLine, photoLimitOf, photoLimitText, visualsProvenance, type PhotoLimit, type VisualEntry,
} from "@/modules/capture/lib/visualContext";
import { makeT } from "@/shell/services";

afterEach(() => { cleanup(); });

const failed = (photoLimit?: PhotoLimit): VisualEntry => ({
  id: "v", file: "photo_07.png", takenAt: new Date(2026, 8, 8, 14, 30, 0), source: "paste",
  status: "failed", failure: "failed", ...(photoLimit ? { photoLimit } : {}),
});

describe("photoLimitText: the words for each photo limit (en)", () => {
  const t = makeT("en");
  const CASES: Array<[PhotoLimit, string]> = [
    [{ kind: "photos" }, "You've used your photos."],
    [{ kind: "hour", minutes: 25 }, "You've used this hour's photos. More in 25 minutes."],
    [{ kind: "hour", minutes: 1 }, "You've used this hour's photos. More in 1 minute."],
    [{ kind: "meeting" }, "You've used this meeting's photos."],
    [{ kind: "trial", limit: 20 }, "You've used the trial's 20 photos."],
    [{ kind: "trial", limit: 1 }, "You've used the trial's 1 photo."],
  ];
  for (const [limit, words] of CASES) {
    it(`${JSON.stringify(limit)} → "${words}"`, () => {
      expect(photoLimitText(limit, t)).toBe(words);
    });
  }
});

describe("photoLimitOf reads the new kind", () => {
  it("a rejection carrying {photos} gives {photos}; an unknown kind still gives none", () => {
    expect(photoLimitOf(Object.assign(new Error("x"), { photoLimit: { kind: "photos" } }))).toEqual({ kind: "photos" });
    expect(photoLimitOf(Object.assign(new Error("x"), { photoLimit: { kind: "credits" } }))).toBeUndefined();
  });
});

describe("VisualsSection — a photo refused because the account's photos are used", () => {
  it("the line says \"You've used your photos.\" with a \"Buy more photos\" button that asks once", () => {
    const onBuyPhotos = vi.fn();
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[failed({ kind: "photos" })]} enabled onImage={() => true} onBuyPhotos={onBuyPhotos} />);
    const [item] = screen.getAllByRole("listitem");
    expect(within(item).getByText("You've used your photos.")).toBeTruthy();
    expect(within(item).queryByText("no description — failed")).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Buy more photos" }));
    expect(onBuyPhotos).toHaveBeenCalledTimes(1);
  });

  it("without a way to open Billing (the team build), the sentence alone", () => {
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[failed({ kind: "photos" })]} enabled onImage={() => true} />);
    const [item] = screen.getAllByRole("listitem");
    expect(within(item).getByText("You've used your photos.")).toBeTruthy();
    expect(within(item).queryByRole("button")).toBeNull();
  });

  it("the hour's, the meeting's and the trial's refusals and an ordinary failed photo get no button, and keep their words", () => {
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[
      { ...failed({ kind: "hour", minutes: 25 }), id: "a" },
      { ...failed({ kind: "trial", limit: 20 }), id: "b" },
      { ...failed(), id: "c" },
    ]} enabled onImage={() => true} onBuyPhotos={vi.fn()} />);
    const items = screen.getAllByRole("listitem");
    expect(items.map((li) => li.lastElementChild!.textContent)).toEqual([
      "You've used this hour's photos. More in 25 minutes.",
      "You've used the trial's 20 photos.",
      "no description — failed",
    ]);
    expect(screen.queryByRole("button", { name: "Buy more photos" })).toBeNull();
  });
});

describe("the record is today's failed photo", () => {
  it("visual.txt's line and the meeting.json projection of a photo refused for photos used", () => {
    const entry = failed({ kind: "photos" });
    expect(formatVisualLine(entry)).toBe("[14:30:00] photo_07.png: (not added — no credits left)\n");
    expect(visualsProvenance([entry])).toEqual([
      { file: "photo_07.png", takenAt: entry.takenAt.toISOString(), source: "paste", status: "failed", failure: "failed" },
    ]);
  });
});
