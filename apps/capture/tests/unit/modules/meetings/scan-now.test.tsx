// @vitest-environment jsdom
// useIndexScans' scanNow(): resolves after a scan that STARTED after the call (it waits for a running one, then runs
// its own), asks again every 500 ms while the helper answers busy (at most 20 more times), resolves at once when the
// scans are off, and a screen that goes meanwhile ends the wait without a scan.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useIndexScans } from "@/modules/meetings/hooks/useIndexScans";
import { ERR, fakeIndex, scanned } from "./fakeIndex";

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });
afterEach(() => { vi.useRealTimers(); });

const tick = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

function mount(over: { enabled?: boolean } = {}) {
  const f = fakeIndex();
  const onAnswer = vi.fn();
  const r = renderHook(() => useIndexScans({ client: f.client, paused: false, enabled: over.enabled ?? true, onAnswer }));
  return { f, onAnswer, ...r };
}

describe("scanNow", () => {
  it("waits for the scan that is running and then runs one of its own, which started after the call", async () => {
    const f = fakeIndex();
    const first = f.hold("scan");                       // the opening scan stays running
    const r = renderHook(() => useIndexScans({ client: f.client, paused: false, enabled: true, onAnswer: () => {} }));
    await tick();
    expect(f.client.scan).toHaveBeenCalledTimes(1);
    let done = false;
    const p = r.result.current.scanNow().then(() => { done = true; });
    await tick();
    first.resolve(scanned());                           // the old one ends: it does not count
    await tick();
    expect(f.client.scan).toHaveBeenCalledTimes(2);
    await p;
    expect(done).toBe(true);
  });

  it("does not resolve before its own scan has answered", async () => {
    const { f, result } = mount();
    await tick();
    const own = f.hold("scan");
    let done = false;
    void result.current.scanNow().then(() => { done = true; });
    await tick();
    expect(f.client.scan).toHaveBeenCalledTimes(2);
    expect(done).toBe(false);
    own.resolve(scanned());
    await tick();
    expect(done).toBe(true);
  });

  it("asks again every 500 ms while the helper is busy, at most 20 times more", async () => {
    const { f, result } = mount();
    await tick();
    f.fail("scan", ERR.busy);
    const before = f.client.scan.mock.calls.length;
    let done = false;
    void result.current.scanNow().then(() => { done = true; });
    await tick();
    expect(f.client.scan.mock.calls.length - before).toBe(1);
    await tick(500);
    expect(f.client.scan.mock.calls.length - before).toBe(2);
    await tick(499);
    expect(f.client.scan.mock.calls.length - before).toBe(2);
    await tick(1);
    expect(f.client.scan.mock.calls.length - before).toBe(3);
    await tick(20 * 500);
    expect(f.client.scan.mock.calls.length - before).toBe(21);
    expect(done).toBe(true);
  });

  it("stops asking once a scan is answered, busy or not", async () => {
    const { f, result } = mount();
    await tick();
    let n = 0;
    f.client.scan.mockImplementation(async () => { if (n++ === 0) throw ERR.busy; return scanned(); });
    const before = f.client.scan.mock.calls.length;
    let done = false;
    void result.current.scanNow().then(() => { done = true; });
    await tick(500);
    expect(done).toBe(true);
    await tick(5000);
    expect(f.client.scan.mock.calls.length - before).toBe(2);
  });

  it("resolves at once, with no scan, while the scans are off", async () => {
    const { f, result } = mount({ enabled: false });
    await expect(result.current.scanNow()).resolves.toBeUndefined();
    expect(f.client.scan).not.toHaveBeenCalled();
  });

  it("ends its wait without another scan when the screen goes", async () => {
    const { f, result, unmount } = mount();
    await tick();
    f.fail("scan", ERR.busy);
    let done = false;
    void result.current.scanNow().then(() => { done = true; });
    await tick();
    const calls = f.client.scan.mock.calls.length;
    unmount();
    await tick(5000);
    expect(done).toBe(true);
    expect(f.client.scan.mock.calls.length).toBe(calls);
  });

  it("hands each answer to the screen as the other scans do", async () => {
    const { f, result, onAnswer } = mount();
    await tick();
    onAnswer.mockClear();
    f.answers.scan = () => scanned({ changed: 1 });
    await result.current.scanNow();
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer.mock.calls[0][0]).toMatchObject({ ok: true, result: { changed: 1 } });
  });
});
