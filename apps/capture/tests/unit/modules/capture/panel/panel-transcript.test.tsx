// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PanelTranscript } from "@/modules/capture/panel/PanelTranscript";
import type { PanelLine } from "@/modules/capture/lib/panelBridge";
import { makeT } from "@/shell/services";

afterEach(cleanup);

function show(tail: PanelLine[]) {
  const { container } = render(<PanelTranscript tail={tail} interim={null} t={makeT("nb")} />);
  return [...container.querySelectorAll("[data-slot=speaker-mark]")].map((mark) => mark.textContent);
}

describe("the panel transcript", () => {
  it("labels the first visible turn and resets after an unlabelled source", () => {
    expect(show([
      { kind: "source", speaker: "them", text: "En", ts: 1 },
      { kind: "source", speaker: "them", text: "To", ts: 2 },
      { kind: "source", text: "Tre", ts: 3 },
      { kind: "source", speaker: "them", text: "Fire", ts: 4 },
    ])).toEqual(["De", "De"]);
    expect(screen.getByText("En").classList.contains("text-foreground")).toBe(true);
    expect(screen.getByText("original")).toBeTruthy();
  });

  it("follows a new turn when the panel tail is full", () => {
    const panel = (ts: number) => (
      <PanelTranscript tail={[{ kind: "source", speaker: "you", text: "Next", ts }]} interim={null} t={makeT("en")} />
    );
    const { container, rerender } = render(panel(1));
    const list = container.firstElementChild!;
    Object.defineProperty(list, "scrollHeight", { value: 800 });
    rerender(panel(2));
    expect(list.scrollTop).toBe(800);
  });

  it("keeps translations in order without restarting the speaker's turn", () => {
    expect(show([
      { kind: "source", speaker: "you", text: "Hei", ts: 1 },
      { kind: "translation", lang: "en", text: "Hi", ts: 2 },
      { kind: "source", speaker: "you", text: "Hører du meg?", ts: 3 },
      { kind: "source", speaker: "them", text: "Ja", ts: 4 },
    ])).toEqual(["Du", "De"]);
    expect(screen.getByText("en")).toBeTruthy();
    expect([...document.querySelectorAll("[dir=auto]")].map((line) => line.textContent)).toEqual(["Hei", "Hi", "Hører du meg?", "Ja"]);
    expect(screen.getByText("Hei").classList.contains("text-foreground/55")).toBe(true);
    expect(screen.getByText("Hi").classList.contains("text-foreground")).toBe(true);
  });
});
