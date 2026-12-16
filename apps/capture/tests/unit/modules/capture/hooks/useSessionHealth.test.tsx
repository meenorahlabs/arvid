// @vitest-environment jsdom
// what the recording line says about the sound. The states are the dots' (same sources, same debounces), one
// entry per side the meeting records, and one sentence, the worst first, when a side drops out.
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { makeT } from "@/shell/i18n";
import { LEG_DOWN_DEBOUNCE_MS, LEG_STARTUP_GRACE_MS } from "@/components/blocks/leg-status-dot";
import { healthWarning, useSessionHealth } from "@/modules/capture/hooks/useSessionHealth";

const t = makeT("en");
const clear = { you: false, them: false, unattributed: false };
type Props = Parameters<typeof useSessionHealth>[0];
const base: Props = { t, recording: true, dual: true, legStatus: { you: true, them: true }, degradedLegs: clear, micMuted: false };

afterEach(() => { vi.useRealTimers(); });

describe("healthWarning", () => {
  it("says the worst first, and nothing when all is well", () => {
    expect(healthWarning("ok", "ok")).toBeNull();
    expect(healthWarning("ok", null)).toBeNull();
    expect(healthWarning("down", "down")).toBe("capture.health.bothDown");
    expect(healthWarning("down", "ok")).toBe("capture.health.youDown");
    expect(healthWarning("down", null)).toBe("capture.health.youDown");
    expect(healthWarning("muted", "down")).toBe("capture.health.themDown");
    expect(healthWarning("muted", "degraded")).toBe("capture.health.youMuted");
    expect(healthWarning("ok", "degraded")).toBe("capture.health.degraded");
    expect(healthWarning("degraded", null)).toBe("capture.health.degraded");
  });
});

describe("useSessionHealth", () => {
  it("an online call has Your mic and Call audio; a room has Your mic only; nothing while not recording", () => {
    const { result, rerender } = renderHook((p: Props) => useSessionHealth(p), { initialProps: base });
    expect(result.current).toEqual({
      health: [{ id: "you", label: "Your mic", state: "ok" }, { id: "them", label: "Call audio", state: "ok" }],
      warning: undefined,
    });
    rerender({ ...base, dual: false });
    expect(result.current.health).toEqual([{ id: "you", label: "Your mic", state: "ok" }]);
    rerender({ ...base, recording: false });
    expect(result.current).toEqual({});
  });

  it("call audio that stops reaching Arvid turns down after the debounce, with its sentence", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook((p: Props) => useSessionHealth(p), { initialProps: base });
    rerender({ ...base, legStatus: { you: true, them: false } });
    expect(result.current.health?.[1].state, "a blip is not a drop").toBe("ok");
    act(() => { vi.advanceTimersByTime(LEG_DOWN_DEBOUNCE_MS); });
    expect(result.current.health?.[1].state).toBe("down");
    expect(result.current.warning).toBe("Call audio stopped reaching Arvid. Your own voice is still written down. Check that the call isn't muted.");
    rerender({ ...base });
    expect(result.current.warning).toBeUndefined();
  });

  it("a side never up gets the startup grace from when the meeting records, not from mount", () => {
    vi.useFakeTimers();
    const idle: Props = { ...base, recording: false, legStatus: { you: null, them: null } };
    const { result, rerender } = renderHook((p: Props) => useSessionHealth(p), { initialProps: idle });
    act(() => { vi.advanceTimersByTime(LEG_STARTUP_GRACE_MS * 2); });   // a long idle time first
    rerender({ ...idle, recording: true });
    expect(result.current.health?.[0].state).toBe("ok");
    act(() => { vi.advanceTimersByTime(LEG_STARTUP_GRACE_MS - 1); });
    expect(result.current.health?.[0].state).toBe("ok");
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.health?.[0].state).toBe("down");
    expect(result.current.warning).toBe("The sound stopped reaching Arvid. The recording on this computer goes on, and Arvid keeps trying.");
  });

  it("the system's mic mute shows at once; the server's degrade too", () => {
    const { result, rerender } = renderHook((p: Props) => useSessionHealth(p), { initialProps: base });
    rerender({ ...base, micMuted: true });
    expect(result.current.health?.[0].state).toBe("muted");
    expect(result.current.warning).toBe("Your mic went silent. Another app may have taken it.");
    rerender({ ...base, degradedLegs: { ...clear, them: true } });
    expect(result.current.health?.[1].state).toBe("degraded");
    expect(result.current.warning).toBe("Arvid may miss some of what is said right now. It keeps listening.");
  });

  it("gives the same object while nothing changes, so the status effect does not report on every render", () => {
    const { result, rerender } = renderHook((p: Props) => useSessionHealth(p), { initialProps: base });
    const first = result.current;
    rerender({ ...base, legStatus: { you: true, them: true } });
    expect(result.current).toBe(first);
  });
});
