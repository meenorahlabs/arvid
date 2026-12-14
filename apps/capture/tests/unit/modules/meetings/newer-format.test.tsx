// @vitest-environment jsdom
// A meeting folder saved by a newer Arvid (the helper's code `newer_format`) on the Meetings screen: it is counted with
// the other folders that couldn't be read, and "Show why" gives it its own plain sentence, the helper's English word
// for word and its Norwegian, never the sentence for a file Arvid couldn't read. No code or version shows.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { renderInShell } from "../../../helpers/renderInShell";
import { fakeIndex, status } from "./fakeIndex";

type Table = Record<string, string | undefined>;
const KEY = "meetings.unreadable.newerFormat";
const NEWER_EN = "This meeting was saved by a newer Arvid. Update Arvid to read it.";
const NEWER_NB = "Dette møtet ble lagret av en nyere Arvid. Oppdater Arvid for å lese det.";
const READ_ERROR = "Arvid couldn't read a file in this folder.";
const LIST = "Meetings that couldn't be read";
/** 1 Dec 2026 08:00 UTC: when the helper first saw each folder. Never shown. */
const SINCE = Date.UTC(2026, 11, 1, 8, 0, 0);
const DENIED = { folder: "budsjett_2026-09-03_101500", code: "denied", since: SINCE };
const NEWER = { folder: "kvartalsmote_2027-03-01_090000", code: "newer_format", since: SINCE + 1 };

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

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

const click = async (el: HTMLElement) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};

describe("a meeting saved by a newer Arvid", () => {
  it("has its own plain words in English and Norwegian, the English the helper's own sentence", () => {
    expect([(en as Table)[KEY], (nb as Table)[KEY]]).toEqual([NEWER_EN, NEWER_NB]);
    for (const s of [NEWER_EN, NEWER_NB]) {
      expect(s).not.toMatch(/index|indeks|error|feil|I\/O|format|schema|version|versjon|code|kode|\d/i);
    }
    const here = path.dirname(fileURLToPath(import.meta.url));
    const helper = fs.readFileSync(path.resolve(here, "../../../../index-helper/src/outcomes.rs"), "utf8");
    expect(helper).toContain(`"${NEWER_EN}"`);
  });

  it("is counted with the others, and Show why gives it its own sentence and Open the folder", async () => {
    f.answers.status = () => status({ unreadable_meetings: 2, unreadable: [DENIED, NEWER] });
    renderInShell(<MeetingsScreen client={f.client} openFolder={openFolder} />);
    await flush();
    const foot = screen.getByRole("contentinfo");
    expect(foot.textContent).toBe("2 meetings in the search index · 2 couldn't be read — Show why · Rebuild index");
    await click(screen.getByRole("button", { name: "Show why" }));
    const list = within(foot).getByRole("list", { name: LIST });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByText(NEWER.folder)).toBeTruthy();
    expect(within(rows[1]).queryByText(READ_ERROR)).toBeNull();
    expect(within(rows[1]).getByText(NEWER_EN)).toBeTruthy();
    expect(within(rows[1]).getAllByRole("button").map((b) => b.textContent)).toEqual(["Open the folder"]);
    await click(within(rows[1]).getByRole("button", { name: "Open the folder" }));
    expect(openFolder.mock.calls).toEqual([[NEWER.folder]]);
    expect((list.textContent ?? "").toLowerCase()).not.toContain("newer_format");
    expect(f.client.meeting).not.toHaveBeenCalled();
  });
});
