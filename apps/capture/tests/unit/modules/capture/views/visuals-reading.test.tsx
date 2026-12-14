// @vitest-environment jsdom
// A screenshot's line in the main window's image row (Ruling 15): "reading…"
// while it waits in Arvid Open, "describing…" in the team build (whose
// meeting server describes it like a photo); once read, the line is the
// reading's first line (the sentence that names what it shows). A photo's
// line is today's.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { VisualsSection } from "@/modules/capture/views/visuals";
import type { VisualEntry } from "@/modules/capture/lib/visualContext";

afterEach(() => { cleanup(); });

const AT = new Date(2026, 8, 8, 10, 42, 13);
const READING = "A spreadsheet of Q3 prices by product.\nProduct | Q3 | Q4\nBasic | 420 | 450";
const shot = (over: Partial<VisualEntry> = {}): VisualEntry => ({ id: "s", file: "photo_02.png", takenAt: AT, source: "screen", kind: "screenshot", status: "pending", ...over });
const photo = (over: Partial<VisualEntry> = {}): VisualEntry => ({ id: "p", file: "photo_01.jpg", takenAt: AT, source: "camera", status: "pending", ...over });
function statusOf(entry: VisualEntry, screenshotsRead: boolean): string {
  renderInShell(<VisualsSection entries={[entry]} enabled onImage={() => true} onCamera={vi.fn()} onScreenshot={vi.fn()} screenshotsRead={screenshotsRead} />);
  return screen.getByRole("listitem").children[2].textContent ?? "";
}

describe("a screenshot's line in the row", () => {
  it("waiting, in Arvid Open: reading…", () => { expect(statusOf(shot(), true)).toBe("reading…"); });
  it("waiting, in the team build: describing…", () => { expect(statusOf(shot(), false)).toBe("describing…"); });
  it("a waiting photo says describing… in both builds", () => {
    expect(statusOf(photo(), true)).toBe("describing…");
    cleanup();
    expect(statusOf(photo(), false)).toBe("describing…");
  });
  it("read: the reading's first line only", () => {
    expect(statusOf(shot({ status: "described", text: READING }), true)).toBe("A spreadsheet of Q3 prices by product.");
  });
  it("a described photo shows its whole description, as today", () => {
    expect(statusOf(photo({ status: "described", text: "A whiteboard with three boxes." }), true)).toBe("A whiteboard with three boxes.");
  });
});
