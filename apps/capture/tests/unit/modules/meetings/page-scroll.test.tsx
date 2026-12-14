// @vitest-environment jsdom
// The meeting's page scrolls in a part of its own, so the window itself does not: the part is one container that takes the
// focus without a ring, a hit still comes into view inside it, the pictures are watched against it, and Back brings the
// list back at the place it was left.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { observeNear } from "@/modules/meetings/lib/near";
import { renderInShell } from "../../../helpers/renderInShell";
import { FJORDLYS, fakeIndex, found, hit } from "./fakeIndex";

const flush = async () => { for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
let f: ReturnType<typeof fakeIndex>;
let scrolledIn: Array<Element | null>;
const realScroll = Element.prototype.scrollIntoView;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  scrolledIn = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledIn.push(this.closest('[data-testid="page-scroll"]'));
  } as typeof Element.prototype.scrollIntoView;
});
afterEach(() => { cleanup(); vi.useRealTimers(); Element.prototype.scrollIntoView = realScroll; });

const openFirst = async () => {
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
  await flush();
  await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]); });
  await flush();
};
const area = () => screen.getByTestId("page-scroll");

describe("the page's own scroll part", () => {
  it("is one container around the page, with a scroll of its own, that can take the focus without a ring", async () => {
    await openFirst();
    expect(screen.getAllByTestId("page-scroll")).toHaveLength(1);
    expect(area().contains(screen.getByRole("article", { name: FJORDLYS.title }))).toBe(true);
    for (const cls of ["h-full", "min-h-0", "overflow-y-auto", "overscroll-contain", "outline-none"]) expect(area().classList.contains(cls), cls).toBe(true);
    expect(area().getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(area());
  });

  it("the list screen has no such container", async () => {
    renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
    await flush();
    expect(screen.queryByTestId("page-scroll")).toBeNull();
  });

  it("a hit on a long page still comes into view, inside the container", async () => {
    renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
    await flush();
    f.answers.search = () => found({ hits: [{ meeting: FJORDLYS, passages: [hit()], more: 0 }], hit_count: 1, meeting_count: 1 });
    await act(async () => { fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "pricing" } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    await flush();
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Hits" })).getByRole("button", { name: /^Transcript, 00:14:05, lines 212–215/ })); });
    await flush();
    expect(scrolledIn).toEqual([area()]);
  });

  it("a page that opens by itself under a dialog leaves the focus in the dialog", async () => {
    const request = { id: FJORDLYS.id };
    renderInShell(<><MeetingsScreen client={f.client} openFolder={() => {}} request={request} openPluginPage={() => {}} /><div role="dialog" aria-modal="true"><input aria-label="In Settings" /></div></>);
    const field = screen.getByRole("textbox", { name: "In Settings" });
    field.focus();
    await flush(); await flush();
    expect(area()).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it("a page that opens by itself leaves a field being typed in alone", async () => {
    const request = { id: FJORDLYS.id };
    renderInShell(<><input aria-label="Elsewhere" /><MeetingsScreen client={f.client} openFolder={() => {}} request={request} openPluginPage={() => {}} /></>);
    const field = screen.getByRole("textbox", { name: "Elsewhere" });
    field.focus();
    await flush(); await flush();
    expect(area()).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it("Back brings the list back at the place it was left", async () => {
    const to = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    Object.defineProperty(window, "scrollY", { value: 420, configurable: true });
    await openFirst();
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Back" })); });
    await flush();
    expect(to).toHaveBeenLastCalledWith(0, 420);
    Reflect.deleteProperty(window, "scrollY");
  });
});

describe("pictures come near the page's own scroll part", () => {
  it("a block inside it is watched with it as the view; one outside it with the window", () => {
    const seen: Array<Element | null | undefined> = [];
    class Fake { constructor(_: unknown, o?: { root?: Element | null }) { seen.push(o?.root); } observe() {} disconnect() {} }
    const watch = observeNear(() => Fake as unknown as typeof IntersectionObserver);
    const part = document.createElement("div");
    part.setAttribute("data-near-root", "");
    const inside = document.createElement("div");
    part.appendChild(inside);
    watch(inside, () => {});
    expect(seen).toEqual([part, part]);
    seen.length = 0;
    watch(document.createElement("div"), () => {});
    expect(seen).toEqual([null, null]);
  });
});
