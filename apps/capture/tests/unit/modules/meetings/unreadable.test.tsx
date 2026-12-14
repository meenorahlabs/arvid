// @vitest-environment jsdom
// The Meetings foot line for meeting folders Arvid couldn't read, over the fake client. The count is the helper's
// `status.unreadable_meetings`, from the status read the screen already makes after every scan: at zero the line is as
// before; above zero "N couldn't be read — Show why" stands between the meeting count and Rebuild index. Show why
// opens, in the foot line itself, one row per folder of `status.unreadable` in the order given: the folder's name as
// on disk, the plain sentence for its code and "Open the folder", which opens it through the screen's openFolder(id),
// also a folder that is not among the meetings; the same button closes it. A code the screen does not know reads as a
// file it couldn't read. No code, time or system word shows, and nothing more is asked of the index for any of it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { formatDate } from "@/modules/meetings/lib/format";
import { renderInShell } from "../../../helpers/renderInShell";
import { fakeIndex, status } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await flush();
};

/** 30 Nov 2026 07:05 UTC: when the helper first saw each folder fail. Never shown. */
const SINCE = Date.UTC(2026, 10, 30, 7, 5, 0);
type Folder = { folder: string; code: string; since: number };
const DENIED: Folder = { folder: "budsjett_2026-09-03_101500", code: "denied", since: SINCE };
const GONE: Folder = { folder: "styremote_2026-09-10_140000", code: "missing", since: SINCE + 1 };
const BROKEN: Folder = { folder: "kundemote_2026-09-17_090000", code: "read_error", since: SINCE + 2 };
const NEWER: Folder = { folder: "kvartal_2026-10-01_080000", code: "made_by_a_newer_arvid", since: SINCE + 3 };
const failing = (...rows: Folder[]) => status({ unreadable_meetings: rows.length, unreadable: rows });

const SENTENCE: Record<string, string> = {
  denied: "Arvid isn't allowed to open this folder or a file in it.",
  missing: "A file disappeared while Arvid was reading it.",
  read_error: "Arvid couldn't read a file in this folder.",
};
const LIST = "Meetings that couldn't be read";

let f: ReturnType<typeof fakeIndex>;
let openFolder: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  openFolder = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function mount() {
  renderInShell(<MeetingsScreen client={f.client} openFolder={openFolder} />);
  await flush();
}
const foot = () => screen.getByRole("contentinfo");
const click = async (el: HTMLElement) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};
const focus = async () => {
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await flush();
};
/** How often the screen has asked the index each thing. */
const asked = () => Object.fromEntries(
  (["status", "scan", "rebuild", "list", "search", "meeting", "lines"] as const).map((m) => [m, f.client[m].mock.calls.length]),
);

describe("the foot line for meeting folders that couldn't be read", () => {
  it("every folder read: the foot line is as it was", async () => {
    await mount();
    expect(f.client.status).toHaveBeenCalled();
    expect(foot().textContent).toBe("2 meetings in the search index · Rebuild index");
    expect(screen.queryByRole("button", { name: "Show why" })).toBeNull();
  });

  it("one and many: the count stands between the meeting count and Rebuild index", async () => {
    f.answers.status = () => failing(DENIED);
    await mount();
    expect(foot().textContent).toBe("2 meetings in the search index · 1 couldn't be read — Show why · Rebuild index");
    f.answers.status = () => failing(DENIED, GONE, BROKEN);
    await focus();
    expect(foot().textContent).toBe("2 meetings in the search index · 3 couldn't be read — Show why · Rebuild index");
  });

  it("Show why opens the list in the foot line, one row per folder in the helper's order, and the same button closes it", async () => {
    f.answers.status = () => failing(DENIED, GONE, BROKEN);
    await mount();
    const show = screen.getByRole("button", { name: "Show why" });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("list", { name: LIST })).toBeNull();
    await click(show);
    const hide = screen.getByRole("button", { name: "Hide why" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    const list = within(foot()).getByRole("list", { name: LIST });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    [DENIED, GONE, BROKEN].forEach((r, i) => {
      expect(within(rows[i]).getByText(r.folder)).toBeTruthy();
      expect(within(rows[i]).getByText(SENTENCE[r.code])).toBeTruthy();
      expect(within(rows[i]).getAllByRole("button").map((b) => b.textContent)).toEqual(["Open the folder"]);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await click(hide);
    expect(screen.queryByRole("list", { name: LIST })).toBeNull();
    expect(screen.getByRole("button", { name: "Show why" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("Open the folder opens that row's folder with the screen's opener, also one that is not among the meetings", async () => {
    // Neither folder is one of the fake index's meetings (Fjordlys, Weekly): the opener takes the name alone.
    f.answers.status = () => failing(DENIED, GONE);
    await mount();
    await click(screen.getByRole("button", { name: "Show why" }));
    const row = (i: number) => within(screen.getByRole("list", { name: LIST })).getAllByRole("listitem")[i];
    await click(within(row(1)).getByRole("button", { name: "Open the folder" }));
    expect(openFolder.mock.calls).toEqual([[GONE.folder]]);
    await click(within(row(0)).getByRole("button", { name: "Open the folder" }));
    expect(openFolder.mock.calls).toEqual([[GONE.folder], [DENIED.folder]]);
    expect(f.client.meeting).not.toHaveBeenCalled();
    expect(screen.getByRole("list", { name: LIST })).toBeTruthy();
  });

  it("no code, time or system word shows; a code the screen does not know reads as a file it couldn't read", async () => {
    f.answers.status = () => failing(DENIED, GONE, BROKEN, NEWER);
    await mount();
    await click(screen.getByRole("button", { name: "Show why" }));
    const list = screen.getByRole("list", { name: LIST });
    const rows = within(list).getAllByRole("listitem");
    expect(within(rows[3]).getByText(NEWER.folder)).toBeTruthy();
    expect(within(rows[3]).getByText(SENTENCE.read_error)).toBeTruthy();
    const shown = list.textContent ?? "";
    for (const word of ["denied", "missing", "read_error", NEWER.code, "index", "error", "I/O", "code", String(SINCE)]) {
      expect(shown.toLowerCase(), word).not.toContain(word.toLowerCase());
    }
    expect(shown).not.toMatch(/\d{1,2}:\d{2}|T\d{2}/);
    expect(shown).not.toContain(formatDate(SINCE, "en"));
    expect((foot().textContent ?? "").replace(shown, "")).toBe(
      "2 meetings in the search index · 4 couldn't be read — Hide why · Rebuild index",
    );
  });

  it("the count comes from the status read after each scan: nothing more is asked, and the line goes when every folder reads", async () => {
    f.answers.status = () => failing(DENIED);
    await mount();
    const before = asked();
    await click(screen.getByRole("button", { name: "Show why" }));
    await click(screen.getByRole("button", { name: "Open the folder" }));
    await click(screen.getByRole("button", { name: "Hide why" }));
    await wait(5_000);
    expect(asked()).toEqual(before);
    f.answers.status = () => status();
    await wait(10_000);
    expect(asked()).toEqual({ ...before, scan: before.scan + 1, status: before.status + 1 });
    expect(foot().textContent).toBe("2 meetings in the search index · Rebuild index");
  });

  it("a list left open does not open again by itself when folders fail again after every folder read", async () => {
    f.answers.status = () => failing(DENIED);
    await mount();
    await click(screen.getByRole("button", { name: "Show why" }));
    f.answers.status = () => status();
    await focus();
    expect(foot().textContent).toBe("2 meetings in the search index · Rebuild index");
    f.answers.status = () => failing(GONE);
    await focus();
    expect(screen.getByRole("button", { name: "Show why" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("list", { name: LIST })).toBeNull();
  });
});
