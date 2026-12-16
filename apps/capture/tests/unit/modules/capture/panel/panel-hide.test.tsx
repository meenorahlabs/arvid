// @vitest-environment jsdom
// The panel's Hide button: next to the meeting's name, naming the panel key only while the system holds it (the
// snapshot's `hideKey`), a press only asks main (`panel:hide`, nothing on it), dead while main is unreachable like
// Stop. The panel's capability stays events only.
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
import { buildSnapshot, type PanelSnapshot, type SnapshotInputs } from "@/modules/capture/lib/panelBridge";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function snap(over: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    v: 1, origin: "o", seq: 1, sentAt: 0, phase: "live",
    legStatus: { you: true, them: true }, degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false, dual: false, startedAt: null, name: "Standup", eventId: "e1", interim: null,
    tail: [], notes: [], visuals: [], visualsTotal: 0, imagesOpen: true, assistEnabled: true, assists: [], screenshotsRead: false, ...over,
  };
}
function view(over: { stale?: boolean; snapshot?: Partial<PanelSnapshot> } = {}) {
  const onHide = vi.fn();
  render(
    <PanelView snapshot={snap(over.snapshot)} stale={over.stale ?? false} elapsedSeconds={0} t={makeT("en")}
      onStop={vi.fn()} onNote={vi.fn()} onVisual={vi.fn(async () => "ok" as const)} onCamera={vi.fn()} onScreenshot={vi.fn()}
      onOpenImages={vi.fn()} onAsk={vi.fn()} onOpenAssist={vi.fn()} onHide={onHide} onShowMain={vi.fn()} onMoveDisplay={vi.fn()} onKeyboard={vi.fn()} />,
  );
  return { onHide };
}

describe("the panel's Hide button", () => {
  it("names the shortcut next to Hide when the system holds it", () => {
    view({ snapshot: { hideKey: "⇧⌘1" } });
    expect(screen.getByRole("button", { name: "Hide ⇧⌘1" })).toBeTruthy();
  });

  it("names no shortcut when there is none, rather than a key that does nothing", () => {
    for (const hideKey of [null, undefined]) {
      view({ snapshot: { hideKey } });
      expect(screen.getByRole("button", { name: "Hide" })).toBeTruthy();
      cleanup();
    }
  });

  it("a press asks once, and is dead while main is unreachable", () => {
    const v = view({ snapshot: { hideKey: "Ctrl+Shift+1" } });
    fireEvent.click(screen.getByRole("button", { name: "Hide Ctrl+Shift+1" }));
    expect(v.onHide).toHaveBeenCalledTimes(1);
    cleanup();
    view({ stale: true });
    expect((screen.getByRole("button", { name: "Hide" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sendHide asks main, and only main, with nothing on the event", async () => {
    const { result } = renderHook(() => usePanelSnapshot());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    act(() => { result.current.sendHide(); });
    expect(emitTo).toHaveBeenCalledWith("main", "panel:hide");
    expect(emit).not.toHaveBeenCalledWith("panel:hide");
  });

  it("the panel's capability still lets it do nothing but events", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const cap = JSON.parse(readFileSync(path.resolve(here, "../../../../../src-tauri/capabilities/panel.json"), "utf8"));
    expect(cap.permissions).toEqual(["core:event:default"]);
  });
});

describe("the snapshot carries the panel key", () => {
  const inputs = (over: Partial<SnapshotInputs>): SnapshotInputs => ({
    state: "live", sawLive: true, captionsPhase: "live", legStatus: { you: true, them: null },
    degradedLegs: { you: false, them: false, unattributed: false }, micMuted: false, dual: false, startedAt: null,
    name: "x", folderSeed: "s", eventId: "e", source: { text: "", isFinal: true }, history: [], notes: [], visuals: [],
    assistEnabled: false, assists: [], ...over,
  } as SnapshotInputs);

  it("the label while held, null otherwise", () => {
    expect(buildSnapshot(inputs({ panelHideKey: "⇧⌘1" }), "o").hideKey).toBe("⇧⌘1");
    expect(buildSnapshot(inputs({}), "o").hideKey).toBeNull();
  });
});
