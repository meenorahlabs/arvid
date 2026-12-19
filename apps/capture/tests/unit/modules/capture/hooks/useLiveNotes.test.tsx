// @vitest-environment jsdom
// When the main window reads the running meeting's assistant notes (hooks/useLiveNotes.ts, the only webview file that
// names Rust's `assistant_notes_read`). Main holds the meeting's folder from the moment it has gone live until Clear.
// It reads once when the meeting goes live, then every 5 seconds while it records (live, reconnecting, interrupted),
// and once more when recording ends; after that, until Clear, no timer: one read each time the "Assistant notes" tab
// is opened (`readNow`) and each time the main window comes to the front (its `focus`). Nothing is read before Start,
// after Clear, or with no meeting held. One read at a time: a read that falls due while another is in flight is
// skipped, so a read that never answers holds the next back and nothing piles up. An answer is kept only for the
// meeting it was asked for; `off` ends the reads for the rest of the run and the notes become null (no tabs); any other
// refusal, a thrown call or an answer that is not text keeps what the tab had. The clock is faked; nothing sleeps.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { LIVE_NOTES_EVERY_MS, useLiveNotes, type UseLiveNotesOptions } from "@/modules/capture/hooks/useLiveNotes";

const KUNDE = "kundemote-fjordlys_2026-12-17_100500";
const NEXT = "styremote_2026-12-17_133000";
const ONE = "10:14 · Claude · Price agreed\nFjordlys pays 4 200 kr a month from January.\nSources: transcript 10:12\n\n";
const TWO = `${ONE}10:20 · Next meeting\nThursday 10:00.\n\n`;
const AFTER = `${ONE}2026-12-17 11:05 · Claude · Summary\nThree points.\n\n`;

/** What Rust answers for a meeting id: a text, a promise of one, or a refusal (thrown or rejected). */
type Answer = (meetingId: string) => unknown;
function fakes(first: Answer = () => ONE) {
  let answer = first;
  const reads: string[] = [];
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd !== "assistant_notes_read") throw new Error(`not this hook's command: ${cmd}`);
    reads.push(String(args?.meetingId));
    return answer(String(args?.meetingId));
  });
  return { invoke, reads, answer: (a: Answer) => { answer = a; } };
}

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const focus = () => act(async () => { window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(0); });

function mount(invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>, start: Partial<UseLiveNotesOptions> = {}) {
  const props: UseLiveNotesOptions = { phase: "idle", meetingId: null, deps: { invoke }, ...start };
  const h = renderHook((p: UseLiveNotesOptions) => useLiveNotes(p), { initialProps: props });
  const to = async (over: Partial<UseLiveNotesOptions>) => {
    Object.assign(props, over);
    await act(async () => { h.rerender({ ...props }); });
    await flush();
  };
  const readNow = () => act(async () => { h.result.current.readNow(); await vi.advanceTimersByTimeAsync(0); });
  const headings = () => h.result.current.notes?.map((n) => n.heading) ?? null;
  return { ...h, to, readNow, headings };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("when main reads the assistant notes", () => {
  it("once when the meeting goes live, then every 5 seconds while it records: none at 4,999 ms, one at 5,000, no second go-live read after a reconnect", async () => {
    expect(LIVE_NOTES_EVERY_MS).toBe(5000);
    const f = fakes();
    const h = mount(f.invoke);
    await h.to({ phase: "starting" });
    expect(f.reads).toEqual([]);
    await h.to({ phase: "live", meetingId: KUNDE });
    expect(f.reads).toEqual([KUNDE]);
    expect(f.invoke).toHaveBeenCalledWith("assistant_notes_read", { meetingId: KUNDE });
    expect(h.headings()).toEqual(["Price agreed"]);
    await wait(LIVE_NOTES_EVERY_MS - 1);
    expect(f.reads).toHaveLength(1);
    await wait(1);
    expect(f.reads).toHaveLength(2);
    for (const phase of ["reconnecting", "interrupted", "live"] as const) {
      await h.to({ phase });
      await wait(LIVE_NOTES_EVERY_MS);
    }
    expect(f.reads).toHaveLength(5);
  });

  it("once more when recording ends, and no timer after it", async () => {
    const f = fakes();
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(f.reads).toHaveLength(1);
    await h.to({ phase: "finalizing" });
    expect(f.reads).toHaveLength(2);
    await h.to({ phase: "ended" });
    expect(f.reads).toHaveLength(2);
    await wait(LIVE_NOTES_EVERY_MS * 4);
    expect(f.reads).toHaveLength(2);
  });

  it("after Stop, until Clear: one read each time the tab is opened and each time the window comes to the front; after Clear none", async () => {
    const f = fakes();
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    await h.to({ phase: "ended" });
    expect(f.reads).toHaveLength(2);
    f.answer(() => AFTER);
    await h.readNow();
    expect(f.reads).toHaveLength(3);
    expect(h.headings()).toEqual(["Price agreed", "Summary"]);
    f.answer(() => TWO);
    await focus();
    expect(f.reads).toHaveLength(4);
    expect(h.headings()).toEqual(["Price agreed", "Next meeting"]);
    await wait(LIVE_NOTES_EVERY_MS * 3);
    expect(f.reads).toHaveLength(4);
    await h.to({ phase: "idle", meetingId: null });
    expect(h.result.current.notes).toBeNull();
    await h.readNow();
    await focus();
    await wait(LIVE_NOTES_EVERY_MS * 3);
    expect(f.reads).toHaveLength(4);
  });

  it("while it records, opening the tab or the window coming to the front adds no read: the timer has it", async () => {
    const f = fakes();
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    await h.readNow();
    await focus();
    expect(f.reads).toHaveLength(1);
    await wait(LIVE_NOTES_EVERY_MS);
    expect(f.reads).toHaveLength(2);
  });

  it("reads nothing with no meeting held (before Start, after Clear, the Home screen's resting state), on any tick, tab or focus", async () => {
    const f = fakes();
    const h = mount(f.invoke);
    for (const phase of ["idle", "starting", "live", "reconnecting", "finalizing", "ended"] as const) {
      await h.to({ phase, meetingId: null });
      await wait(LIVE_NOTES_EVERY_MS * 2);
      await focus();
      await h.readNow();
    }
    expect(f.reads).toEqual([]);
    expect(h.result.current.notes).toBeNull();
  });
});

describe("what main keeps of an answer", () => {
  it("one read at a time: a read that never answers holds the next back and nothing piles up; the next meeting starts free", async () => {
    const f = fakes(() => new Promise(() => {}));
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    await wait(LIVE_NOTES_EVERY_MS * 4);
    expect(f.reads).toEqual([KUNDE]);
    await h.to({ phase: "ended" });
    await h.readNow();
    await focus();
    expect(f.reads).toEqual([KUNDE]);
    expect(h.result.current.notes).toBeNull();
    f.answer(() => ONE);
    await h.to({ phase: "idle", meetingId: null });
    await h.to({ phase: "live", meetingId: NEXT });
    expect(f.reads).toEqual([KUNDE, NEXT]);
    expect(h.headings()).toEqual(["Price agreed"]);
  });

  it("a late answer for an earlier meeting is dropped, after the next one went live and after Clear", async () => {
    let release: (text: unknown) => void = () => {};
    const f = fakes(() => new Promise((r) => { release = r; }));
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    const late = release;
    f.answer(() => "");
    await h.to({ phase: "ended" });
    await h.to({ phase: "idle", meetingId: null });
    await h.to({ phase: "live", meetingId: NEXT });
    expect(f.reads).toEqual([KUNDE, NEXT]);
    await act(async () => { late(ONE); await vi.advanceTimersByTimeAsync(0); });
    expect(h.result.current.notes).toEqual([]);

    let held: (text: unknown) => void = () => {};
    const g = fakes(() => new Promise((r) => { held = r; }));
    const k = mount(g.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    await k.to({ phase: "idle", meetingId: null });
    await act(async () => { held(ONE); await vi.advanceTimersByTimeAsync(0); });
    expect(k.result.current.notes).toBeNull();
  });

  it("off ends the reads for the rest of the run: no timer, no tab read, no focus read, not for the next meeting; the notes are null", async () => {
    const f = fakes(() => Promise.reject("off"));
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(h.result.current.notes).toBeNull();
    await wait(LIVE_NOTES_EVERY_MS * 3);
    await h.to({ phase: "ended" });
    await h.readNow();
    await focus();
    await h.to({ phase: "idle", meetingId: null });
    await h.to({ phase: "live", meetingId: NEXT });
    await wait(LIVE_NOTES_EVERY_MS * 2);
    expect(f.reads).toEqual([KUNDE]);
    expect(h.result.current.notes).toBeNull();
  });

  it("off in the middle of a meeting takes the notes away and stops the reads cleanly", async () => {
    const f = fakes();
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(h.headings()).toEqual(["Price agreed"]);
    f.answer(() => Promise.reject("off"));
    await wait(LIVE_NOTES_EVERY_MS);
    expect(h.result.current.notes).toBeNull();
    await wait(LIVE_NOTES_EVERY_MS * 3);
    expect(f.reads).toHaveLength(2);
  });

  it("a refusal, a thrown call or an answer that is not text keeps what the tab had, and the next tick reads again", async () => {
    const f = fakes();
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    const odd: Answer[] = [
      () => Promise.reject("bad_meeting"), () => Promise.reject("wrong_window"),
      () => { throw new Error("the bridge is gone"); }, () => undefined, () => 7, () => ["10:14 · Claude · x"], () => null,
    ];
    for (const [i, a] of odd.entries()) {
      f.answer(a);
      await wait(LIVE_NOTES_EVERY_MS);
      expect(f.reads, String(i)).toHaveLength(i + 2);
      expect(h.headings(), String(i)).toEqual(["Price agreed"]);
    }
    let calls = 0;
    const sync = vi.fn(() => { calls += 1; throw new Error("no bridge"); });
    const k = mount(sync as never, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(k.result.current.notes).toBeNull();
    await wait(LIVE_NOTES_EVERY_MS);
    expect(calls).toBe(2);
  });

  it("an answer equal to the last one keeps the same notes; a different one is read", async () => {
    const f = fakes();
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    const first = h.result.current.notes;
    await wait(LIVE_NOTES_EVERY_MS);
    expect(f.reads).toHaveLength(2);
    expect(h.result.current.notes).toBe(first);
    f.answer(() => TWO);
    await wait(LIVE_NOTES_EVERY_MS);
    expect(h.result.current.notes).not.toBe(first);
    expect(h.headings()).toEqual(["Price agreed", "Next meeting"]);
  });

  it("names the read command and nothing else of Rust's, and writes nothing to the console", () => {
    const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../src/modules/capture/hooks/useLiveNotes.ts"), "utf8");
    expect(src).toContain('"assistant_notes_read"');
    expect(src).not.toMatch(/console\.|trace\(|assistant_open|assistant_links_get|running_meeting_set|setTimeout\(/);
  });
});

describe("the beat and the meeting an answer belongs to", () => {
  it("a change between live, reconnecting and interrupted keeps the 5-second beat: the next read still comes 5 seconds after the last", async () => {
    const f = fakes();
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(f.reads).toHaveLength(1);
    await wait(4_000);
    await h.to({ phase: "reconnecting" });
    await wait(LIVE_NOTES_EVERY_MS - 4_000);
    expect(f.reads).toHaveLength(2);
  });

  it("a late answer for an earlier meeting that lands after the next meeting's own answer leaves the next meeting's notes as they are", async () => {
    let late: (text: unknown) => void = () => {};
    const f = fakes((id) => (id === KUNDE ? new Promise((r) => { late = r; }) : TWO));
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    await h.to({ phase: "ended" });
    await h.to({ phase: "idle", meetingId: null });
    await h.to({ phase: "live", meetingId: NEXT });
    expect(f.reads).toEqual([KUNDE, NEXT]);
    expect(h.headings()).toEqual(["Price agreed", "Next meeting"]);
    await act(async () => { late(AFTER); await vi.advanceTimersByTimeAsync(0); });
    expect(h.headings()).toEqual(["Price agreed", "Next meeting"]);
  });
});

describe("the tabs wait for the meeting's own answer", () => {
  it("the notes are null until the meeting's first read answers; an empty text brings the tabs with no notes", async () => {
    let answer: (text: unknown) => void = () => {};
    const f = fakes(() => new Promise((r) => { answer = r; }));
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(f.reads).toEqual([KUNDE]);
    expect(h.result.current.notes).toBeNull();
    await act(async () => { answer(""); await vi.advanceTimersByTimeAsync(0); });
    expect(h.result.current.notes).toEqual([]);
  });

  it("with the switch off the notes are null before the answer and after it", async () => {
    let refuse: () => void = () => {};
    const f = fakes(() => new Promise((_ok, no) => { refuse = () => no("off"); }));
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(h.result.current.notes).toBeNull();
    await act(async () => { refuse(); await vi.advanceTimersByTimeAsync(0); });
    expect(h.result.current.notes).toBeNull();
  });

  it("a refusal, a thrown call or an answer that is not text, coming first, keeps the notes null until a later read answers", async () => {
    const f = fakes(() => Promise.reject("bad_meeting"));
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(h.result.current.notes).toBeNull();
    for (const a of [() => { throw new Error("the bridge is gone"); }, () => undefined] as Answer[]) {
      f.answer(a);
      await wait(LIVE_NOTES_EVERY_MS);
      expect(h.result.current.notes).toBeNull();
    }
    f.answer(() => ONE);
    await wait(LIVE_NOTES_EVERY_MS);
    expect(f.reads).toHaveLength(4);
    expect(h.headings()).toEqual(["Price agreed"]);
  });

  it("the next meeting starts without tabs until its own first answer, never with the last meeting's notes", async () => {
    let answer: (text: unknown) => void = () => {};
    const f = fakes((id) => (id === KUNDE ? ONE : new Promise((r) => { answer = r; })));
    const h = mount(f.invoke, { phase: "live", meetingId: KUNDE });
    await flush();
    expect(h.headings()).toEqual(["Price agreed"]);
    await h.to({ phase: "ended" });
    await h.to({ phase: "idle", meetingId: null });
    await h.to({ phase: "live", meetingId: NEXT });
    expect(h.result.current.notes).toBeNull();
    await act(async () => { answer(TWO); await vi.advanceTimersByTimeAsync(0); });
    expect(h.headings()).toEqual(["Price agreed", "Next meeting"]);
  });
});
