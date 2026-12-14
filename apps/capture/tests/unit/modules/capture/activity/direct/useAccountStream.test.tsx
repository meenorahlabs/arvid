// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useAccountStream } from "@/modules/capture/activity/direct/useAccountStream";
import { beginAccountMeeting, beginCloudMeeting, getSnapshot, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { sessionBus } from "@/modules/capture/activity/direct/localBus";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";

const opened: string[] = [];
class FakeEventSource {
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) { opened.push(url); }
  listeners: Array<(e: MessageEvent) => void> = [];
  addEventListener(_n: string, l: (e: MessageEvent) => void) { this.listeners.push(l); sources.push(this); }
  removeEventListener() {}
  close() {}
}
const sources: FakeEventSource[] = [];

beforeEach(() => {
  opened.length = 0;
  sources.length = 0;
  sessionBus.reset(false);
  beginCloudMeeting();
  (window as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
});
afterEach(() => { delete (window as unknown as { EventSource?: unknown }).EventSource; });

describe("useAccountStream", () => {
  it("account mode opens one stream on the holder's address, with the access token", () => {
    const { rerender } = renderHook(() => useAccountStream(null, true));
    expect(opened).toEqual([]);
    act(() => { beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" }); setAccountEvent(ID, "acc-test"); });
    rerender();
    expect(opened).toEqual([`${SERVER}/api/events/${ID}/stream?access=acc-test`]);
  });

  it("account mode hands subscribers the server's frames, not the local bus's", () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "acc-test");
    const { result } = renderHook(() => useAccountStream(null, true));
    const got: string[] = [];
    result.current.subscribe((e) => got.push(e.data));
    act(() => { for (const l of sources[0].listeners) l(new MessageEvent("caption", { data: "from-server", lastEventId: "1" })); });
    expect(got).toEqual(["from-server"]);
    sessionBus.reset(false);
    sessionBus.push({ leg: "you", kind: "final", text: "Hei" });
    expect(got).toEqual(["from-server"]);
  });

  it("notes every frame's id once in the holder, and knows event_end from its type", () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "acc-test");
    const { result } = renderHook(() => useAccountStream(null, true));
    const seen: string[] = [];
    result.current.subscribe((e) => seen.push(e.data));
    result.current.subscribe(() => {});       // a second consumer sees the same frames
    const send = (data: string, id: string) => act(() => { for (const l of sources[0].listeners) l(new MessageEvent("caption", { data, lastEventId: id })); });
    send(JSON.stringify({ type: "transcript", text: "a", isFinal: true }), "1");
    send(JSON.stringify({ type: "transcript", text: "b", isFinal: true }), "2");
    expect(getSnapshot()).toMatchObject({ lastId: 2, incomplete: false, cleanEnd: false });
    send(JSON.stringify({ type: "event_end" }), "3");
    expect(getSnapshot()).toMatchObject({ lastId: 3, incomplete: false, cleanEnd: true });
    expect(seen.length).toBe(3);               // the frames reach the consumers unchanged
  });

  it("a skipped id through the stream makes the meeting incomplete", () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "acc-test");
    renderHook(() => useAccountStream(null, true));
    const send = (id: string) => act(() => { for (const l of sources[0].listeners) l(new MessageEvent("caption", { data: "{}", lastEventId: id })); });
    send("1"); send("3");
    expect(getSnapshot().incomplete).toBe(true);
  });

  it("cloud mode opens no stream and delivers the local bus", () => {
    const { result } = renderHook(() => useAccountStream("https://ignored.example.test/x", true));
    expect(opened).toEqual([]);
    expect(result.current.connected).toBe(true);
    const got: string[] = [];
    result.current.subscribe((e) => got.push(e.data));
    sessionBus.reset(false);
    sessionBus.push({ leg: "you", kind: "final", text: "Hei" });
    expect(got.length).toBe(1);
  });

  it("in account mode the local bus delivers nothing", () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    const { result } = renderHook(() => useAccountStream(null, true));
    const got: string[] = [];
    result.current.subscribe((e) => got.push(e.data));
    sessionBus.reset(false);
    sessionBus.push({ leg: "you", kind: "final", text: "Hei" });
    expect(got).toEqual([]);
  });

  it("opens nothing while disabled", () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "acc-test");
    renderHook(() => useAccountStream(null, false));
    expect(opened).toEqual([]);
  });
});
