// @vitest-environment jsdom
// The Meetings screen while "Index my meetings" is off (the owner's decision of 2026-11-28; aidxb's Contract: every index
// command answers `off`) over the fake client: only "Indexing is off" and a way to the switch in Settings; no scan at
// all, no 15 s interval, no focus listener, no search box, no list, no foot line and no Rebuild; any command answering
// `off` leads there; turned on in Settings, the screen scans at once (the index is empty, so that scan is the rebuild)
// and the list fills; turned off while shown, the screen stops at once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { SCAN_INTERVAL_MS } from "@/modules/meetings/hooks/useIndexScans";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { ERR, fakeIndex, scanned } from "./fakeIndex";

const OFF = "Indexing is off";
const OFF_TEXT = "Turn on Index my meetings in Settings to list and search your meetings here.";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await flush();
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

async function mount(openSettings = vi.fn()) {
  const r = renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />, { shell: stubShell({ openSettings }) });
  await flush();
  return r;
}
const focus = async () => {
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await flush();
};
const scans = () => f.client.scan.mock.calls.length;
const scanIntervals = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter((c: unknown[]) => c[1] === SCAN_INTERVAL_MS).length;
/** The screen's `focus` listeners on `window` (jsdom keeps a capture listener of its own, which is not one). */
const focusListeners = (spy: ReturnType<typeof vi.spyOn>) =>
  spy.mock.calls.filter((c: unknown[]) => c[0] === "focus" && !(c[2] as { capture?: boolean } | undefined)?.capture && c[2] !== true).length;
function expectOnlyTheOffState() {
  expect(screen.getByRole("heading", { level: 1, name: "Meetings" })).toBeTruthy();
  expect(screen.getByText(OFF)).toBeTruthy();
  expect(screen.getByText(OFF_TEXT)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open Settings" })).toBeTruthy();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByRole("list", { name: "Meeting list" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Rebuild index" })).toBeNull();
  expect(screen.queryByText(/in the search index/)).toBeNull();
}

describe("the Meetings screen while indexing is off", () => {
  it("off when it opens: only Indexing is off; no scan, no interval, no focus listener", async () => {
    const intervals = vi.spyOn(globalThis, "setInterval");
    const listeners = vi.spyOn(window, "addEventListener");
    f.off();
    await mount();
    expectOnlyTheOffState();
    expect(scans()).toBe(0);
    expect(scanIntervals(intervals)).toBe(0);
    expect(focusListeners(listeners)).toBe(0);
    await focus();
    await wait(SCAN_INTERVAL_MS * 2);
    expect(scans()).toBe(0);
    expect(f.client.status).toHaveBeenCalledTimes(1);
  });

  it("its button goes to the switch: it opens Settings", async () => {
    const openSettings = vi.fn();
    f.off();
    await mount(openSettings);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open Settings" })); });
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(openSettings).toHaveBeenCalledWith("meetings");
  });

  it("a scan answering off while the screen is shown leads there, and the scans stop", async () => {
    const removed = vi.spyOn(window, "removeEventListener");
    await mount();
    expect(screen.getByRole("list", { name: "Meeting list" })).toBeTruthy();
    f.off();
    await focus();
    expect(scans()).toBe(2);
    expectOnlyTheOffState();
    expect(focusListeners(removed)).toBe(1);
    await focus();
    await wait(SCAN_INTERVAL_MS * 2);
    expect(scans()).toBe(2);
  });

  it("a search answering off leads there too", async () => {
    await mount();
    f.fail("search", ERR.off);
    await act(async () => { fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "pricing" } }); });
    await wait(250);
    expectOnlyTheOffState();
  });

  it("a rebuild answering off leads there too", async () => {
    await mount();
    f.fail("rebuild", ERR.off);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Rebuild index" })); });
    await flush();
    expectOnlyTheOffState();
    await focus();
    await wait(SCAN_INTERVAL_MS * 2);
    expect(scans()).toBe(1);
  });

  it("turned on in Settings: the screen scans at once, the list fills, and the triggers run again", async () => {
    f.off();
    await mount();
    expect(scans()).toBe(0);
    f.on();
    f.answers.scan = () => scanned({ seen: 2, added: 2, unchanged: 0 });
    await act(async () => { f.switched(true); });
    await flush();
    expect(scans()).toBe(1);
    expect(screen.queryByText(OFF)).toBeNull();
    expect(screen.getByRole("list", { name: "Meeting list" }).children).toHaveLength(2);
    expect(screen.getByText("2 meetings in the search index")).toBeTruthy();
    f.answers.scan = () => scanned();
    await focus();
    expect(scans()).toBe(2);
    await wait(SCAN_INTERVAL_MS);
    expect(scans()).toBe(3);
  });

  it("turned off in Settings while shown: off at once, and nothing more is asked", async () => {
    await mount();
    expect(scans()).toBe(1);
    await act(async () => { f.switched(false); });
    await flush();
    expectOnlyTheOffState();
    const asked = f.client.list.mock.calls.length + f.client.status.mock.calls.length;
    await focus();
    await wait(SCAN_INTERVAL_MS * 2);
    expect(scans()).toBe(1);
    expect(f.client.list.mock.calls.length + f.client.status.mock.calls.length).toBe(asked);
  });

  it("turned off while a rebuild runs and on again: the screen scans at once", async () => {
    await mount();
    expect(scans()).toBe(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Rebuild index" })); });
    await flush();
    f.off();
    await act(async () => { f.switched(false); });
    await flush();
    expectOnlyTheOffState();
    f.on();
    await act(async () => { f.switched(true); });
    await flush();
    expect(scans()).toBe(2);
    expect(screen.getByRole("button", { name: "Rebuild index" }).hasAttribute("disabled")).toBe(false);
  });

  it("leaving the screen ends its switch listener", async () => {
    const r = await mount();
    expect(f.switches.size).toBe(1);
    r.unmount();
    expect(f.switches.size).toBe(0);
  });
});
