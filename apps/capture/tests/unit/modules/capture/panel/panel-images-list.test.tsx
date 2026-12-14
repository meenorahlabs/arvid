// @vitest-environment jsdom
// The panel's Images tab stays short (Ruling 31): main sends the latest 3 and
// the meeting's count; the tab shows those lines and, past 3, "All N images",
// which asks main to open the larger view (`panel:open-images`, nothing on
// it: the panel reads no file). No scroll box.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
  emit: vi.fn(async () => {}),
}));
import { emit, emitTo } from "@tauri-apps/api/event";
import { PanelImages } from "@/modules/capture/panel/PanelImages";
import { PanelView } from "@/modules/capture/panel/PanelView";
import { usePanelSnapshot } from "@/modules/capture/panel/usePanelSnapshot";
import type { PanelSnapshot, PanelVisual } from "@/modules/capture/lib/panelBridge";
import { makeT } from "@/shell/services";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const t = makeT("en");
const AT = new Date(2026, 8, 8, 10, 42).toISOString();
const images = { notice: null, sending: [], take: vi.fn(), paste: vi.fn() };
const v = (n: number): PanelVisual => ({ id: `v${n}`, file: `photo_0${n}.png`, at: AT, source: "paste", status: "described", text: `Photo ${n}.` });
const SCROLL = /\boverflow-(y-|x-)?(auto|scroll)\b/;

describe("the panel's short tab", () => {
  it("3 of 3: three lines and no link", () => {
    render(<PanelImages visuals={[v(1), v(2), v(3)]} total={3} enabled images={images} t={t} onOpenImages={vi.fn()} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /^All \d+ images$/ })).toBeNull();
  });

  it("3 of 12: 'All 12 images' asks main once; no scroll box in the tab", () => {
    const onOpenImages = vi.fn();
    const { container } = render(<PanelImages visuals={[v(7), v(8), v(9)]} total={12} enabled images={images} t={t} onOpenImages={onOpenImages} />);
    fireEvent.click(screen.getByRole("button", { name: "All 12 images" }));
    expect(onOpenImages).toHaveBeenCalledTimes(1);
    for (const el of Array.from(container.querySelectorAll("*"))) expect(el.getAttribute("class") ?? "").not.toMatch(SCROLL);
  });

  it("PanelView hands the snapshot's count and the ask on to the tab", () => {
    const onOpenImages = vi.fn();
    const snapshot = {
      v: 1, origin: "o", seq: 1, sentAt: 0, phase: "live",
      legStatus: { you: true, them: true }, degradedLegs: { you: false, them: false, unattributed: false },
      micMuted: false, dual: false, startedAt: null, name: "Standup", eventId: "e1", interim: null,
      tail: [], notes: [], visuals: [v(5), v(6), v(7)], visualsTotal: 7, imagesOpen: true, assistEnabled: true, assists: [], screenshotsRead: false,
    } as PanelSnapshot;
    render(<PanelView snapshot={snapshot} stale={false} elapsedSeconds={0} t={t} onStop={vi.fn()} onNote={vi.fn()}
      onVisual={vi.fn(async () => "ok" as const)} onCamera={vi.fn()} onScreenshot={vi.fn()} onOpenImages={onOpenImages}
      onAsk={vi.fn()} onOpenAssist={vi.fn()} onShowMain={vi.fn()} onMoveDisplay={vi.fn()} onKeyboard={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /images/i }));
    fireEvent.click(screen.getByRole("button", { name: "All 7 images" }));
    expect(onOpenImages).toHaveBeenCalledTimes(1);
  });

  it("sendOpenImages asks main, and only main, with nothing on the event", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    vi.mocked(emitTo).mockClear();
    vi.mocked(emit).mockClear();
    act(() => { result.current.sendOpenImages(); });
    expect(vi.mocked(emitTo).mock.calls).toEqual([["main", "panel:open-images"]]);
    expect(emit).not.toHaveBeenCalled();
  });
});
