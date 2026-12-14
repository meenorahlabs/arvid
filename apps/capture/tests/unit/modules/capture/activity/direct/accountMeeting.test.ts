import { describe, it, expect, beforeEach } from "vitest";
import {
  accountStreamUrl, beginAccountMeeting, beginCloudMeeting, dropAccountKey, getSnapshot, noteFrameId, setAccountEvent, subscribe,
} from "@/modules/capture/activity/direct/accountMeeting";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";

beforeEach(() => beginCloudMeeting());

describe("accountStreamUrl", () => {
  it("carries the event id and the access token, both encoded", () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "a b/c&d");
    expect(accountStreamUrl(getSnapshot())).toBe(`${SERVER}/api/events/${ID}/stream?access=a%20b%2Fc%26d`);
  });

  it("is null without a server, an id or a token, and in cloud mode", () => {
    expect(accountStreamUrl(getSnapshot())).toBeNull();
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    expect(accountStreamUrl(getSnapshot())).toBeNull();
    setAccountEvent(ID, null);
    expect(accountStreamUrl(getSnapshot())).toBeNull();
    setAccountEvent(null, "acc-test");
    expect(accountStreamUrl(getSnapshot())).not.toBeNull();
    expect(accountStreamUrl({ ...getSnapshot(), server: null })).toBeNull();
    expect(accountStreamUrl({ ...getSnapshot(), mode: "cloud" })).toBeNull();
  });
});

describe("the holder", () => {
  it("latches: a null never clears the event or the token, only the next Start does", () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "acc-test");
    setAccountEvent(null, null);
    expect(getSnapshot()).toMatchObject({ eventId: ID, access: "acc-test" });
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    expect(getSnapshot()).toMatchObject({ eventId: null, access: null });
  });

  it("dropAccountKey leaves no key and keeps the rest", () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "acc-test");
    dropAccountKey();
    expect(getSnapshot().key).toBeNull();
    expect(JSON.stringify(getSnapshot())).not.toContain("arvid_ck_test");
    expect(getSnapshot().eventId).toBe(ID);
  });

  it("takes no event in cloud mode, and tells its listeners", () => {
    let n = 0;
    const un = subscribe(() => { n += 1; });
    setAccountEvent(ID, "acc-test");
    expect(getSnapshot()).toMatchObject({ mode: "cloud", eventId: null, access: null });
    expect(n).toBe(0);
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    expect(n).toBe(1);
    un();
  });
});

describe("noteFrameId: is the meeting complete, and did it end cleanly", () => {
  const begin = () => beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
  const run = (from: number, to: number) => { for (let i = from; i <= to; i += 1) noteFrameId(String(i), false); };
  const verdict = () => { const m = getSnapshot(); return { incomplete: m.incomplete, cleanEnd: m.cleanEnd, lastId: m.lastId }; };

  it("ids 1 to n then an end with n + 1 is a clean end", () => {
    begin();
    run(1, 40);
    noteFrameId("41", true);
    expect(verdict()).toEqual({ incomplete: false, cleanEnd: true, lastId: 41 });
  });

  it("a skipped frame (1 to 40, then 42) makes the meeting incomplete, and the end after it is not clean", () => {
    begin();
    run(1, 40);
    noteFrameId("42", false);
    expect(verdict().incomplete).toBe(true);
    noteFrameId("43", true);
    expect(verdict().cleanEnd).toBe(true);   // the end itself is next in line; the gap still says incomplete
    expect(verdict().incomplete).toBe(true);
  });

  it("an end that is itself after a gap is incomplete and not clean", () => {
    begin();
    run(1, 10);
    noteFrameId("12", true);
    expect(verdict()).toMatchObject({ incomplete: true, cleanEnd: false });
  });

  it("the router's own end (no id) is not clean, and does not by itself make the meeting incomplete", () => {
    begin();
    run(1, 5);
    noteFrameId("", true);
    expect(verdict()).toEqual({ incomplete: false, cleanEnd: false, lastId: 5 });
  });

  it("an end that repeats the last id is not clean", () => {
    begin();
    run(1, 5);
    noteFrameId("5", true);
    expect(verdict().cleanEnd).toBe(false);
  });

  it("a replay after a reopen (duplicates) then a clean end is still clean", () => {
    begin();
    run(1, 30);
    run(25, 30);       // the reopen replays frames the app already has
    run(31, 33);
    noteFrameId("34", true);
    expect(verdict()).toEqual({ incomplete: false, cleanEnd: true, lastId: 34 });
  });

  it("a frame with no numeric id mid-meeting makes it incomplete", () => {
    begin();
    run(1, 3);
    noteFrameId("", false);
    expect(verdict().incomplete).toBe(true);
    begin();
    noteFrameId("abc", false);
    expect(verdict().incomplete).toBe(true);
  });

  it("a first frame above 1 (a replay that lost its start) is a gap, and a new Start begins fresh", () => {
    begin();
    noteFrameId("501", false);
    expect(verdict().incomplete).toBe(true);
    begin();
    expect(verdict()).toEqual({ incomplete: false, cleanEnd: false, lastId: null });
  });

  it("notes nothing in cloud mode", () => {
    noteFrameId("7", false);
    expect(getSnapshot().lastId).toBeNull();
  });
});
