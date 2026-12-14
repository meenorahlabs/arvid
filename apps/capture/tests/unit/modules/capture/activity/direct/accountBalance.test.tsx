// @vitest-environment jsdom
// The open build's one holder of an Arvid account meeting's figures: the
// minutes and photos left the creation answer gave (`hours.balance_min`,
// `photos.left`), read once when the meeting is created, and the newest
// photos left a describe answer or a refusal gave since. Memory only. What a
// figure is made from, what makes none, and which meeting it belongs to.
import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  _resetAccountBalanceForTests, getBalance, notePhotosLeft, readCreateAnswer, subscribeBalance, useAccountBalance,
} from "@/modules/capture/activity/direct/accountBalance";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";

const ID = "m-0123456789abcdef0123456789abcdef";
const OTHER = "m-fedcba9876543210fedcba9876543210";
const AT = Date.UTC(2026, 10, 25, 9, 0, 0);
const ANSWER = { id: ID, hours: { balance_min: 142, warning: false }, photos: { left: 80 }, access: "acc-test", test: false };

beforeEach(() => { _resetAccountBalanceForTests(); beginCloudMeeting(); });

describe("readCreateAnswer", () => {
  it("keeps the event id, the minutes, the moment and the photos of a valid answer", () => {
    readCreateAnswer(ANSWER, AT);
    expect(getBalance()).toEqual({ eventId: ID, balanceMin: 142, at: AT, photos: 80 });
  });

  it("takes the range's edges: balance_min below 0 and photos 0 and 1 000 000 000", () => {
    readCreateAnswer({ ...ANSWER, hours: { balance_min: -12, warning: true }, photos: { left: 0 } }, AT);
    expect(getBalance()).toEqual({ eventId: ID, balanceMin: -12, at: AT, photos: 0 });
    readCreateAnswer({ ...ANSWER, photos: { left: 1_000_000_000 } }, AT);
    expect(getBalance()?.photos).toBe(1_000_000_000);
  });

  const ODD: Array<[what: string, body: unknown]> = [
    ["no photos block (a meeting without an account cap)", { ...ANSWER, photos: undefined }],
    ["photos null", { ...ANSWER, photos: null }],
    ["photos.left -1", { ...ANSWER, photos: { left: -1 } }],
    ["photos.left 2.5", { ...ANSWER, photos: { left: 2.5 } }],
    ["photos.left \"80\"", { ...ANSWER, photos: { left: "80" } }],
    ["photos.left true", { ...ANSWER, photos: { left: true } }],
    ["photos.left 1000000001", { ...ANSWER, photos: { left: 1_000_000_001 } }],
    ["hours null", { ...ANSWER, hours: null }],
    ["hours.balance_min missing", { ...ANSWER, hours: { warning: false } }],
    ["hours.balance_min 1.5", { ...ANSWER, hours: { balance_min: 1.5, warning: false } }],
    ["hours.balance_min \"142\"", { ...ANSWER, hours: { balance_min: "142", warning: false } }],
    ["hours.balance_min false", { ...ANSWER, hours: { balance_min: false, warning: false } }],
    ["hours.balance_min 1000000001", { ...ANSWER, hours: { balance_min: 1_000_000_001, warning: false } }],
    ["no id", { ...ANSWER, id: undefined }],
    ["an empty id", { ...ANSWER, id: "" }],
    ["a body that is not an object", "{}"],
    ["null", null],
    ["an array", [ANSWER]],
  ];
  for (const [what, body] of ODD) {
    it(`${what}: no figures (an earlier meeting's are dropped too)`, () => {
      readCreateAnswer(ANSWER, AT);
      readCreateAnswer(body, AT);
      expect(getBalance()).toBeNull();
    });
  }

  it("never throws on any of them", () => {
    for (const body of [undefined, 7, "x", { hours: 1 }, { photos: "x" }, Object.create(null)]) {
      expect(() => readCreateAnswer(body, AT)).not.toThrow();
    }
  });
});

describe("notePhotosLeft", () => {
  it("replaces the photos of the same event with the newest number, up or down", () => {
    readCreateAnswer(ANSWER, AT);
    notePhotosLeft(ID, 79);
    notePhotosLeft(ID, 0);
    expect(getBalance()?.photos).toBe(0);
    notePhotosLeft(ID, 99);
    expect(getBalance()).toEqual({ eventId: ID, balanceMin: 142, at: AT, photos: 99 });
  });

  it("changes nothing for another event, with no figures, or with an odd number", () => {
    notePhotosLeft(ID, 5);
    expect(getBalance()).toBeNull();
    readCreateAnswer(ANSWER, AT);
    notePhotosLeft(OTHER, 5);
    notePhotosLeft(null, 5);
    for (const odd of [-1, 2.5, Number.NaN, 1_000_000_001]) notePhotosLeft(ID, odd);
    expect(getBalance()?.photos).toBe(80);
  });

  it("tells subscribers of each change, and only of a change", () => {
    let calls = 0;
    const stop = subscribeBalance(() => { calls += 1; });
    readCreateAnswer(ANSWER, AT);
    notePhotosLeft(ID, 79);
    notePhotosLeft(ID, 79);
    notePhotosLeft(OTHER, 1);
    stop();
    notePhotosLeft(ID, 78);
    expect(calls).toBe(2);
  });
});

describe("useAccountBalance: the figures of the account meeting that runs now, else none", () => {
  it("gives the figures once the holder's event is the answer's, and follows each newer photos number", () => {
    beginAccountMeeting({ server: "https://gw.example.test", key: "arvid_ck_test" });
    const { result } = renderHook(() => useAccountBalance());
    expect(result.current).toBeNull();
    act(() => { readCreateAnswer(ANSWER, AT); });
    expect(result.current).toBeNull();
    act(() => { setAccountEvent(ID, "acc-test"); });
    expect(result.current).toEqual({ eventId: ID, balanceMin: 142, at: AT, photos: 80 });
    act(() => { notePhotosLeft(ID, 77); });
    expect(result.current?.photos).toBe(77);
  });

  it("gives none for another event's answer, in a cloud meeting, or after the next Start", () => {
    beginAccountMeeting({ server: "https://gw.example.test", key: "arvid_ck_test" });
    setAccountEvent(OTHER, "acc-test");
    readCreateAnswer(ANSWER, AT);
    const { result } = renderHook(() => useAccountBalance());
    expect(result.current).toBeNull();
    act(() => { beginCloudMeeting(); });
    expect(result.current).toBeNull();
    act(() => { beginAccountMeeting({ server: "https://gw.example.test", key: "arvid_ck_test" }); setAccountEvent(ID, "acc-test"); });
    expect(result.current).toEqual({ eventId: ID, balanceMin: 142, at: AT, photos: 80 });
    act(() => { beginAccountMeeting({ server: "https://gw.example.test", key: "arvid_ck_test" }); });
    expect(result.current).toBeNull();
  });
});
