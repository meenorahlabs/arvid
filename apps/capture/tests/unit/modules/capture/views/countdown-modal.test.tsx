/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, act, fireEvent } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { CountdownModal } from "@/modules/capture/views/countdown-modal";

describe("CountdownModal (capture)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("renders the reason and an initial countdown", () => {
    renderInShell(
      <CountdownModal reason="max_duration" secondsRemaining={600}
        onContinue={() => {}} onDismiss={() => {}} />,
    );
    expect(screen.getByText(/10:00/)).toBeTruthy();
    expect(screen.getByText(/time limit/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /keep going/i })).toBeTruthy();
  });

  it("counts down once per second", () => {
    renderInShell(
      <CountdownModal reason="idle" secondsRemaining={120}
        onContinue={() => {}} onDismiss={() => {}} />,
    );
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByText(/1:57/)).toBeTruthy();
  });

  it("calls onContinue when Keep going is clicked", () => {
    const onContinue = vi.fn();
    renderInShell(
      <CountdownModal reason="idle" secondsRemaining={120}
        onContinue={onContinue} onDismiss={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /keep going/i }));
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it("calls onDismiss when Dismiss is clicked", () => {
    const onDismiss = vi.fn();
    renderInShell(
      <CountdownModal reason="idle" secondsRemaining={120}
        onContinue={() => {}} onDismiss={onDismiss} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("clamps at 0:00 without going negative", () => {
    renderInShell(
      <CountdownModal reason="max_duration" secondsRemaining={2}
        onContinue={() => {}} onDismiss={() => {}} />,
    );
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByText(/0:00/)).toBeTruthy();
  });

  it("resets the countdown when the server re-warns with a new value", () => {
    const { rerender } = renderInShell(
      <CountdownModal reason="max_duration" secondsRemaining={120}
        onContinue={() => {}} onDismiss={() => {}} />,
    );
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByText(/1:55/)).toBeTruthy();
    rerender(
      <CountdownModal reason="max_duration" secondsRemaining={600}
        onContinue={() => {}} onDismiss={() => {}} />,
    );
    expect(screen.getByText(/10:00/)).toBeTruthy();
  });
});
