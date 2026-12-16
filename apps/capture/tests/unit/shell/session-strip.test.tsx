// @vitest-environment jsdom
// the session strip is the recording line. It draws only what a module reports: a red dot and the time while it
// runs (`startedAt`, not pending), the name, a dot and words per side (`health`), Stop, and one warning sentence.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { MicIcon } from "lucide-react";
import { SessionStrip } from "@/shell/SessionStrip";
import { makeT } from "@/shell/services";
import type { ModuleDefinition, ModuleStatus } from "@/shell/contract";

const mod: ModuleDefinition = { id: "capture", title: "Capture", icon: MicIcon };
const strip = (status: ModuleStatus) => render(<SessionStrip modules={[mod]} statuses={new Map([["capture", status]])} t={makeT("en")} />);
const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`);

afterEach(() => { vi.useRealTimers(); });

describe("SessionStrip as the recording line", () => {
  it("draws the red dot, the time from startedAt, the name, each side and Stop", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    const stop = vi.fn();
    strip({
      busy: true, label: "live", stopLabel: "Stop", stop,
      startedAt: Date.parse("2026-12-15T09:47:26Z"), name: "Weekly sync with Acme",
      health: [{ id: "you", label: "Your mic", state: "ok" }, { id: "them", label: "Call audio", state: "down" }],
    });
    expect(slot("session-recording")).not.toBeNull();
    expect(slot("session-time")?.textContent).toBe("12:34");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(slot("session-time")?.textContent).toBe("12:35");
    expect(slot("session-name")?.textContent).toBe("Weekly sync with Acme");
    expect(screen.getByText("Your mic: working")).toBeTruthy();
    expect(screen.getByText("Call audio: not heard")).toBeTruthy();
    expect(document.querySelector('[data-leg="them"]')?.getAttribute("data-state")).toBe("down");
    expect(screen.queryByText("Capture"), "the module's title gives way to the recording line").toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("a pending start has no red dot and no time, only the title, the label and Cancel", () => {
    strip({ busy: true, label: "starting…", pending: true, stopLabel: "Cancel", startedAt: Date.now() });
    expect(slot("session-recording")).toBeNull();
    expect(slot("session-time")).toBeNull();
    expect(screen.getByText("Capture")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("without startedAt (finishing) it is the label alone, as before", () => {
    strip({ busy: true, label: "finalizing" });
    expect(document.querySelector('[data-slot="session-strip"]')?.textContent).toBe("Capturefinalizing");
  });

  it("a warning is one sentence, announced; none when all is well", () => {
    const { rerender } = strip({ busy: true, label: "live", startedAt: Date.now(), health: [{ id: "you", label: "Your mic", state: "ok" }] });
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(<SessionStrip modules={[mod]} statuses={new Map([["capture", {
      busy: true, label: "live", startedAt: Date.now(), health: [{ id: "you", label: "Your mic", state: "muted" }],
      warning: "Your mic went silent. Another app may have taken it.",
    }]])} t={makeT("en")} />);
    expect(screen.getByRole("alert").textContent).toBe("Your mic went silent. Another app may have taken it.");
  });
});
