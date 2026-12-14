// @vitest-environment jsdom
// The Meetings screen's scan triggers (Ruling 16, the screen's part; Global Constraint 7) over the fake client: one
// scan when the screen opens, one when the window regains focus while it is shown, one every 15 s while it is shown and
// the page is not hidden; never two at once; nothing after the screen goes, and a late answer changes nothing; a scan
// that found something new reads the list or the search again, an unchanged one only the status; progress during a
// scan reads the list again through the one content request.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { SCAN_INTERVAL_MS } from "@/modules/meetings/hooks/useIndexScans";
import { renderInShell } from "../../../helpers/renderInShell";
import { fakeIndex, found, scanned } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await flush();
};

let f: ReturnType<typeof fakeIndex>;
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  errors = vi.spyOn(console, "error");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

function setVisibility(v: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
}
async function mount() {
  const r = renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
  await flush();
  return r;
}
const focus = async () => {
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await flush();
};
const scans = () => f.client.scan.mock.calls.length;

describe("the scan triggers", () => {
  it("the interval is 15 s", () => {
    expect(SCAN_INTERVAL_MS).toBe(15_000);
  });

  it("opening the screen asks for one scan, and reads the list, the status and the progress", async () => {
    await mount();
    expect(scans()).toBe(1);
    expect(f.client.list).toHaveBeenCalledTimes(1);
    expect(f.client.status).toHaveBeenCalledTimes(2);
    expect(f.client.onProgress).toHaveBeenCalledTimes(1);
  });

  it("the window regaining focus while the screen is shown scans again", async () => {
    await mount();
    await focus();
    expect(scans()).toBe(2);
    await focus();
    expect(scans()).toBe(3);
  });

  it("never two at once: a trigger while a scan runs is dropped, not queued", async () => {
    const first = f.hold("scan");
    await mount();
    await focus();
    await focus();
    await wait(SCAN_INTERVAL_MS);
    expect(scans()).toBe(1);
    first.resolve(scanned());
    await flush();
    expect(scans()).toBe(1);
    await focus();
    expect(scans()).toBe(2);
  });

  it("every 15 s while the screen is shown, from the moment it opens", async () => {
    await mount();
    await wait(SCAN_INTERVAL_MS - 1);
    expect(scans()).toBe(1);
    await wait(1);
    expect(scans()).toBe(2);
    await wait(SCAN_INTERVAL_MS);
    expect(scans()).toBe(3);
  });

  it("not while the page is hidden", async () => {
    await mount();
    setVisibility("hidden");
    await wait(SCAN_INTERVAL_MS * 2);
    expect(scans()).toBe(1);
    setVisibility("visible");
    await wait(SCAN_INTERVAL_MS);
    expect(scans()).toBe(2);
  });

  it("leaving the screen stops all of it", async () => {
    const r = await mount();
    r.unmount();
    await flush();
    await focus();
    await wait(SCAN_INTERVAL_MS * 2);
    expect(scans()).toBe(1);
    expect(f.unlistened).toHaveBeenCalledTimes(1);
    expect(f.listeners.size).toBe(0);
  });

  it("an answer that comes after the screen went changes nothing", async () => {
    const first = f.hold("scan");
    const r = await mount();
    r.unmount();
    first.resolve(scanned({ added: 1 }));
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(1);
    expect(f.client.status).toHaveBeenCalledTimes(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it("a scan that found something new reads the list again; an unchanged one does not", async () => {
    await mount();
    expect(f.client.list).toHaveBeenCalledTimes(1);
    f.answers.scan = () => scanned({ added: 1, unchanged: 2 });
    await focus();
    expect(f.client.list).toHaveBeenCalledTimes(2);
    expect(f.client.list.mock.calls[1][0]).toStrictEqual({ limit: 500 });
    f.answers.scan = () => scanned({ removed: 1 });
    await focus();
    expect(f.client.list).toHaveBeenCalledTimes(3);
    f.answers.scan = () => scanned();
    await focus();
    expect(f.client.list).toHaveBeenCalledTimes(3);
  });

  it("while searching, a scan that found something new asks the same search again", async () => {
    f.answers.search = () => found();
    await mount();
    await act(async () => { fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "pricing" } }); });
    await wait(250);
    expect(f.client.search.mock.calls.map((c: unknown[]) => c[0])).toStrictEqual([{ q: "pricing" }]);
    f.answers.scan = () => scanned({ changed: 1 });
    await focus();
    expect(f.client.search.mock.calls.map((c: unknown[]) => c[0])).toStrictEqual([{ q: "pricing" }, { q: "pricing" }]);
    expect(f.client.list).toHaveBeenCalledTimes(1);
  });

  it("progress during a scan reads the list again, one request at a time", async () => {
    const scan = f.hold("scan");
    await mount();
    expect(f.client.list).toHaveBeenCalledTimes(1);
    const second = f.hold("list");
    await act(async () => { f.progress({ done: 1, total: 3 }); });
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(2);
    await act(async () => {
      f.progress({ done: 2, total: 3 });
      f.progress({ done: 3, total: 3 });
    });
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(2);
    second.resolve({ meetings: [], total: 0 });
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(3);
    scan.resolve(scanned({ added: 3 }));
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(4);
  });
});
