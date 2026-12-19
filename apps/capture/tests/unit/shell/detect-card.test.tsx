// @vitest-environment jsdom
// The meeting-detected card (MEE-276). Props-driven `DetectCard` for the
// words and the buttons; `useDetectCard` for the wire: `detect:show` in, six
// global emits out, `detect:ready` only after the listener exists, and the
// 15 s timer that emits `detect:closed`. The line asked of main and
// answered (`detect:line-wanted` / `detect:line`), and Start meeting and Not now.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, renderHook, act, within } from "@testing-library/react";

const bus = vi.hoisted(() => ({
  handlers: [] as Array<{ name: string; cb: (e: { payload: unknown }) => void }>,
  emits: [] as Array<[string, unknown]>,
  /** ONE ordered log of every listen registration and emit, for ordering asserts. */
  log: [] as string[],
  fire: (name: string, payload: unknown) => bus.handlers.filter((h) => h.name === name).forEach((h) => h.cb({ payload })),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    const entry = { name, cb };
    bus.log.push(`listen:${name}`);
    bus.handlers.push(entry);
    return () => { bus.handlers.splice(bus.handlers.indexOf(entry), 1); };
  }),
  emit: vi.fn(async (name: string, payload?: unknown) => { bus.log.push(`emit:${name}`); bus.emits.push([name, payload]); }),
}));

import { emit, listen } from "@tauri-apps/api/event";
import { makeT } from "@/shell/i18n";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { DetectCard } from "@/shell/detect-card/DetectCard";
import { DetectCardRoot } from "@/shell/detect-card/DetectCardRoot";
import { CARD_TIMEOUT_MS, useDetectCard, type CardPayload } from "@/shell/detect-card/useDetectCard";

const t = makeT("en");
const zoom: CardPayload = { kind: "meeting", key: "us.zoom.xos", name: "Zoom", source: "mic", event: null };
const chrome: CardPayload = { kind: "browser", key: "com.google.Chrome", name: "Chrome", source: "mic", event: null };
const settle = () => act(async () => {});

beforeEach(() => { bus.handlers.length = 0; bus.emits.length = 0; bus.log.length = 0; vi.mocked(emit).mockClear(); vi.mocked(listen).mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe("DetectCard (props)", () => {
  const props = (payload = zoom) => ({ payload, line: null as string | null, t, onRecord: vi.fn(), onNotNow: vi.fn(), onMute: vi.fn() });

  it("says the app is using the microphone, for a meeting app, a browser and any other app alike", () => {
    const { rerender } = render(<DetectCard {...props()} />);
    expect(screen.getByRole("alertdialog", { name: "Zoom is using your microphone" })).toBeTruthy();
    rerender(<DetectCard {...props(chrome)} />);
    expect(screen.getByRole("alertdialog", { name: "Chrome is using your microphone" })).toBeTruthy();
    rerender(<DetectCard {...props({ kind: "other", key: "com.example.Foo", name: "Foo" })} />);
    expect(screen.getByRole("alertdialog", { name: "Foo is using your microphone" })).toBeTruthy();
  });

  it("Start meeting and Not now call their own handlers once, and there is no Change…", () => {
    const p = props();
    render(<DetectCard {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(p.onRecord).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Change…" })).toBeNull();
    expect(p.onNotNow).toHaveBeenCalledTimes(1);
  });

  it("shows main's line in place of the question, and the question without one", () => {
    const { rerender } = render(<DetectCard {...props()} />);
    expect(screen.getByText("Start a meeting in Arvid?")).toBeTruthy();
    rerender(<DetectCard {...props()} line="Online call · Norwegian ⇄ English · MacBook mic" />);
    expect(screen.getByText("Online call · Norwegian ⇄ English · MacBook mic")).toBeTruthy();
    expect(screen.queryByText("Start a meeting in Arvid?")).toBeNull();
  });

  it("every microphone card shows Don't ask for the app as a line on the card, a button with no menu, that mutes by key and name", () => {
    const p = props();
    render(<DetectCard {...p} />);
    expect(screen.queryByRole("button", { name: "More options" })).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    const line = screen.getByRole("button", { name: "Don’t ask for Zoom" });
    expect(line.textContent).toBe("Don’t ask for Zoom");
    fireEvent.click(line);
    expect(p.onMute).toHaveBeenCalledTimes(1);
    expect(p.onMute).toHaveBeenCalledWith({ key: "us.zoom.xos", name: "Zoom" });
    expect(p.onRecord).not.toHaveBeenCalled();
    expect(p.onNotNow).not.toHaveBeenCalled();
  });

  it("renders nothing without a payload (the window is hidden, the DOM must not show the last app)", () => {
    const { container } = render(<DetectCard {...props()} payload={null} />);
    expect(container.textContent).toBe("");
  });

  it("shows Team and Private only when main said the choice, and a press says which without starting", () => {
    const p = props();
    const { rerender } = render(<DetectCard {...p} />);
    expect(screen.queryByRole("group", { name: "Who sees this meeting" })).toBeNull();
    const onTeam = vi.fn();
    rerender(<DetectCard {...p} team="team" onTeam={onTeam} />);
    const line = screen.getByRole("group", { name: "Who sees this meeting" });
    expect(within(line).getByRole("button", { name: "Team" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(line).getByRole("button", { name: "Private" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(within(line).getByRole("button", { name: "Private" }));
    expect(onTeam).toHaveBeenCalledWith("private");
    expect(p.onRecord).not.toHaveBeenCalled();
    rerender(<DetectCard {...p} team={null} onTeam={onTeam} />);
    expect(screen.queryByRole("group", { name: "Who sees this meeting" })).toBeNull();
  });

  it("in Norwegian: the app is using the microphone, the question, and the line not to ask", () => {
    const tn = makeT("nb");
    render(<DetectCard {...props({ kind: "meeting", key: "com.microsoft.teams", name: "Teams", source: "mic", event: null })} t={tn} />);
    expect(screen.getByRole("alertdialog", { name: "Teams bruker mikrofonen" })).toBeTruthy();
    expect(screen.getByText("Starte et møte i Arvid?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ikke spør for Teams" })).toBeTruthy();
  });

  it("no card's words say record, in English or Norwegian, and the card's words are exactly these keys", () => {
    const other: CardPayload = { kind: "other", key: "com.example.Foo", name: "Foo", source: "mic", event: null };
    for (const lang of ["en", "nb"] as const) {
      const tl = makeT(lang);
      for (const payload of [zoom, chrome, other, withEvent(chrome), calendar]) {
        const { container, unmount } = render(<DetectCard {...props(payload)} t={tl} team="team" onTeam={vi.fn()} />);
        const words = `${container.textContent} ${screen.getByRole("alertdialog").getAttribute("aria-label")}`;
        expect(words, `${lang} ${payload.key}`).not.toMatch(lang === "en" ? /record/i : /ta opp|opptak/i);
        unmount();
      }
    }
    const keys = (table: Record<string, string>) => Object.keys(table).filter((k) => k.startsWith("shell.detect."));
    const want = ["shell.detect.titleMic", "shell.detect.titleLinked", "shell.detect.viaMeet", "shell.detect.titleCalendar", "shell.detect.subtitle", "shell.detect.start", "shell.detect.notNow", "shell.detect.mute", "shell.detect.whoSees", "shell.detect.team", "shell.detect.private"];
    expect(keys(en)).toEqual(want);
    expect(keys(nb)).toEqual(want);
    for (const k of want) {
      expect((en as Record<string, string>)[k], k).not.toMatch(/record/i);
      expect((nb as Record<string, string>)[k], k).not.toMatch(/ta opp|opptak/i);
    }
  });

  it("a long app name is cut with … on the title and on the line not to ask, never wrapped onto a second line", () => {
    const long: CardPayload = { kind: "other", key: "com.microsoft.rdc.macos", name: "Microsoft Remote Desktop Connection Client for Mac", source: "mic", event: null };
    render(<DetectCard {...props(long)} />);
    const title = screen.getByText(`${long.name} is using your microphone`);
    const line = screen.getByRole("button", { name: `Don’t ask for ${long.name}` });
    for (const el of [title, line]) expect(el.className.split(/\s+/)).toContain("truncate");
  });
});

describe("useDetectCard (wire)", () => {
  it("emits detect:ready only AFTER its listeners exist", async () => {
    renderHook(() => useDetectCard());
    await settle();
    expect(bus.handlers.map((h) => h.name).sort()).toEqual(["detect:hide", "detect:line", "detect:show"]);
    expect(bus.emits).toEqual([["detect:ready", undefined]]);
    // Order, not just the end state: every listen precedes the ready emit.
    const ready = bus.log.indexOf("emit:detect:ready");
    expect(ready).toBeGreaterThan(-1);
    expect(bus.log.filter((e) => e.startsWith("listen:")).length).toBe(3);
    expect(bus.log.slice(0, ready).filter((e) => e.startsWith("listen:"))).toHaveLength(3);
  });

  it("under StrictMode's mount → unmount → remount there is ONE listener per event and ONE detect:ready", async () => {
    renderHook(() => useDetectCard(), { wrapper: React.StrictMode });
    await settle();
    expect(bus.handlers.filter((h) => h.name === "detect:show")).toHaveLength(1);
    expect(bus.emits.filter(([n]) => n === "detect:ready")).toHaveLength(1);
  });

  it("detect:show sets the payload; Start meeting / Not now / mute emit globally WITH the app's key, and clear it", async () => {
    const { result } = renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", zoom));
    expect(result.current.payload).toEqual(zoom);
    act(() => result.current.record());
    expect(bus.emits).toContainEqual(["detect:record", { key: "us.zoom.xos" }]);
    expect(result.current.payload).toBeNull();
    act(() => bus.fire("detect:show", chrome));
    act(() => result.current.notNow());
    expect(bus.emits).toContainEqual(["detect:not-now", { key: "com.google.Chrome" }]);
    act(() => bus.fire("detect:show", chrome));
    act(() => result.current.mute());
    expect(bus.emits).toContainEqual(["detect:mute", { key: "com.google.Chrome", name: "Chrome" }]);
    expect(result.current.payload).toBeNull();
  });

  it("an action with no card up emits nothing (a double click on a vanishing button)", async () => {
    const { result } = renderHook(() => useDetectCard());
    await settle();
    act(() => result.current.record());
    expect(bus.emits.filter(([n]) => n === "detect:record")).toHaveLength(0);
  });

  it("detect:hide from Rust drops the payload and the timer, and emits nothing", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", zoom));
    act(() => bus.fire("detect:hide", null));
    expect(result.current.payload).toBeNull();
    act(() => { vi.advanceTimersByTime(CARD_TIMEOUT_MS + 1000); });
    expect(bus.emits.filter(([n]) => n === "detect:closed")).toHaveLength(0);
  });

  it("emits detect:closed after CARD_TIMEOUT_MS, once, and a new show restarts the clock", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", zoom));
    act(() => { vi.advanceTimersByTime(CARD_TIMEOUT_MS - 1000); });
    act(() => bus.fire("detect:show", chrome));                 // restarts
    act(() => { vi.advanceTimersByTime(CARD_TIMEOUT_MS - 1000); });
    expect(bus.emits.filter(([n]) => n === "detect:closed")).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(bus.emits.filter(([n]) => n === "detect:closed")).toHaveLength(1);
    expect(result.current.payload).toBeNull();
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(bus.emits.filter(([n]) => n === "detect:closed")).toHaveLength(1);
  });

  it("an action cancels the timer (no detect:closed after Start)", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", zoom));
    act(() => result.current.record());
    act(() => { vi.advanceTimersByTime(CARD_TIMEOUT_MS + 1000); });
    expect(bus.emits.filter(([n]) => n === "detect:closed")).toHaveLength(0);
  });

  it("Start meeting emits detect:record with the key, and the event id when the card named one", async () => {
    const { result } = renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", zoom));
    act(() => result.current.record());
    expect(bus.emits.at(-1)).toEqual(["detect:record", { key: "us.zoom.xos" }]);
    expect(result.current.payload).toBeNull();
    act(() => bus.fire("detect:show", withEvent(chrome)));
    act(() => result.current.record());
    expect(bus.emits.at(-1)).toEqual(["detect:record", { key: "com.google.Chrome", eventId: "e1" }]);
  });

  it("each show asks main for the line, saying whether it is an online call", async () => {
    renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", { ...withEvent(chrome), source: "calendar" }));
    expect(bus.emits.at(-1)).toEqual(["detect:line-wanted", { key: "com.google.Chrome", online: true }]);
    act(() => bus.fire("detect:show", { ...withEvent(chrome, null), source: "calendar" }));
    expect(bus.emits.at(-1)).toEqual(["detect:line-wanted", { key: "com.google.Chrome", online: false }]);
  });

  it("a card raised by an app using the microphone is an online call, with or without an event's link", async () => {
    renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", { ...zoom, source: "mic", event: null }));
    expect(bus.emits.at(-1)).toEqual(["detect:line-wanted", { key: "us.zoom.xos", online: true }]);
    act(() => bus.fire("detect:show", { ...withEvent(chrome, null), source: "mic" }));
    expect(bus.emits.at(-1)).toEqual(["detect:line-wanted", { key: "com.google.Chrome", online: true }]);
  });

  it("takes main's line for the card on screen only, and drops it with the card", async () => {
    const { result } = renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", zoom));
    act(() => bus.fire("detect:line", { key: "com.google.Chrome", line: "an old card's line" }));
    expect(result.current.line).toBeNull();
    act(() => bus.fire("detect:line", { key: "us.zoom.xos", line: "Online call · Norwegian ⇄ English" }));
    expect(result.current.line).toBe("Online call · Norwegian ⇄ English");
    act(() => bus.fire("detect:line", { key: "us.zoom.xos", line: null }));
    expect(result.current.line).toBeNull();
    act(() => bus.fire("detect:line", { key: "us.zoom.xos", line: "again" }));
    act(() => bus.fire("detect:show", chrome));
    expect(result.current.line, "a new card starts without the last one's line").toBeNull();
    act(() => bus.fire("detect:line", { key: "com.google.Chrome", line: "x" }));
    act(() => bus.fire("detect:hide", null));
    expect(result.current.line).toBeNull();
  });

  it("takes the team choice from main's line for the card on screen, tells main a pick, and drops it with the card", async () => {
    const { result } = renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", zoom));
    act(() => bus.fire("detect:line", { key: "us.zoom.xos", line: "Online call · Norwegian" }));
    expect(result.current.team, "no team in the answer: not connected").toBeNull();
    act(() => result.current.pickTeam("private"));
    expect(bus.emits.filter(([n]) => n === "detect:visibility"), "no pick without a choice on the card").toEqual([]);
    act(() => bus.fire("detect:line", { key: "com.google.Chrome", line: "x", team: "team" }));
    expect(result.current.team, "another card's answer").toBeNull();
    for (const odd of ["Team", "public", 1, null]) {
      act(() => bus.fire("detect:line", { key: "us.zoom.xos", line: "x", team: odd }));
      expect(result.current.team, String(odd)).toBeNull();
    }
    act(() => bus.fire("detect:line", { key: "us.zoom.xos", line: "Online call · Norwegian", team: "team" }));
    expect(result.current.team).toBe("team");
    act(() => result.current.pickTeam("private"));
    expect(result.current.team).toBe("private");
    expect(bus.emits.at(-1)).toEqual(["detect:visibility", { key: "us.zoom.xos", visibility: "private" }]);
    act(() => bus.fire("detect:show", chrome));
    expect(result.current.team, "a new card starts without the last one's choice").toBeNull();
    act(() => bus.fire("detect:line", { key: "com.google.Chrome", line: "x", team: "private" }));
    expect(result.current.team).toBe("private");
    act(() => result.current.record());
    expect(result.current.team).toBeNull();
  });

  it("the card's window draws main's choice and sends the person's pick", async () => {
    render(<DetectCardRoot />);
    await settle();
    act(() => bus.fire("detect:show", zoom));
    expect(screen.queryByRole("group", { name: "Who sees this meeting" })).toBeNull();
    act(() => bus.fire("detect:line", { key: "us.zoom.xos", line: "In the room · Norwegian", team: "team" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Who sees this meeting" })).getByRole("button", { name: "Private" }));
    expect(bus.emits.at(-1)).toEqual(["detect:visibility", { key: "us.zoom.xos", visibility: "private" }]);
    expect(screen.getByRole("button", { name: "Private" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("CARD_TIMEOUT_MS is the spec's ~15 s", () => {
    expect(CARD_TIMEOUT_MS).toBe(15_000);
  });
});

const withEvent = (p: CardPayload, conference: "meet" | "zoom" | null = "meet"): CardPayload =>
  ({ ...p, source: "mic", event: { id: "e1", title: "Design sync", conference } });
const mic = (p: CardPayload): CardPayload => ({ ...p, source: "mic", event: null });
const calendar: CardPayload = { kind: "meeting", key: "calendar:e1", name: "", source: "calendar", event: { id: "e1", title: "Design sync", conference: "meet" } };

describe("DetectCard with a calendar event (MEE-275, D1)", () => {
  const props = (payload: CardPayload) => ({ payload, line: null as string | null, t, onRecord: vi.fn(), onNotNow: vi.fn(), onMute: vi.fn() });

  it("names the meeting: '(Meet)' for a browser with a Meet link, else the app's name", () => {
    const { rerender } = render(<DetectCard {...props(withEvent(chrome))} />);
    expect(screen.getByRole("alertdialog", { name: "Design sync (Meet)" })).toBeTruthy();
    rerender(<DetectCard {...props(withEvent(zoom, "zoom"))} />);
    expect(screen.getByRole("alertdialog", { name: "Design sync (Zoom)" })).toBeTruthy();
    rerender(<DetectCard {...props(withEvent(chrome, "zoom"))} />);
    expect(screen.getByRole("alertdialog", { name: "Design sync (Chrome)" })).toBeTruthy();
    rerender(<DetectCard {...props(withEvent(zoom, "meet"))} />);
    expect(screen.getByRole("alertdialog", { name: "Design sync (Zoom)" })).toBeTruthy();
  });

  it("without an event it says exactly what v1 said", () => {
    render(<DetectCard {...props(mic(chrome))} />);
    expect(screen.getByRole("alertdialog", { name: "Chrome is using your microphone" })).toBeTruthy();
  });

  it("a microphone card named after a calendar event still shows the line not to ask for its app", () => {
    const p = props(withEvent(chrome));
    render(<DetectCard {...p} />);
    expect(screen.getByRole("alertdialog", { name: "Design sync (Meet)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Don’t ask for Chrome" }));
    expect(p.onMute).toHaveBeenCalledWith({ key: "com.google.Chrome", name: "Chrome" });
  });

  it("the one-minute card says the meeting starts in a minute, keeps both buttons and has no line not to ask and no menu", () => {
    render(<DetectCard {...props(calendar)} />);
    expect(screen.getByRole("alertdialog", { name: "Design sync starts in a minute" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start meeting" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Don’t ask for/ })).toBeNull();
    expect(screen.queryByText(/Don’t ask for/)).toBeNull();
    expect(screen.queryByRole("button", { name: "More options" })).toBeNull();
  });

  it("a payload without `source` (an older shape) renders as a mic card", () => {
    render(<DetectCard {...props({ kind: "browser", key: "com.google.Chrome", name: "Chrome" })} />);
    expect(screen.getByRole("alertdialog", { name: "Chrome is using your microphone" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Don’t ask for Chrome" })).toBeTruthy();
  });
});

describe("useDetectCard carries the event id back (D5)", () => {
  it("not-now, record and closed emit eventId when the card named an event; mute never emits for a calendar card", async () => {
    const { result } = renderHook(() => useDetectCard());
    await settle();
    await act(async () => { bus.fire("detect:show", withEvent(chrome)); });
    await act(async () => { result.current.notNow(); });
    expect(bus.emits.at(-1)).toEqual(["detect:not-now", { key: "com.google.Chrome", eventId: "e1" }]);
    await act(async () => { bus.fire("detect:show", mic(chrome)); });
    await act(async () => { result.current.notNow(); });
    expect(bus.emits.at(-1)).toEqual(["detect:not-now", { key: "com.google.Chrome" }]);
    await act(async () => { bus.fire("detect:show", calendar); });
    const before = bus.emits.length;
    await act(async () => { result.current.mute(); });
    expect(bus.emits.slice(before).filter(([n]) => n === "detect:mute"), "no detect:mute for a calendar card").toEqual([]);
    expect(result.current.payload?.key).toBe("calendar:e1");
    await act(async () => { result.current.record(); });
    expect(bus.emits.at(-1)).toEqual(["detect:record", { key: "calendar:e1", eventId: "e1" }]);
  });

  it("the timeout's detect:closed carries the eventId too", async () => {
    vi.useFakeTimers();
    renderHook(() => useDetectCard());
    await settle();
    act(() => bus.fire("detect:show", calendar));
    act(() => { vi.advanceTimersByTime(CARD_TIMEOUT_MS + 1); });
    expect(bus.emits.at(-1)).toEqual(["detect:closed", { key: "calendar:e1", eventId: "e1" }]);
  });
});
