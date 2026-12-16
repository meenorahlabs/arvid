/* @vitest-environment jsdom */
// The photo list's line for a photo refused at a photo limit: the sentence
// takes the place of "No description — failed" in that photo's line, from the
// entry's photoLimit (the minutes fixed when the photo was refused). Every
// other failed photo keeps today's words. nb.ts holds the same sentences.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { VisualsSection } from "@/modules/capture/views/visuals";
import type { PhotoLimit, VisualEntry } from "@/modules/capture/lib/visualContext";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const failed = (photoLimit?: PhotoLimit, over: Partial<VisualEntry> = {}): VisualEntry => ({
  id: "v", file: "photo_07.png", takenAt: new Date(2026, 8, 8, 14, 30, 0), source: "paste",
  status: "failed", failure: "failed", ...(photoLimit ? { photoLimit } : {}), ...over,
});

/** The status text of the one listed photo (the line's last span). */
function lineText(entry: VisualEntry, shell = stubShell()): string {
  cleanup();
  renderInShell(<VisualsSection onCamera={vi.fn()} entries={[entry]} enabled onImage={() => true} />, { shell });
  const [item] = screen.getAllByRole("listitem");
  return item.lastElementChild!.textContent ?? "";
}

describe("VisualsSection — a photo refused at a photo limit (en)", () => {
  const CASES: Array<[PhotoLimit, string]> = [
    [{ kind: "hour", minutes: 25 }, "You've used this hour's photos. More in 25 minutes."],
    [{ kind: "hour", minutes: 2 }, "You've used this hour's photos. More in 2 minutes."],
    [{ kind: "hour", minutes: 1 }, "You've used this hour's photos. More in 1 minute."],
    [{ kind: "hour", minutes: 60 }, "You've used this hour's photos. More in 60 minutes."],
    [{ kind: "meeting" }, "You've used this meeting's photos."],
    [{ kind: "trial", limit: 20 }, "You've used the trial's 20 photos."],
    [{ kind: "trial", limit: 3 }, "You've used the trial's 3 photos."],
    [{ kind: "trial", limit: 1 }, "You've used the trial's 1 photo."],
  ];
  for (const [photoLimit, words] of CASES) {
    it(`${JSON.stringify(photoLimit)} → "${words}"`, () => {
      expect(lineText(failed(photoLimit))).toBe(words);
    });
  }

  it("a failed photo without a photoLimit keeps today's words", () => {
    expect(lineText(failed())).toBe("No description — failed");
  });

  it("an unavailable photo keeps its own words whatever it carries", () => {
    expect(lineText(failed({ kind: "meeting" }, { failure: "unavailable" }))).toBe("No description — not available");
  });

  it("the sentence is not counted down: rendered ten minutes later, the same entry says the same minutes", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const entry = failed({ kind: "hour", minutes: 25 });
    vi.setSystemTime(new Date(2026, 8, 8, 14, 30, 0));
    expect(lineText(entry)).toBe("You've used this hour's photos. More in 25 minutes.");
    vi.setSystemTime(new Date(2026, 8, 8, 14, 40, 0));
    expect(lineText(entry)).toBe("You've used this hour's photos. More in 25 minutes.");
  });
});

describe("the Norwegian table (authored, not yet registered: nb.ts's header)", () => {
  const NB: Array<[MessageKey, string]> = [
    ["capture.visual.hourUsed", "Du har brukt bildene for denne timen. Flere om {minutes} minutter."],
    ["capture.visual.hourUsedOne", "Du har brukt bildene for denne timen. Flere om 1 minutt."],
    ["capture.visual.meetingUsed", "Du har brukt bildene for dette møtet."],
    ["capture.visual.trialUsed", "Du har brukt prøveperiodens {limit} bilder."],
    ["capture.visual.trialUsedOne", "Du har brukt prøveperiodens 1 bilde."],
  ];
  it("holds each sentence, key for key with en", () => {
    for (const [key, words] of NB) {
      expect(key in en, key).toBe(true);
      expect(nb[key], key).toBe(words);
    }
  });

  it("through a Norwegian t, the line reads in Norwegian with the minutes and the figure", () => {
    const t = (key: MessageKey, params?: Record<string, string | number>) =>
      (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
    const shell = stubShell({ locale: "nb", t });
    expect(lineText(failed({ kind: "hour", minutes: 25 }), shell)).toBe("Du har brukt bildene for denne timen. Flere om 25 minutter.");
    expect(lineText(failed({ kind: "hour", minutes: 1 }), shell)).toBe("Du har brukt bildene for denne timen. Flere om 1 minutt.");
    expect(lineText(failed({ kind: "meeting" }), shell)).toBe("Du har brukt bildene for dette møtet.");
    expect(lineText(failed({ kind: "trial", limit: 20 }), shell)).toBe("Du har brukt prøveperiodens 20 bilder.");
    expect(lineText(failed({ kind: "trial", limit: 1 }), shell)).toBe("Du har brukt prøveperiodens 1 bilde.");
  });
});
