// @vitest-environment jsdom
// The Meetings screen's Claude line: one muted line right under the search box, before the filters, while the box is
// empty (spaces only count as empty). It goes at the first key, before any search is sent, so it never sits between
// the box and the hits, and comes back when the box is cleared. It is on the "Indexing is off" screen too (the page
// explains the switch) and not on a meeting's page. Its one button calls the screen's `openPluginPage` once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { renderInShell } from "../../../helpers/renderInShell";
import { fakeIndex } from "./fakeIndex";

const LINE = "Search your meetings with Claude →";
const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

let f: ReturnType<typeof fakeIndex>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mount() {
  const openPluginPage = vi.fn();
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} openPluginPage={openPluginPage} />);
  await flush();
  return openPluginPage;
}
const box = () => screen.getByRole("searchbox", { name: "Search meetings" });
const line = () => screen.queryByRole("button", { name: LINE });
const type = (value: string) => act(async () => { fireEvent.change(box(), { target: { value } }); });

describe("the Meetings screen's Claude line", () => {
  it("sits right under the search box, before the filters, while the box is empty", async () => {
    await mount();
    const hint = line()!.closest('[data-slot="plugin-hint"]')!;
    expect(hint.getAttribute("data-form")).toBe("line");
    expect(box().nextElementSibling).toBe(hint);
    expect(hint.compareDocumentPosition(screen.getByRole("group", { name: "Filters" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("goes at the first key, before any search is sent, and comes back when the box is cleared or holds only spaces", async () => {
    await mount();
    await type("p");
    expect(line()).toBeNull();
    expect(f.client.search).not.toHaveBeenCalled();
    await type("pricing");
    expect(line()).toBeNull();
    await type("   ");
    expect(line()).not.toBeNull();
    await type("");
    expect(line()).not.toBeNull();
  });

  it("its button calls openPluginPage once", async () => {
    const openPluginPage = await mount();
    fireEvent.click(line()!);
    expect(openPluginPage).toHaveBeenCalledTimes(1);
  });

  it("is on the Indexing is off screen too, where there is no search box", async () => {
    f.off();
    const openPluginPage = await mount();
    expect(screen.getByText("Indexing is off")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(line()!);
    expect(openPluginPage).toHaveBeenCalledTimes(1);
  });

  it("is not on a meeting's page", async () => {
    await mount();
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]); });
    await flush();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(line()).toBeNull();
  });
});
