// @vitest-environment jsdom
// The transcript sheet's state (hooks/useSheetState.ts), which Capture's Activity holds so that going to Home and back
// keeps it: open, closed, or as the Settings choice (`open: null`: the person has not opened or closed it in this
// meeting), and the width the person dragged in this meeting or none. Every meeting starts from the person's choice in
// Settings, "Open the transcript when a meeting starts" (lib/transcriptStart.ts): as the choice when it is on, closed
// when it is off, with no width. The hook reads the choice when the Activity mounts, in the render in which a meeting
// goes live (never a render later) and at Clear; a change while a meeting runs counts from the next one. It only reads
// the choice: nothing about the sheet is written to storage.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { useSheetState } from "@/modules/capture/hooks/useSheetState";
import type { SheetState } from "@/modules/capture/hooks/useSheetState";

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

const mount = (sawLive = false, clearNonce = 0) =>
  renderHook(({ live, nonce }) => useSheetState(live, nonce), { initialProps: { live: sawLive, nonce: clearNonce } });
const CLOSED = { open: false, width: null };
/** As the Settings choice, with no width: the start state while the choice is on. */
const AS_CHOICE = { open: null, width: null };
const KEY = "arvid-capture.transcriptOpen";
const CHOICES = [
  { name: "on (nothing stored)", stored: null, start: AS_CHOICE },
  { name: "off (\"0\" stored)", stored: "0", start: CLOSED },
] as const;
const choose = (stored: string | null) => { if (stored === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, stored); };

/** Every render that reaches the screen: the child records the state after each commit, before the browser paints. */
type Seen = { live: boolean; open: boolean | null; width: number | null };
function Shown({ live, sheet, seen }: { live: boolean; sheet: SheetState; seen: Seen[] }) {
  useLayoutEffect(() => { seen.push({ live, open: sheet.open, width: sheet.width }); });
  return null;
}
function Meeting({ live, nonce, seen }: { live: boolean; nonce: number; seen: Seen[] }) {
  const { sheet } = useSheetState(live, nonce);
  return <Shown live={live} sheet={sheet} seen={seen} />;
}

describe("the transcript sheet's state within a meeting", () => {
  it("starts from the Settings choice with no width: as the choice with nothing stored, closed with \"0\" stored", () => {
    expect(mount().result.current.sheet).toEqual(AS_CHOICE);
    choose("0");
    expect(mount().result.current.sheet).toEqual(CLOSED);
  });

  it("keeps what the person did while the meeting runs, and the width does not touch the open state", () => {
    const h = mount(true, 0);
    act(() => { h.result.current.setSheetOpen(true); });
    act(() => { h.result.current.setSheetWidth(420); });
    expect(h.result.current.sheet).toEqual({ open: true, width: 420 });
    h.rerender({ live: true, nonce: 0 });
    expect(h.result.current.sheet).toEqual({ open: true, width: 420 });
    act(() => { h.result.current.setSheetOpen(false); });
    expect(h.result.current.sheet).toEqual({ open: false, width: 420 });
    act(() => { h.result.current.setSheetWidth(null); });
    expect(h.result.current.sheet).toEqual(CLOSED);
  });

  for (const c of CHOICES) {
    it(`goes back to the start state with no width when the meeting goes live; choice ${c.name}`, () => {
      choose(c.stored);
      const h = mount(false, 0);
      act(() => { h.result.current.setSheetOpen(true); h.result.current.setSheetWidth(400); });
      h.rerender({ live: true, nonce: 0 });
      expect(h.result.current.sheet).toEqual(c.start);
      act(() => { h.result.current.setSheetOpen(true); });
      h.rerender({ live: true, nonce: 0 });
      expect(h.result.current.sheet.open, "staying live changes nothing").toBe(true);
    });

    it(`stays as it was after Stop, and a new start goes back to the start state once that meeting goes live; choice ${c.name}`, () => {
      choose(c.stored);
      const h = mount(true, 0);
      act(() => { h.result.current.setSheetOpen(true); h.result.current.setSheetWidth(380); });
      h.rerender({ live: false, nonce: 0 });
      expect(h.result.current.sheet).toEqual({ open: true, width: 380 });
      h.rerender({ live: true, nonce: 0 });
      expect(h.result.current.sheet).toEqual(c.start);
    });

    it(`goes back to the start state with no width at Clear; choice ${c.name}`, () => {
      choose(c.stored);
      const h = mount(true, 0);
      act(() => { h.result.current.setSheetOpen(true); h.result.current.setSheetWidth(400); });
      h.rerender({ live: false, nonce: 1 });
      expect(h.result.current.sheet).toEqual(c.start);
    });
  }

  it("reads the choice again at each go-live: changed between two meetings, the second starts from the new choice, both ways", () => {
    const h = mount(false, 0);
    h.rerender({ live: true, nonce: 0 });
    expect(h.result.current.sheet).toEqual(AS_CHOICE);
    choose("0");
    h.rerender({ live: false, nonce: 0 });
    h.rerender({ live: true, nonce: 0 });
    expect(h.result.current.sheet, "turned off before the second meeting").toEqual(CLOSED);
    choose(null);
    h.rerender({ live: false, nonce: 0 });
    h.rerender({ live: true, nonce: 0 });
    expect(h.result.current.sheet, "turned on before the third").toEqual(AS_CHOICE);
  });

  it("a change while the meeting runs does not move its sheet, either way: it counts from the next meeting", () => {
    const on = mount(false, 0);
    on.rerender({ live: true, nonce: 0 });
    choose("0");
    on.rerender({ live: true, nonce: 0 });
    expect(on.result.current.sheet, "turned off while live").toEqual(AS_CHOICE);
    const off = mount(false, 0);
    off.rerender({ live: true, nonce: 0 });
    choose(null);
    off.rerender({ live: true, nonce: 0 });
    expect(off.result.current.sheet, "turned on while live").toEqual(CLOSED);
  });

  it("reads the choice at Clear, not the one read when the Activity mounted", () => {
    const h = mount(true, 0);
    expect(h.result.current.sheet).toEqual(AS_CHOICE);
    choose("0");
    h.rerender({ live: false, nonce: 1 });
    expect(h.result.current.sheet).toEqual(CLOSED);
    choose(null);
    h.rerender({ live: false, nonce: 2 });
    expect(h.result.current.sheet).toEqual(AS_CHOICE);
  });

  it("the choice turned off after Clear and before the next Start: no render that reaches the screen while that meeting is live holds the old start state", () => {
    const seen: Seen[] = [];
    const r = render(<Meeting live={false} nonce={0} seen={seen} />);
    r.rerender(<Meeting live={true} nonce={0} seen={seen} />);
    r.rerender(<Meeting live={false} nonce={1} seen={seen} />);
    expect(seen.at(-1), "Clear starts from the choice, on").toEqual({ live: false, open: null, width: null });
    choose("0");
    seen.length = 0;
    r.rerender(<Meeting live={true} nonce={1} seen={seen} />);
    expect(seen.length, "the live meeting reached the screen").toBeGreaterThan(0);
    expect(seen.filter((s) => !(s.live && s.open === false && s.width === null)), "a live render with the old start state").toEqual([]);
  });

  it("writes nothing to storage", () => {
    const set = vi.spyOn(Storage.prototype, "setItem");
    const h = mount(false, 0);
    act(() => { h.result.current.setSheetOpen(true); h.result.current.setSheetWidth(400); });
    h.rerender({ live: true, nonce: 0 });
    h.rerender({ live: false, nonce: 1 });
    expect(set).not.toHaveBeenCalled();
  });
});
