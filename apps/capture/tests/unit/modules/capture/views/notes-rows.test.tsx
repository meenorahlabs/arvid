// @vitest-environment jsdom
// The notes' rows follow the notes' width: a note whose text needs more rows once the transcript sits beside the notes
// grows to show them all, so no line of the person's notes is cut off by the narrower column.
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { WorkArea } from "@/modules/capture/views/transcript-sheet";
import { NotesSection } from "@/modules/capture/views/notes";
import type { SheetState } from "@/modules/capture/hooks/useSheetState";
import type { Captions } from "@arvid/core/hooks/useCaptions";

const noop = () => {};
const captions: Captions = {
  source: { text: "", isFinal: true }, translations: {}, history: [], summaries: [], finalsCount: 0, translationFrames: 0,
  phase: "live", endReason: null, sttDegraded: false, sttDegradedLegs: { you: false, them: false, unattributed: false },
  sttDegradedEpisodes: 0, orphanInterimDrops: 0,
};
const blocks = [{ id: "b0", at: new Date(2026, 11, 18, 10, 2), text: "Agenda point 1: Kari goes through the budget for next year with every number from the meeting, line by line, and nobody interrupts her." }];

// jsdom has no ResizeObserver and lays nothing out: this one reports a 1400 px work area; a note needs 2 rows (56 px)
// at the full width and 3 rows (84 px) in the narrower column beside the transcript.
// Every observed box is told again after the first layout, as a browser tells each box whose size changed.
const watched: { el: Element; cb: ResizeObserverCallback; ro: ResizeObserver }[] = [];
const tell = (o: (typeof watched)[number]) => o.cb([{ target: o.el, borderBoxSize: [{ inlineSize: 1400, blockSize: 700 }], contentRect: { width: 1400, height: 700 } } as unknown as ResizeObserverEntry], o.ro);
class WideObserver {
  private readonly cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe(el: Element) { const o = { el, cb: this.cb, ro: this as unknown as ResizeObserver }; watched.push(o); tell(o); }
  unobserve() {}
  disconnect() { for (let i = watched.length - 1; i >= 0; i--) if (watched[i].ro === (this as unknown)) watched.splice(i, 1); }
}

function Host() {
  const [sheet, setSheet] = useState<SheetState>({ open: null, width: null });
  return (
    <WorkArea
      notes={<NotesSection details={{ name: "Weekly planning", participants: "", topic: "", references: "" }} onDetails={noop}
        titleLocked={false} notes={blocks} onNotes={noop} onFlush={noop} statusLine="" barEnd={null} />}
      captions={captions} isLive recording showTab sheet={sheet}
      onOpen={(open) => setSheet((s) => ({ ...s, open }))} onWidth={(width) => setSheet((s) => ({ ...s, width }))} />
  );
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the notes' rows beside the transcript", () => {
  it("a note shown in the narrower column beside the transcript shows all its rows", () => {
    vi.stubGlobal("ResizeObserver", WideObserver);
    vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) {
      return this.closest<HTMLElement>('[data-slot="notes-column"]')?.style.width ? 84 : 56;
    });
    renderInShell(<Host />);
    act(() => { for (const o of [...watched]) tell(o); });
    expect(document.querySelector('[data-slot="transcript-sheet"]')?.getAttribute("data-mode")).toBe("beside");
    const note = document.querySelector<HTMLTextAreaElement>('[data-slot="notes-column"] textarea[rows="1"]')!;
    expect(note.style.height, "the note is as tall as its rows at the beside width").toBe("84px");
  });
});
