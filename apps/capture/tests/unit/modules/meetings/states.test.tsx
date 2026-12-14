// @vitest-environment jsdom
// What the Meetings screen says about the index (Rulings 16, 17 and 19) over the fake client: the foot line with the
// count and Rebuild index; "Indexing N of M…" while it builds; Rebuild index asks once and holds the scans until the
// build is done; the refused folder with the old rows under the sentence and the time they are from, or the sentence
// alone, never an empty list; a folder not there yet is "No meetings yet"; an index that cannot be used shows only its
// sentence; an empty index says so only when no scan is still running; a later scan that reads the folder clears the
// refusal; busy, restarting and timeout answers change nothing on the screen; a list refused with restarting or
// timeout is asked again at the next scan, whatever that scan found.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { formatDate } from "@/modules/meetings/lib/format";
import { renderInShell } from "../../../helpers/renderInShell";
import { ERR, T0, fakeIndex, scanned, status } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await flush();
};

const REFUSED = "Arvid cannot read your meetings folder. On a Mac, allow it in System Settings > Privacy & Security > Files & Folders by turning on Arvid there.";
const EMPTY = "No meetings yet. Meetings you record or upload in Capture show up here.";
const UNAVAILABLE = "Search is not available right now. Restart Arvid to try again.";
const FAILED = "Arvid could not read the search index just now. Try again in a moment.";

let f: ReturnType<typeof fakeIndex>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function mount() {
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
  await flush();
}
const focus = async () => {
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await flush();
};
const progress = async (done: number, total: number) => {
  await act(async () => { f.progress({ done, total }); });
  await flush();
};
const rebuild = () => screen.getByRole("button", { name: "Rebuild index" }) as HTMLButtonElement;

describe("the index line and the states", () => {
  it("the foot line: the count, one or many, and Rebuild index", async () => {
    await mount();
    expect(screen.getByText("2 meetings in the search index")).toBeTruthy();
    expect(rebuild().disabled).toBe(false);
    f.answers.status = () => status({ meetings: 1 });
    await focus();
    expect(screen.getByText("1 meeting in the search index")).toBeTruthy();
  });

  it("while it builds: Indexing N of M…, and Rebuild index waits", async () => {
    await mount();
    await progress(4, 11);
    expect(screen.getByText("Indexing 4 of 11…")).toBeTruthy();
    expect(screen.queryByText("2 meetings in the search index")).toBeNull();
    expect(rebuild().disabled).toBe(true);
    await progress(11, 11);
    expect(screen.queryByText(/^Indexing/)).toBeNull();
    expect(screen.getByText("2 meetings in the search index")).toBeTruthy();
    expect(rebuild().disabled).toBe(false);
  });

  it("Rebuild index asks once, and the scans wait until the build is done", async () => {
    await mount();
    await act(async () => { fireEvent.click(rebuild()); });
    await flush();
    expect(f.client.rebuild).toHaveBeenCalledTimes(1);
    expect(rebuild().disabled).toBe(true);
    await focus();
    await wait(15_000);
    expect(f.client.scan).toHaveBeenCalledTimes(1);
    await progress(1, 2);
    await progress(2, 2);
    expect(rebuild().disabled).toBe(false);
    await focus();
    expect(f.client.scan).toHaveBeenCalledTimes(2);
  });

  it("Rebuild index waits while the screen's own scan runs", async () => {
    const scan = f.hold("scan");
    await mount();
    expect(rebuild().disabled).toBe(true);
    scan.resolve(scanned());
    await flush();
    expect(rebuild().disabled).toBe(false);
  });

  it("the folder refused: the sentence on top, then the old rows and the time they are from", async () => {
    f.fail("scan", ERR.denied);
    await mount();
    const sentence = screen.getByText(REFUSED);
    expect(screen.getByText(`These are your meetings from the last time the folder could be read, ${formatDate(T0, "en")}.`)).toBeTruthy();
    const list = screen.getByRole("list", { name: "Meeting list" });
    expect(list.children).toHaveLength(2);
    expect(sentence.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it("the folder refused, old rows without a time: the sentence without one", async () => {
    f.fail("scan", ERR.denied);
    f.answers.status = () => status({ last_read_at: null });
    await mount();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(screen.getByText("These are your meetings from the last time the folder could be read.")).toBeTruthy();
  });

  it("the folder refused and nothing indexed: only the sentence, never an empty list", async () => {
    f.fail("scan", ERR.denied);
    f.answers.status = () => status({ meetings: 0, last_read_at: null });
    f.answers.list = () => ({ meetings: [], total: 0 });
    await mount();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Meeting list" })).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(screen.queryByText(/^These are your meetings/)).toBeNull();
  });

  it("a meetings folder that is not there yet is No meetings yet, not a refusal", async () => {
    f.fail("scan", ERR.missing);
    f.answers.status = () => status({ meetings: 0, last_read_at: null });
    f.answers.list = () => ({ meetings: [], total: 0 });
    await mount();
    expect(screen.getByText(EMPTY)).toBeTruthy();
    expect(screen.queryByText(REFUSED)).toBeNull();
  });

  it("an index that cannot be used shows only its sentence", async () => {
    f.fail("scan", ERR.unavailable);
    await mount();
    expect(screen.getByText(UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Meeting list" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rebuild index" })).toBeNull();
  });

  it("the helper's own unavailable state shows the same", async () => {
    f.answers.status = () => status({ state: "unavailable" });
    await mount();
    expect(screen.getByText(UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Meeting list" })).toBeNull();
  });

  it("an empty index says No meetings yet, but not while its first scan is still running", async () => {
    const scan = f.hold("scan");
    f.answers.status = () => status({ meetings: 0, last_read_at: null });
    f.answers.list = () => ({ meetings: [], total: 0 });
    await mount();
    expect(screen.queryByText(EMPTY)).toBeNull();
    await progress(1, 5);
    expect(screen.getByText("Indexing 1 of 5…")).toBeTruthy();
    expect(screen.queryByText(EMPTY)).toBeNull();
    scan.resolve(scanned({ seen: 5, unchanged: 0 }));
    await flush();
    expect(screen.queryByText(/^Indexing/)).toBeNull();
    expect(screen.getByText(EMPTY)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Meeting list" })).toBeNull();
  });

  it("a later scan that reads the folder clears the refusal", async () => {
    f.fail("scan", ERR.denied);
    await mount();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    f.restore("scan");
    await focus();
    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(screen.queryByText(/^These are your meetings/)).toBeNull();
  });

  it("busy, restarting and timeout answers to a scan change nothing on the screen", async () => {
    f.fail("scan", ERR.busy);
    await mount();
    const before = document.body.textContent;
    for (const err of [ERR.restarting, ERR.timeout]) {
      f.fail("scan", err);
      await focus();
    }
    expect(document.body.textContent).toBe(before);
    for (const s of [REFUSED, EMPTY, UNAVAILABLE, FAILED]) expect(screen.queryByText(s)).toBeNull();
    expect(screen.getByRole("list", { name: "Meeting list" }).children).toHaveLength(2);
  });

  it("a list refused while the helper restarts or times out is asked again at the next scan, whatever it found", async () => {
    for (const err of [ERR.restarting, ERR.timeout]) {
      cleanup();
      f = fakeIndex();
      const scan = f.hold("scan");
      f.fail("list", err);
      await mount();
      expect(f.client.list, err.message).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("list", { name: "Meeting list" })).toBeNull();
      f.restore("list");
      scan.resolve(scanned());
      await flush();
      expect(f.client.list, err.message).toHaveBeenCalledTimes(2);
      expect(f.client.list.mock.calls[1][0]).toStrictEqual({ limit: 500 });
      expect(screen.getByRole("list", { name: "Meeting list" }).children).toHaveLength(2);
      expect(screen.queryByText(FAILED)).toBeNull();
      await focus();
      expect(f.client.list, err.message).toHaveBeenCalledTimes(2);
    }
  });
});
