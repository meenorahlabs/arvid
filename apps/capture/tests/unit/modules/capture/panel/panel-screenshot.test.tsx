// @vitest-environment jsdom
// The panel's Screenshot button (Ruling 5): in the header right after Take a
// photo, under the camera's gate (not stale, and main takes images), and a
// press only asks main (`panel:screenshot`, nothing on it). Main calls Rust,
// which hides the panel for the picture. The panel's capability stays events
// only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emitTo: vi.fn(async () => {}),
  emit: vi.fn(async () => {}),
}));
import { emit, emitTo } from "@tauri-apps/api/event";
import { PanelView } from "@/modules/capture/panel/PanelView";
import { usePanelSnapshot } from "@/modules/capture/panel/usePanelSnapshot";
import { makeT } from "@/shell/services";
import type { PanelSnapshot } from "@/modules/capture/lib/panelBridge";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function snap(over: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    v: 1, origin: "o", seq: 1, sentAt: 0, phase: "live",
    legStatus: { you: true, them: true }, degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false, dual: false, startedAt: null, name: "Standup", eventId: "e1", interim: null,
    tail: [], notes: [], visuals: [], imagesOpen: true, assistEnabled: true, assists: [], ...over,
  };
}
function view(over: { stale?: boolean; snapshot?: Partial<PanelSnapshot> } = {}) {
  const onScreenshot = vi.fn();
  const onCamera = vi.fn();
  render(
    <PanelView snapshot={snap(over.snapshot)} stale={over.stale ?? false} elapsedSeconds={0} t={makeT("en")}
      onStop={vi.fn()} onNote={vi.fn()} onVisual={vi.fn(async () => "ok" as const)} onCamera={onCamera} onScreenshot={onScreenshot}
      onAsk={vi.fn()} onOpenAssist={vi.fn()} onShowMain={vi.fn()} onMoveDisplay={vi.fn()} onKeyboard={vi.fn()} />,
  );
  return { onScreenshot, onCamera };
}
const shot = () => screen.getByRole("button", { name: "Screenshot" }) as HTMLButtonElement;

describe("the panel's Screenshot button", () => {
  it("sits in the header right after Take a photo", () => {
    view();
    const names = Array.from(document.querySelector("header")!.querySelectorAll("button")).map((b) => b.textContent);
    expect(names[names.indexOf("Take a photo") + 1]).toBe("Screenshot");
    const photo = screen.getByRole("button", { name: "Take a photo" });
    expect(photo.classList.contains("bg-white")).toBe(true);
    expect(photo.querySelector("svg")).toBeTruthy();
  });

  it("a press asks main once and opens no camera", () => {
    const v = view();
    fireEvent.click(shot());
    expect(v.onScreenshot).toHaveBeenCalledTimes(1);
    expect(v.onCamera).not.toHaveBeenCalled();
  });

  it("is dead while stale and whenever main takes no image, exactly as Take a photo", () => {
    for (const [stale, imagesOpen, dead] of [[true, true, true], [false, false, true], [false, true, false]] as const) {
      view({ stale, snapshot: { imagesOpen } });
      expect(shot().disabled, `stale ${stale} imagesOpen ${imagesOpen}`).toBe(dead);
      expect((screen.getByRole("button", { name: "Take a photo" }) as HTMLButtonElement).disabled).toBe(dead);
      cleanup();
    }
  });

  it("sendScreenshot asks main, and only main, with nothing on the event", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    vi.mocked(emitTo).mockClear();
    vi.mocked(emit).mockClear();
    act(() => { result.current.sendScreenshot(); });
    expect(vi.mocked(emitTo).mock.calls).toEqual([["main", "panel:screenshot"]]);
    expect(emit).not.toHaveBeenCalled();
  });

  it("the panel's capability stays events only", () => {
    // jsdom replaces the URL global, so the path goes through Node's own parser.
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const cap = JSON.parse(readFileSync(path.resolve(dir, "../../../../../src-tauri/capabilities/panel.json"), "utf-8"));
    expect(cap.permissions).toEqual(["core:event:default"]);
  });
});
