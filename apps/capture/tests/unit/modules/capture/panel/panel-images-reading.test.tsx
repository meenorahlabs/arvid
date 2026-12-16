// @vitest-environment jsdom
// A screenshot's line in the panel's Images tab, as in the main window's row:
// "Reading…" while it waits in Arvid Open (the snapshot's screenshotsRead),
// "Describing…" in the team build, the reading's first line once read. A
// photo's line is today's.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PanelImages } from "@/modules/capture/panel/PanelImages";
import { PanelView } from "@/modules/capture/panel/PanelView";
import type { PanelSnapshot, PanelVisual } from "@/modules/capture/lib/panelBridge";
import { makeT } from "@/shell/services";

afterEach(() => { cleanup(); });

const t = makeT("en");
const AT = new Date(2026, 8, 8, 10, 42).toISOString();
const images = { notice: null, sending: [], take: vi.fn(), paste: vi.fn() };
const shot = (over: Partial<PanelVisual> = {}): PanelVisual => ({ id: "s", file: "photo_02.png", at: AT, source: "screen", kind: "screenshot", status: "pending", ...over });
const lineOf = (v: PanelVisual, screenshotsRead: boolean) => {
  render(<PanelImages visuals={[v]} enabled images={images} t={t} screenshotsRead={screenshotsRead} />);
  return screen.getByRole("listitem").lastElementChild!.textContent;
};

describe("the panel's line of a screenshot", () => {
  it("waiting: reading… in Arvid Open, describing… in the team build", () => {
    expect(lineOf(shot(), true)).toBe("Reading…");
    cleanup();
    expect(lineOf(shot(), false)).toBe("Describing…");
  });

  it("read: the reading's first line only", () => {
    expect(lineOf(shot({ status: "described", text: "A slide.\nQ3 plan | Ann" }), true)).toBe("A slide.");
  });

  it("a photo's lines are today's in both builds", () => {
    const photo: PanelVisual = { id: "p", file: "photo_01.png", at: AT, source: "paste", status: "pending" };
    expect(lineOf(photo, true)).toBe("Describing…");
    cleanup();
    expect(lineOf({ ...photo, status: "described", text: "A whiteboard." }, true)).toBe("A whiteboard.");
  });

  it("PanelView hands the snapshot's word on to the tab", () => {
    const snapshot: PanelSnapshot = {
      v: 1, origin: "o", seq: 1, sentAt: 0, phase: "live",
      legStatus: { you: true, them: true }, degradedLegs: { you: false, them: false, unattributed: false },
      micMuted: false, dual: false, startedAt: null, name: "Standup", eventId: "e1", interim: null,
      tail: [], notes: [], visuals: [shot()], imagesOpen: true, assistEnabled: true, assists: [], screenshotsRead: true,
    } as PanelSnapshot;
    render(<PanelView snapshot={snapshot} stale={false} elapsedSeconds={0} t={t} onStop={vi.fn()} onNote={vi.fn()}
      onVisual={vi.fn(async () => "ok" as const)} onCamera={vi.fn()} onScreenshot={vi.fn()} onAsk={vi.fn()} onOpenAssist={vi.fn()}
      onShowMain={vi.fn()} onMoveDisplay={vi.fn()} onKeyboard={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /images/i }));
    expect(screen.getByRole("listitem").lastElementChild!.textContent).toBe("Reading…");
  });
});
