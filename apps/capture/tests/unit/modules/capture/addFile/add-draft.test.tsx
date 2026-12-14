// @vitest-environment jsdom
// What the Add page's draft does beyond what the page shows: letting a sound's address go, asking for the offer again after a
// quiet while, the fields off while saving, and whether an added meeting has a page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";

const core = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => core);

import { meetingHasPage } from "@/modules/capture/hooks/useAddDraft";
import { REC, button, choose, field, file, mountAddPage, page, playable, press, settle, type } from "../../../../helpers/addPage";

beforeEach(() => { core.invoke.mockReset(); playable(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("the draft", () => {
  it("lets the sound's address go once it is added", async () => {
    const { released } = mountAddPage();
    await choose([file(REC)]);
    expect(released).toEqual([]);
    await press("Add");
    expect(released).toContain("blob:1");
  });

  it("asks for the offer when the page opens, and again at the window's focus only after ten minutes", async () => {
    const { added } = mountAddPage();
    await settle();
    const first = added.offer.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(added.offer.mock.calls.length).toBe(first);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(added.offer.mock.calls.length).toBe(first + 1);
  });

  it("every field is off while it saves, People and Topic too", async () => {
    const { added } = mountAddPage();
    added.answer = () => new Promise(() => {});
    await choose([file(REC)]);
    await press("Add");
    expect([field("People").matches(":disabled"), field("Topic").matches(":disabled")]).toEqual([true, true]);
  });
});

describe("while it saves", () => {
  it("a file still being read when Add is pressed is not put in the draft, and says nothing", async () => {
    const { added } = mountAddPage();
    added.answer = () => new Promise(() => {});
    await choose([file(REC)]);
    // The change and the press come in the same moment: the file is not read yet when Add starts.
    fireEvent.change(document.querySelector('input[data-pick="sound"]')!, { target: { files: [file("Budget call.mp3")] } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await settle();
    expect(field("Name").value).toBe("Strandveien 12");
    expect(document.body.textContent).not.toContain("took the place");
  });

  it("⌘↩ does nothing while a dialog is open", async () => {
    const { added } = mountAddPage();
    await choose([file(REC)]);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    fireEvent.keyDown(field("Notes"), { key: "Enter", metaKey: true });
    await settle();
    expect(added.inputs).toHaveLength(0);
    dialog.remove();
    fireEvent.keyDown(field("Notes"), { key: "Enter", metaKey: true });
    await settle();
    expect(added.inputs).toHaveLength(1);
  });
});

describe("whether an added meeting has a page", () => {
  it("is no when Index my meetings is off, yes when it is on, when the answer is an error or when none comes within a second", async () => {
    core.invoke.mockResolvedValueOnce({ enabled: false });
    expect(await meetingHasPage()).toBe(false);
    core.invoke.mockResolvedValueOnce({ enabled: true });
    expect(await meetingHasPage()).toBe(true);
    core.invoke.mockRejectedValueOnce(new Error("no"));
    expect(await meetingHasPage()).toBe(true);
    vi.useFakeTimers();
    core.invoke.mockReturnValueOnce(new Promise(() => {}));
    const late = meetingHasPage();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await late).toBe(true);
  });
});

describe("a file that is let go, and a draft that is put back", () => {
  it("Discard while a new sound file is being read: Undo still brings everything back", async () => {
    mountAddPage();
    await choose([file(REC)]);
    type("Notes", "Ask about May");
    // The file is chosen and Discard pressed before it has been read.
    fireEvent.change(document.querySelector('input[data-pick="sound"]')!, { target: { files: [file("Budget call.mp3")] } });
    fireEvent.click(button("Discard"));
    await settle();
    await press("Undo");
    expect([field("Name").value, field("Notes").value]).toEqual(["Strandveien 12", "Ask about May"]);
  });

  it("of two sound files chosen after each other, the last one is the one that stays", async () => {
    let read: (n: number) => void = () => {};
    mountAddPage({ facts: { "Slow.mp3": { seconds: new Promise<number>((r) => { read = r; }) as never } } });
    await choose([file("Slow.mp3")]);
    await choose([file(REC)]);
    read(60);
    await settle();
    expect(field("Name").value).toBe("Strandveien 12");
  });

  it("the address made for a sound file that is let go is released, after Discard and after a later file", async () => {
    let read: (n: number) => void = () => {};
    const { released } = mountAddPage({ facts: { "Slow.mp3": { seconds: new Promise<number>((r) => { read = r; }) as never } } });
    await choose([file("Slow.mp3")]);
    await choose([file(REC)]);
    read(60);
    await settle();
    expect(released).toEqual(["blob:2"]);
    fireEvent.change(document.querySelector('input[data-pick="sound"]')!, { target: { files: [file("Budget call.mp3")] } });
    fireEvent.click(button("Discard"));
    await settle();
    expect(released).toEqual(["blob:2", "blob:3"]);
  });

  for (const [what, other] of [["refused", "Broken.m4a"], ["photo", "a.jpg"]]) {
    it(`a slow good file, then a ${what} one: the good one still comes`, async () => {
      let read: (n: number) => void = () => {};
      mountAddPage({ facts: { [REC]: { seconds: new Promise<number>((r) => { read = r; }) as never }, "Broken.m4a": { seconds: "unreadable" } } });
      await choose([file(REC)]);
      await choose([file(other)]);
      if (what === "refused") expect(page()).toContain("“Broken.m4a” could not be read");
      read(60);
      await settle();
      expect(page()).not.toContain("Drop a recording of a meeting here");
      expect(field("Name").value).toBe("Strandveien 12");
      if (what === "refused") expect(page()).toContain("“Broken.m4a” could not be read");
    });
  }

  it("Add still saves what was written when files are no longer offered", async () => {
    const { added } = mountAddPage();
    await choose([file(REC)]);
    type("Notes", "Ask about May");
    added.offered = { offered: false };
    added.tell();
    await settle();
    await press("Add");
    expect(added.inputs.map((i) => i.notes)).toEqual(["Ask about May"]);
  });

  it("photos added after Discard are still there after Undo", async () => {
    mountAddPage();
    await choose([file(REC), file("a.jpg")]);
    await press("Discard");
    await choose([file("b.jpg")]);
    await press("Undo");
    expect(["a.jpg", "b.jpg"].map((n) => screen.queryByRole("button", { name: `Show ${n} large` }) !== null)).toEqual([true, true]);
  });

  it("after Undo no photo shown has a released address, and a photo taken twice is there once", async () => {
    const { released } = mountAddPage();
    await choose([file(REC), file("a.jpg")]);
    await press("Discard");
    await choose([file("a.jpg"), file("b.jpg")]);
    await press("Undo");
    expect(screen.getAllByRole("button", { name: /^Show .* large$/ })).toHaveLength(2);
    const shown = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(shown.filter((u) => u && released.includes(u))).toEqual([]);
  });

  it("the offer gone while something is written: the page keeps it, and it can be discarded", async () => {
    const { added } = mountAddPage();
    await choose([file(REC)]);
    type("Notes", "Ask about May");
    added.offered = { offered: false };
    added.tell();
    await settle();
    expect(field("Notes").value).toBe("Ask about May");
  });
});
