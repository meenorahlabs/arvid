/* @vitest-environment jsdom */
// The meeting screen's line for an Arvid account meeting: "N minutes · M photos
// left", with N = the creation answer's minutes less the meeting's elapsed whole
// minutes, never below 0, and M the newest photos left; at 0 photos "You've used
// your photos." with "Buy more photos". The minutes follow the clock without a
// new answer. No figures, no line. nb.ts holds the same words.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { BalanceLine, minutesLeft } from "@/modules/capture/views/balance";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const AT = new Date(2026, 10, 25, 9, 0, 0).getTime();
const MIN = 60_000;

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("minutesLeft: the creation answer's minutes less the meeting's elapsed whole minutes, never below 0", () => {
  const CASES: Array<[balance: number, elapsedMs: number, left: number]> = [
    [142, 0, 142],
    [142, MIN - 1, 142],
    [142, MIN, 141],
    [142, 61 * MIN + 59_999, 81],
    [3, 3 * MIN, 0],
    [3, 10 * MIN, 0],
    [0, 0, 0],
    [-12, 0, 0],
    [142, -5 * MIN, 142],
  ];
  for (const [balance, elapsed, left] of CASES) {
    it(`${balance} minutes, ${elapsed} ms later → ${left}`, () => {
      expect(minutesLeft(balance, AT, AT + elapsed)).toBe(left);
    });
  }
});

function at(now: number) {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
}

describe("BalanceLine (en)", () => {
  const CASES: Array<[balanceMin: number, photos: number, elapsed: number, words: string]> = [
    [142, 80, 0, "142 minutes · 80 photos left"],
    [142, 80, MIN - 1, "142 minutes · 80 photos left"],
    [142, 80, MIN, "141 minutes · 80 photos left"],
    [142, 77, 5 * MIN + 30_000, "137 minutes · 77 photos left"],
    [1, 1, 0, "1 minute · 1 photo left"],
    [2, 2, MIN, "1 minute · 2 photos left"],
    [3, 5, 3 * MIN, "0 minutes · 5 photos left"],
    [3, 5, 90 * MIN, "0 minutes · 5 photos left"],
    [-12, 5, 0, "0 minutes · 5 photos left"],
  ];
  for (const [balanceMin, photos, elapsed, words] of CASES) {
    it(`${balanceMin} minutes and ${photos} photos, ${elapsed} ms in → "${words}"`, () => {
      at(AT + elapsed);
      renderInShell(<BalanceLine balance={{ balanceMin, at: AT, photos }} onBuyPhotos={vi.fn()} />);
      expect(screen.getByText(words)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
    });
  }

  it("at 0 photos: \"You've used your photos.\" and a \"Buy more photos\" button that asks once", () => {
    at(AT);
    const onBuyPhotos = vi.fn();
    renderInShell(<BalanceLine balance={{ balanceMin: 142, at: AT, photos: 0 }} onBuyPhotos={onBuyPhotos} />);
    expect(screen.getByText("142 minutes · You've used your photos.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Buy more photos" }));
    expect(onBuyPhotos).toHaveBeenCalledTimes(1);
  });

  it("the minutes follow the clock with no new answer: 142, then 141 a minute later, then 140", () => {
    at(AT);
    renderInShell(<BalanceLine balance={{ balanceMin: 142, at: AT, photos: 80 }} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("142 minutes · 80 photos left")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(MIN); });
    expect(screen.getByText("141 minutes · 80 photos left")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(MIN); });
    expect(screen.getByText("140 minutes · 80 photos left")).toBeTruthy();
  });

  it("a newer photos number shows at once", () => {
    at(AT);
    const { rerender } = renderInShell(<BalanceLine balance={{ balanceMin: 142, at: AT, photos: 80 }} onBuyPhotos={vi.fn()} />);
    rerender(<BalanceLine balance={{ balanceMin: 142, at: AT, photos: 79 }} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("142 minutes · 79 photos left")).toBeTruthy();
  });

  it("figures that arrive after the line is drawn follow the clock too", () => {
    at(AT);
    const { rerender } = renderInShell(<BalanceLine balance={null} onBuyPhotos={vi.fn()} />);
    rerender(<BalanceLine balance={{ balanceMin: 142, at: AT, photos: 80 }} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("142 minutes · 80 photos left")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(MIN); });
    expect(screen.getByText("141 minutes · 80 photos left")).toBeTruthy();
  });

  it("no figures: nothing at all", () => {
    at(AT);
    const { container } = renderInShell(<BalanceLine balance={null} onBuyPhotos={vi.fn()} />);
    expect(container.textContent).toBe("");
  });
});

describe("the Norwegian table (authored, not registered: nb.ts's header)", () => {
  const NB: Array<[MessageKey, string]> = [
    ["capture.balance.minutes", "{minutes} minutter"],
    ["capture.balance.minutesOne", "1 minutt"],
    ["capture.balance.photosLeft", "{photos} bilder igjen"],
    ["capture.balance.photosLeftOne", "1 bilde igjen"],
    ["capture.visual.photosUsed", "Du har brukt bildene dine."],
    ["capture.visual.buyPhotos", "Kjøp flere bilder"],
  ];
  it("holds each sentence, key for key with en", () => {
    for (const [key, words] of NB) {
      expect(key in en, key).toBe(true);
      expect(nb[key], key).toBe(words);
    }
  });

  it("through a Norwegian t, the line reads in Norwegian", () => {
    const t = (key: MessageKey, params?: Record<string, string | number>) =>
      (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
    at(AT);
    renderInShell(<BalanceLine balance={{ balanceMin: 142, at: AT, photos: 80 }} onBuyPhotos={vi.fn()} />, { shell: stubShell({ locale: "nb", t }) });
    expect(screen.getByText("142 minutter · 80 bilder igjen")).toBeTruthy();
    cleanup();
    renderInShell(<BalanceLine balance={{ balanceMin: 1, at: AT, photos: 1 }} onBuyPhotos={vi.fn()} />, { shell: stubShell({ locale: "nb", t }) });
    expect(screen.getByText("1 minutt · 1 bilde igjen")).toBeTruthy();
    cleanup();
    renderInShell(<BalanceLine balance={{ balanceMin: 142, at: AT, photos: 0 }} onBuyPhotos={vi.fn()} />, { shell: stubShell({ locale: "nb", t }) });
    expect(screen.getByText("142 minutter · Du har brukt bildene dine.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Kjøp flere bilder" })).toBeTruthy();
  });
});
