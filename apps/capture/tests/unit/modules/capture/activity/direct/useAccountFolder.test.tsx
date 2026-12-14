// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  useAccountFolder, NO_END_MS, NOT_ENDED_CALLS, UNAVAILABLE_CALLS, READ_BACK_TRIES, type AccountFolderArgs, type AccountFolderDeps,
} from "@/modules/capture/activity/direct/useAccountFolder";
import {
  beginAccountMeeting, beginCloudMeeting, getSnapshot, noteFrameId, setAccountEvent,
} from "@/modules/capture/activity/direct/accountMeeting";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ID = "m-0123456789abcdef0123456789abcdef";
const FOLDER = "2026-01-01 Weekly";
const DIR = `Arvid/events/${FOLDER}`;
const SAVED_URL = `${SERVER}/api/events/${ID}/saved`;
const flush = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

interface Rig {
  files: Map<string, string>;
  fetches: Array<{ url: string; init?: RequestInit }>;
  sleeps: number[];
  traces: Array<{ type: string; data: unknown }>;
  deps: AccountFolderDeps;
  answers: Array<Response | "network">;
  reads: string[];
}

function rig(): Rig {
  const r: Rig = { files: new Map(), fetches: [], sleeps: [], traces: [], answers: [], reads: [], deps: null as never };
  r.deps = {
    mkdir: async () => {},
    writeText: async (p, c) => { r.files.set(p, c); },
    readText: async (p) => { r.reads.push(p); const v = r.files.get(p); if (v === undefined) throw new Error("no file"); return v; },
    fetchImpl: (async (url: string, init?: RequestInit) => {
      r.fetches.push({ url, init });
      const a = r.answers.length > 1 ? r.answers.shift()! : r.answers[0];
      if (a === "network") throw new TypeError("offline");
      return a.clone();
    }) as unknown as typeof fetch,
    sleep: async (ms) => { r.sleeps.push(ms); },
    now: () => new Date("2026-01-01T12:00:00.000Z"),
  };
  r.answers = [json(200, { deleted: 3 })];
  return r;
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

/** An account meeting with frames 1..n delivered and, when asked, a clean end. */
function meeting(frames = 3, end = true) {
  beginAccountMeeting({ server: SERVER, key: KEY });
  setAccountEvent(ID, "acc-test");
  for (let i = 1; i <= frames; i += 1) noteFrameId(String(i), false);
  if (end) noteFrameId(String(frames + 1), true);
}

const HISTORY = [{ kind: "source", text: "Hei, velkommen." }, { kind: "translation", text: "Hello, welcome." }, { kind: "source", text: " Takk. " }];
const TRANSCRIPT = "[10:00:00] Hei, velkommen.\n[10:00:05] Takk.\n";

function mount(r: Rig, over: Partial<AccountFolderArgs> = {}) {
  const base: AccountFolderArgs = {
    folderName: FOLDER, eventId: ID, rootDir: "Arvid/events", ended: true, history: HISTORY, over: true,
    onTrace: (type, data) => r.traces.push({ type, data }),
  };
  return renderHook((p: Partial<AccountFolderArgs>) => useAccountFolder({ ...base, ...over, ...p }, r.deps), { initialProps: {} });
}
const markOf = (r: Rig) => JSON.parse(r.files.get(`${DIR}/arvid-account.json`) ?? "{}");
const traced = (r: Rig, at: string) => r.traces.filter((t) => (t.data as { at?: string }).at === at);

beforeEach(() => beginCloudMeeting());
afterEach(() => { vi.useRealTimers(); });

describe("useAccountFolder: the mark", () => {
  it("writes the mark once, in the meeting's folder, in account mode", async () => {
    const r = rig();
    meeting(3, false);
    const h = mount(r, { ended: false });
    await flush();
    h.rerender({});
    await flush();
    expect(r.files.get(`${DIR}/arvid-account.json`)).toBe(JSON.stringify({ arvidAccount: true, eventId: ID }));
    expect(JSON.stringify([...r.files])).not.toContain(KEY);
    expect(JSON.stringify([...r.files])).not.toContain("acc-test");
  });

  it("a second Start without Clear (new folder, old event id still latched) writes no mark into the new folder", async () => {
    const r = rig();
    meeting(3, false);
    const h = mount(r, { ended: false });
    await flush();
    expect(r.files.has(`${DIR}/arvid-account.json`)).toBe(true);
    h.rerender({ folderName: "2026-01-01 Second" });
    await flush();
    expect([...r.files.keys()].filter((k) => k.includes("Second"))).toEqual([]);
  });

  it("writes nothing in cloud mode, without a folder, or for an event that is not the holder's", async () => {
    const r = rig();
    mount(r);
    beginAccountMeeting({ server: SERVER, key: KEY });
    setAccountEvent(ID, "acc-test");
    mount(r, { folderName: null });
    mount(r, { eventId: "m-other" });
    await flush();
    expect(r.files.size).toBe(0);
  });
});

describe("useAccountFolder: saved after a clean end", () => {
  it("event_end and every line on disk: one POST with the key, savedAt written, the key gone", async () => {
    const r = rig();
    meeting();
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    mount(r);
    await flush();
    expect(r.fetches.length).toBe(1);
    expect(r.fetches[0].url).toBe(SAVED_URL);
    expect(r.fetches[0].init?.method).toBe("POST");
    expect((r.fetches[0].init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(r.fetches[0].init?.body).toBeUndefined();
    expect(markOf(r)).toEqual({ arvidAccount: true, eventId: ID, savedAt: "2026-01-01T12:00:00.000Z" });
    expect(traced(r, "ok")).toEqual([{ type: "saved", data: { at: "ok", deleted: 3 } }]);
    expect(getSnapshot().key).toBeNull();
    expect(JSON.stringify(r.traces)).not.toContain(KEY);
    expect(JSON.stringify(r.traces)).not.toContain("gw.example.test");
  });

  it("an incomplete meeting (a skipped frame) sends nothing, and the key still leaves", async () => {
    const r = rig();
    meeting(3, false);
    noteFrameId("5", false);
    noteFrameId("6", true);
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    mount(r);
    await flush();
    expect(r.fetches).toEqual([]);
    expect(traced(r, "incomplete").length).toBe(1);
    expect(getSnapshot().key).toBeNull();
  });

  it("an end with no id, or an end that repeats the last id, sends nothing", async () => {
    for (const endId of ["", "3"]) {
      const r = rig();
      meeting(3, false);
      noteFrameId(endId, true);
      r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
      mount(r);
      await flush();
      expect(r.fetches, `end id "${endId}"`).toEqual([]);
    }
  });

  it("a normal reconnect (duplicates in the replay) still saves", async () => {
    const r = rig();
    meeting(0, false);
    for (let i = 1; i <= 20; i += 1) noteFrameId(String(i), false);
    for (let i = 15; i <= 22; i += 1) noteFrameId(String(i), false);
    noteFrameId("23", true);
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    mount(r);
    await flush();
    expect(r.fetches.length).toBe(1);
  });

  it("no event_end: nothing is read or sent", async () => {
    const r = rig();
    meeting(3, false);
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    mount(r, { ended: false });
    await flush();
    expect(r.fetches).toEqual([]);
    expect(r.reads.filter((p) => p.endsWith("transcript.txt"))).toEqual([]);
    expect(getSnapshot().key).toBe(KEY);   // an unfinished meeting keeps its key until the timer
  });

  it("a line that never reaches transcript.txt: tried READ_BACK_TRIES times, then nothing is sent", async () => {
    const r = rig();
    meeting();
    r.files.set(`${DIR}/transcript.txt`, "[10:00:00] Hei, velkommen.\n");
    mount(r);
    await flush();
    expect(r.reads.filter((p) => p.endsWith("transcript.txt")).length).toBe(READ_BACK_TRIES);
    expect(r.sleeps.filter((s) => s === 500).length).toBe(READ_BACK_TRIES - 1);
    expect(r.fetches).toEqual([]);
    expect(traced(r, "not_on_disk").length).toBe(1);
  });

  it("a line that lands on the second read is sent", async () => {
    const r = rig();
    meeting();
    r.files.set(`${DIR}/transcript.txt`, "[10:00:00] Hei, velkommen.\n");
    const read = r.deps.readText;
    let n = 0;
    r.deps.readText = async (p) => { if (p.endsWith("transcript.txt") && ++n === 2) r.files.set(p, TRANSCRIPT); return read(p); };
    mount(r);
    await flush();
    expect(r.fetches.length).toBe(1);
  });

  it("a meeting with no words is saved too (an empty meeting is not stranded)", async () => {
    const r = rig();
    meeting();
    mount(r, { history: [] });
    await flush();
    expect(r.fetches.length).toBe(1);
  });

  it("savedAt already in the mark, or a second render: no second POST", async () => {
    const r = rig();
    meeting();
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    r.files.set(`${DIR}/arvid-account.json`, JSON.stringify({ arvidAccount: true, eventId: ID, savedAt: "2026-01-01T11:00:00.000Z" }));
    const first = mount(r);
    await flush();
    expect(r.fetches).toEqual([]);

    const r2 = rig();
    meeting();
    r2.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    const h = mount(r2);
    await flush();
    h.rerender({});
    h.rerender({ history: [...HISTORY] });
    await flush();
    expect(r2.fetches.length).toBe(1);
    first.unmount();
  });

  it("a step in flight is not started again when the end shows twice", async () => {
    const r = rig();
    meeting();
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    r.answers = [json(409, {}), json(200, {})];
    let release!: () => void;
    r.deps.sleep = () => new Promise<void>((res) => { release = res; });
    const h = mount(r);
    await flush();
    h.rerender({ ended: false });
    h.rerender({ ended: true });
    await flush();
    release();
    await flush();
    expect(r.fetches.length).toBe(2);   // one chain: the 409, then the 200
  });

  it("cloud mode: no read, no POST", async () => {
    const r = rig();
    mount(r);
    await flush();
    expect(r.fetches).toEqual([]);
    expect(r.reads).toEqual([]);
  });
});

describe("useAccountFolder: the answers", () => {
  const sent = async (r: Rig) => { meeting(); r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT); mount(r); await flush(); };

  it("409 then 200: two calls, waiting Retry-After in between", async () => {
    const r = rig();
    r.answers = [json(409, { error: "not_ended" }, { "Retry-After": "2" }), json(200, { deleted: 1 })];
    await sent(r);
    expect(r.fetches.length).toBe(2);
    expect(r.sleeps).toContain(2000);
    expect(markOf(r).savedAt).toBeDefined();
  });

  it("409 every time: exactly NOT_ENDED_CALLS calls, then nothing", async () => {
    const r = rig();
    r.answers = [json(409, { error: "not_ended" })];
    await sent(r);
    expect(r.fetches.length).toBe(NOT_ENDED_CALLS);
    expect(markOf(r).savedAt).toBeUndefined();
  });

  it("503 then 200; 503 every time: exactly UNAVAILABLE_CALLS calls", async () => {
    const a = rig();
    a.answers = [json(503, {}, { "Retry-After": "1" }), json(200, { deleted: 0 })];
    await sent(a);
    expect(a.fetches.length).toBe(2);
    const b = rig();
    b.answers = [json(503, {})];
    await sent(b);
    expect(b.fetches.length).toBe(UNAVAILABLE_CALLS);
  });

  it("a network failure is retried like a 503", async () => {
    const r = rig();
    r.answers = ["network", json(200, { deleted: 2 })];
    await sent(r);
    expect(r.fetches.length).toBe(2);
  });

  it("Retry-After: 3600 waits 10 seconds", async () => {
    const r = rig();
    r.answers = [json(409, {}, { "Retry-After": "3600" }), json(200, {})];
    await sent(r);
    expect(r.sleeps).toContain(10_000);
    expect(r.sleeps.every((s) => s <= 10_000)).toBe(true);
  });

  it("404 (a removed key) and any other answer: exactly one call", async () => {
    for (const status of [404, 401, 500]) {
      const r = rig();
      r.answers = [json(status, {})];
      await sent(r);
      expect(r.fetches.length, String(status)).toBe(1);
      expect(traced(r, "refused")).toEqual([{ type: "saved", data: { at: "refused", status } }]);
    }
  });
});

describe("useAccountFolder: the key leaves memory", () => {
  it("after the step, however it ended (sent, or refused)", async () => {
    for (const answer of [json(200, {}), json(404, {})]) {
      const r = rig();
      r.answers = [answer];
      meeting();
      r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
      mount(r);
      await flush();
      expect(getSnapshot().key).toBeNull();
    }
  });

  it("after a Start that never went live, and after a Stop with no event_end once the meeting is over", async () => {
    vi.useFakeTimers();
    const r = rig();
    beginAccountMeeting({ server: SERVER, key: KEY });
    const h = mount(r, { ended: false, over: false, eventId: null, folderName: null });
    expect(getSnapshot().key).toBe(KEY);                  // connecting: the key stays
    h.rerender({ over: true });
    act(() => { vi.advanceTimersByTime(NO_END_MS - 1); });
    expect(getSnapshot().key).toBe(KEY);
    act(() => { vi.advanceTimersByTime(1); });
    expect(getSnapshot().key).toBeNull();
  });

  it("an event_end that comes before the timer keeps the key for the step", async () => {
    vi.useFakeTimers();
    const r = rig();
    meeting(3, false);
    const h = mount(r, { ended: false, over: true });
    act(() => { vi.advanceTimersByTime(NO_END_MS - 1000); });
    expect(getSnapshot().key).toBe(KEY);
    noteFrameId("4", true);
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    vi.useRealTimers();
    h.rerender({ ended: true });
    await flush();
    expect(r.fetches.length).toBe(1);
  });

  it("an event_end 200 s after Stop still saves (the platform's wrap-up is slow)", async () => {
    vi.useFakeTimers();
    const r = rig();
    meeting(3, false);
    const h = mount(r, { ended: false, over: true });
    act(() => { vi.advanceTimersByTime(200_000); });
    expect(getSnapshot().key).toBe(KEY);
    noteFrameId("4", true);
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    vi.useRealTimers();
    h.rerender({ ended: true });
    await flush();
    expect(r.fetches.length).toBe(1);
    expect(getSnapshot().key).toBeNull();
  });

  it("an event_end after NO_END_MS finds no key and sends nothing", async () => {
    vi.useFakeTimers();
    const r = rig();
    meeting(3, false);
    const h = mount(r, { ended: false, over: true });
    act(() => { vi.advanceTimersByTime(NO_END_MS); });
    expect(getSnapshot().key).toBeNull();
    noteFrameId("4", true);
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    vi.useRealTimers();
    h.rerender({ ended: true });
    await flush();
    expect(r.fetches).toEqual([]);
    expect(traced(r, "no_key").length).toBe(1);
  });

  it("a late step does not drop a later meeting's key", async () => {
    const r = rig();
    meeting();
    r.files.set(`${DIR}/transcript.txt`, TRANSCRIPT);
    let release!: () => void;
    r.deps.sleep = () => new Promise<void>((res) => { release = res; });
    r.answers = [json(409, {}), json(200, {})];
    mount(r);
    await flush();
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_second" });   // the next meeting starts
    release();
    await flush();
    expect(getSnapshot().key).toBe("arvid_ck_second");
  });
});
