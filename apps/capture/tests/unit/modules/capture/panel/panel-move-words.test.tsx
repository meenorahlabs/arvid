// @vitest-environment jsdom
// The panel's screen button. Rust decides what a press does: a panel that was moved goes back to the right edge of
// the screen it is on, and a panel already there goes to the other screen. The button's words say both, as its name
// and its hover text, in English and Norwegian.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { PanelView } from "@/modules/capture/panel/PanelView";
import { makeT } from "@/shell/services";
import type { PanelSnapshot } from "@/modules/capture/lib/panelBridge";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const WORDS = {
  en: "Back to the screen edge. Press again for the other screen.",
  nb: "Tilbake til skjermkanten. Trykk igjen for den andre skjermen.",
} as const;

function snap(): PanelSnapshot {
  return {
    v: 1,
    origin: "o",
    seq: 1,
    sentAt: 0,
    phase: "live",
    legStatus: { you: true, them: true },
    degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false,
    dual: false,
    startedAt: null,
    name: "Standup",
    eventId: "e1",
    interim: null,
    tail: [],
    notes: [],
    visuals: [],
    imagesOpen: true,
    assistEnabled: false,
    assists: [],
  };
}

function draw(lang: "en" | "nb") {
  const onMoveDisplay = vi.fn();
  render(
    <PanelView
      snapshot={snap()}
      stale={false}
      elapsedSeconds={0}
      t={makeT(lang)}
      onStop={vi.fn()}
      onNote={vi.fn()}
      onVisual={vi.fn(async () => "ok" as const)}
      onCamera={vi.fn()}
      onScreenshot={vi.fn()}
      onOpenImages={vi.fn()}
      onAsk={vi.fn()}
      onOpenAssist={vi.fn()}
      onHide={vi.fn()}
      onShowMain={vi.fn()}
      onMoveDisplay={onMoveDisplay}
      onKeyboard={vi.fn()}
      onOpenInAssistant={vi.fn()}
    />,
  );
  return onMoveDisplay;
}

describe("the panel's screen button", () => {
  for (const lang of ["en", "nb"] as const) {
    it(`says it goes back to the screen edge and to the other screen on a second press (${lang})`, () => {
      expect(makeT(lang)("capture.panel.moveDisplay")).toBe(WORDS[lang]);
      const onMoveDisplay = draw(lang);
      const button = screen.getByRole("button", { name: WORDS[lang] });
      expect(button.getAttribute("title")).toBe(WORDS[lang]);
      fireEvent.click(button);
      expect(onMoveDisplay).toHaveBeenCalledTimes(1);
    });
  }
});
