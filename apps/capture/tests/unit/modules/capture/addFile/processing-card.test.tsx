// @vitest-environment jsdom
// Home's "Processing" card also has the sound files in work, each a way to its meeting, in the same short words as the
// Meetings screen; and the bus hands the Meetings screen what Capture registered.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { CaptureContext } from "@/modules/capture/activity/context";
import { ProcessingCard } from "@/modules/capture/views/home-cards";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { createMeetingBus } from "@/shell/meeting";
import { fakeAdded } from "../../../../helpers/addFakes";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";

vi.mock("@tauri-apps/api/path", () => ({ documentDir: async () => "/d/" }));
vi.mock("@tauri-apps/plugin-fs", () => ({ BaseDirectory: { Document: 6 }, mkdir: async () => {} }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: async () => {} }));
afterEach(cleanup);

const card = (added: unknown, navigate = vi.fn()) => {
  renderInShell(<CaptureContext.Provider value={{ uploadJobs: [], addedFiles: added } as never}><ProcessingCard /></CaptureContext.Provider>, { shell: stubShell({ navigate }) });
  return navigate;
};

describe("Home's Processing card", () => {
  it("lists the files in work and opens their meetings; a finished or stopped one is not there", () => {
    const added = fakeAdded();
    added.items = [
      { folder: "a", name: "New roof", state: { at: "working", step: "writing", sent: 100, photos: { done: 0, of: 0 } } },
      { folder: "b", name: "Budget call", state: { at: "waiting" } },
      { folder: "c", name: "Stopped", state: { at: "stopped", why: "failed", again: true } },
      { folder: "d", name: "Finished", state: { at: "done", summary: true } },
    ];
    const navigate = card(added);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["New roofWriting the transcript", "Budget callWaiting for the one before"]);
    fireEvent.click(screen.getByRole("button", { name: /Budget call/ }));
    expect(navigate).toHaveBeenCalledWith({ module: "meetings", params: { id: "b" } });
    added.tell([]);
    expect(document.body.textContent).toBe("");
  });

  it("is not there without added files", () => {
    card(null);
    expect(document.body.textContent).toBe("");
  });
});

describe("the short state words", () => {
  it("are the same on Capture's and Home's side and in Meetings", () => {
    for (const table of [en, nb] as Array<Record<string, string>>) {
      for (const word of ["sending", "writing", "waiting", "noYet", "none"]) {
        expect(table[`meetings.added.${word}`], word).toBeTruthy();
        expect(table[`meetings.added.${word}`], word).toBe(table[`capture.add.${word}`]);
      }
    }
  });
});

describe("the meeting bus", () => {
  it("holds one service: the last one registered, until its own unregister", () => {
    const bus = createMeetingBus();
    expect(bus.addedFiles()).toBeNull();
    const [a, b] = [fakeAdded(), fakeAdded()] as never[];
    const offA = bus.registerAddedFiles(a);
    const offB = bus.registerAddedFiles(b);
    offA();
    expect(bus.addedFiles()).toBe(b);
    offB();
    expect(bus.addedFiles()).toBeNull();
  });
});
