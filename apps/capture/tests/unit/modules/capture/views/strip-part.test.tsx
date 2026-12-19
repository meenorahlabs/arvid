// @vitest-environment jsdom
// Capture's part of the session strip (views/strip-part.tsx). While a meeting runs it is, in this order: the credits
// line as the meeting screen drew it (BalanceLine, word for word, with its minute clock and its "Top up" or "Buy more
// photos", without its top padding), then the archive words or the button that says saving stopped, then "Open
// folder". Outside a meeting it draws nothing; the meeting screen's header row has the archive words and "Open folder"
// again then.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { BalanceLine, type BalanceFigures } from "@/modules/capture/views/balance";
import { CaptureStripPart, StripPartView } from "@/modules/capture/views/strip-part";
import { CaptureContext } from "@/modules/capture/activity/context";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const NOW = Date.now();
const MINUTES: BalanceFigures = { balanceMin: 142, at: NOW, photos: 0 };
/** What BalanceLine itself says for these figures, drawn on its own. */
function balanceWords(balance: BalanceFigures): string {
  const { container, unmount } = renderInShell(<BalanceLine balance={balance} />);
  const words = container.querySelector("span")!.textContent ?? "";
  unmount();
  return words;
}

describe("Capture's part of the session strip", () => {
  it("draws the credits line word for word without its top padding, then the archive words, then Open folder", () => {
    const words = balanceWords(MINUTES);
    expect(words).toBe("142 minutes · You've used your photos.");
    const buy = vi.fn();
    const open = vi.fn();
    const { container } = renderInShell(<StripPartView balance={MINUTES} onBuyPhotos={buy} sync="syncing" onSyncSettings={() => {}} onOpenFolder={open} />);
    const line = container.querySelector("p")!;
    expect(line.firstElementChild?.textContent).toBe(words);
    expect(line.className.split(" ")).not.toContain("pt-2");
    expect(container.textContent).toBe(`${words}Buy more photosSaving to the archive…Open folder`);
    fireEvent.click(screen.getByRole("button", { name: "Buy more photos" }));
    fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
    expect([buy.mock.calls.length, open.mock.calls.length]).toEqual([1, 1]);
  });

  it("says the archive words as the header row says them, and when saving stopped its button opens Settings", () => {
    const settings = vi.fn();
    const view = (sync: "synced" | "partial" | "off") => <StripPartView balance={null} sync={sync} onSyncSettings={settings} onOpenFolder={null} />;
    const { container, rerender } = renderInShell(view("synced"));
    expect(container.textContent).toBe("Saved to the archive");
    rerender(view("partial"));
    expect(container.textContent).toBe("Some files were not sent. Arvid tries again.");
    rerender(view("off"));
    fireEvent.click(screen.getByRole("button", { name: "Not saving to the archive — open Settings" }));
    expect(settings).toHaveBeenCalledTimes(1);
  });

  it("draws nothing without figures, archive words or a folder", () => {
    const { container } = renderInShell(<StripPartView balance={null} sync={null} onSyncSettings={() => {}} onOpenFolder={null} />);
    expect(container.innerHTML).toBe("");
  });

  it("BalanceLine keeps its top padding unless a class is given in its place, and its words do not change", () => {
    const { container, rerender } = renderInShell(<BalanceLine balance={MINUTES} />);
    expect(container.querySelector("p")!.className.split(" ")).toContain("pt-2");
    const before = container.textContent;
    rerender(<BalanceLine balance={MINUTES} className="" />);
    expect(container.querySelector("p")!.className.split(" ")).not.toContain("pt-2");
    expect(container.textContent).toBe(before);
  });

  it("reads the running meeting and draws only while it is in session", () => {
    const words = balanceWords(MINUTES);
    const session = {
      inSession: true, accountBalance: MINUTES, buyPhotos: () => {}, syncStatus: "syncing", folderName: "weekly-planning_2026-12-18_101500",
      openSettings: () => {}, startedAt: NOW, transcriptPath: "/d/arvid-capture/events/weekly-planning_2026-12-18_101500/transcript.txt", openFolder: () => {},
    };
    const view = (over: Record<string, unknown>) => (
      <CaptureContext.Provider value={{ ...session, ...over } as never}><CaptureStripPart /></CaptureContext.Provider>
    );
    const { container, rerender } = renderInShell(view({}));
    expect(container.textContent).toBe(`${words}Buy more photosSaving to the archive…Open folder`);
    rerender(view({ syncStatus: "idle", transcriptPath: null }));
    expect(container.textContent).toBe(`${words}Buy more photos`);
    rerender(view({ inSession: false }));
    expect(container.innerHTML).toBe("");
  });
});
