// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { invoke } from "@tauri-apps/api/core";
import { useCalendarLink } from "@/modules/capture/hooks/useCalendarLink";

const empty = { name: "", participants: "", topic: "", references: "" };
const rec = { provider: "google", id: "e1", title: "Design sync", start: "2026-10-01T08:00:00Z", end: "2026-10-01T08:30:00Z", conference: null, link: null, organizer: null };
beforeEach(() => vi.mocked(invoke).mockReset());

describe("useCalendarLink (MEE-275)", () => {
  it("prefills only while idle, and only empty fields", async () => {
    vi.mocked(invoke).mockResolvedValue(rec);
    const patch = vi.fn();
    const { result, rerender } = renderHook(({ idle, details }) => useCalendarLink({ idle, details, patchDetails: patch }), { initialProps: { idle: false, details: empty } });
    await act(async () => { await result.current.prefillFromCalendar(); });
    expect(invoke).not.toHaveBeenCalled();
    rerender({ idle: true, details: { ...empty, name: "Mine" } });
    await act(async () => { await result.current.prefillFromCalendar(); });
    expect(invoke).toHaveBeenCalledWith("calendar_linked_event", { prefer: null, atStart: false });
    expect(patch).not.toHaveBeenCalled();
    rerender({ idle: true, details: empty });
    await act(async () => { await result.current.prefillFromCalendar(); });
    expect(patch).toHaveBeenCalledWith({ name: "Design sync" });
  });
  it("keeps a name typed while the event lookup is pending", async () => {
    let resolve!: (r: typeof rec) => void;
    vi.mocked(invoke).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const patch = vi.fn();
    const { result, rerender } = renderHook(({ details }) => useCalendarLink({ idle: true, details, patchDetails: patch }), { initialProps: { details: empty } });
    let done!: Promise<void>;
    act(() => { done = result.current.prefillFromCalendar(); });
    rerender({ details: { ...empty, name: "Typed" } });
    await act(async () => { resolve(rec); await done; });
    expect(patch).not.toHaveBeenCalled();
  });
  it("links at Start — the record asked NOW — and clears on demand; a rejected invoke is no record", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(rec);
    const { result } = renderHook(() => useCalendarLink({ idle: true, details: empty, patchDetails: vi.fn() }));
    await act(async () => { result.current.linkAtStart(); });
    expect(result.current.calendarEvent).toEqual(rec);
    act(() => result.current.clear());
    expect(result.current.calendarEvent).toBeNull();
    vi.mocked(invoke).mockRejectedValueOnce(new Error("no such command"));
    await act(async () => { result.current.linkAtStart(); });
    expect(result.current.calendarEvent).toBeNull();
  });
  it("asks for the record with the id the prefill used, so the name and the record agree", async () => {
    vi.mocked(invoke).mockResolvedValue(rec);
    const { result } = renderHook(() => useCalendarLink({ idle: true, details: empty, patchDetails: vi.fn() }));
    await act(async () => { await result.current.prefillFromCalendar(); });
    await act(async () => { result.current.linkAtStart(); });
    expect(invoke).toHaveBeenLastCalledWith("calendar_linked_event", { prefer: "e1", atStart: true });
    act(() => result.current.clear());
    await act(async () => { result.current.linkAtStart(); });
    expect(invoke).toHaveBeenLastCalledWith("calendar_linked_event", { prefer: null, atStart: true });
  });
  it("sends no prefer when nothing was prefilled", async () => {
    vi.mocked(invoke).mockResolvedValue(rec);
    const { result } = renderHook(() => useCalendarLink({ idle: true, details: { ...empty, name: "Mine" }, patchDetails: vi.fn() }));
    await act(async () => { await result.current.prefillFromCalendar(); }); // a typed name: nothing applied
    await act(async () => { result.current.linkAtStart(); });
    expect(invoke).toHaveBeenLastCalledWith("calendar_linked_event", { prefer: null, atStart: true });
  });
  it("a later prefill replaces a name Arvid filled, and Start then prefers the new event", async () => {
    const recB = { ...rec, id: "e2", title: "Standup" };
    vi.mocked(invoke).mockResolvedValueOnce(rec).mockResolvedValueOnce(recB).mockResolvedValueOnce(recB);
    let details = empty;
    const patch = vi.fn((p: Partial<typeof empty>) => { details = { ...details, ...p }; });
    const { result, rerender } = renderHook(({ d }) => useCalendarLink({ idle: true, details: d, patchDetails: patch }), { initialProps: { d: details } });
    await act(async () => { await result.current.prefillFromCalendar(); });
    expect(details.name).toBe("Design sync");
    rerender({ d: details });
    await act(async () => { await result.current.prefillFromCalendar(); });
    expect(details.name).toBe("Standup");
    expect(invoke).toHaveBeenLastCalledWith("calendar_linked_event", { prefer: null, atStart: false });
    await act(async () => { result.current.linkAtStart(); });
    expect(invoke).toHaveBeenLastCalledWith("calendar_linked_event", { prefer: "e2", atStart: true });
  });
  it("a name the person edited after a prefill is never replaced", async () => {
    const recB = { ...rec, id: "e2", title: "Standup" };
    vi.mocked(invoke).mockResolvedValueOnce(rec).mockResolvedValueOnce(recB);
    const patch = vi.fn();
    const { result, rerender } = renderHook(({ d }) => useCalendarLink({ idle: true, details: d, patchDetails: patch }), { initialProps: { d: empty } });
    await act(async () => { await result.current.prefillFromCalendar(); });
    rerender({ d: { ...empty, name: "My name" } });
    patch.mockClear();
    await act(async () => { await result.current.prefillFromCalendar(); });
    expect(patch).not.toHaveBeenCalled();
  });
});
