/* @vitest-environment jsdom */
// The meeting screen's line when the creation answer carried a credits block:
// credits first, from the running figure, in the locale's grouping with "−"
// for a minus. At one minute's worth or more the minutes follow as help:
// "2,170 credits left · about 217 min" (the credits divided by the block's
// minute rate, rounded down). Under one minute's worth there is no help:
// "5 credits left · recording goes on for up to 60 min more" while the minus
// limit leaves at least a minute, else "· recording stops now"; below 0
// "−120 credits · …". One credit is "1 credit left", minus one "−1 credit".
// "Top up" beside every line under one minute's worth. Without a block the
// line is today's, word for word (balance.test.tsx, unchanged, pins every row
// of it). nb.ts holds the words.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { BalanceLine } from "@/modules/capture/views/balance";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const AT = new Date(2026, 10, 30, 9, 0, 0).getTime();
const MIN = 60_000;
const C = { left: 2170, minute: 10, photo: 10, limit: 600, photosAtStart: 277, photosSeen: 277, shift: 0 };
const figures = (change: Partial<typeof C> = {}, photos = 277) => ({ balanceMin: 277, at: AT, photos, credits: { ...C, ...change } });
const MINUTES_WORDS = /min left|min over|minutes? over|minutes? left|used your minutes|minutes? ·|photos? left|used your photos/;
const NB_MINUTES_WORDS = /min igjen|min over|minuttene dine|minutter/;
const nbT = (key: MessageKey, params?: Record<string, string | number>) =>
  (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
const nbShell = () => ({ shell: stubShell({ locale: "nb", t: nbT }) });
// The default text matcher folds U+00A0 into a space; this one keeps it.
const exact = { normalizer: (s: string) => s.trim() };

afterEach(() => { cleanup(); vi.useRealTimers(); });

function at(now: number) {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
}

type Row = [name: string, change: Partial<typeof C>, elapsed: number, words: string, button: boolean];

describe("BalanceLine with credits, credits first (en)", () => {
  const ROWS: Row[] = [
    ["the start", {}, 0, "2,170 credits left · about 217 min", false],
    ["59.999 s in", {}, MIN - 1, "2,170 credits left · about 217 min", false],
    ["one minute in", {}, MIN, "2,160 credits left · about 216 min", false],
    ["three photos taken", { photosSeen: 274 }, 0, "2,140 credits left · about 214 min", false],
    ["two photos, then a raise of 200", { photosSeen: 475 }, 0, "4,150 credits left · about 415 min", false],
    ["the copy's normal state", { left: 1750 }, 0, "1,750 credits left · about 175 min", false],
    ["half a minute over a whole one: rounded down", { left: 1755 }, 0, "1,755 credits left · about 175 min", false],
    ["one credit below a whole minute: rounded down", { left: 2169 }, 0, "2,169 credits left · about 216 min", false],
    ["low", { left: 150 }, 0, "150 credits left · about 15 min", false],
    ["a fresh sign-up, never paid (limit 0)", { left: 500, limit: 0 }, 0, "500 credits left · about 50 min", false],
    ["exactly one minute's worth", { left: 10 }, 0, "10 credits left · about 1 min", false],
    ["under one minute, paid: 9", { left: 9 }, 0, "9 credits left · recording goes on for up to 60 min more", true],
    ["the copy's 5, paid", { left: 5 }, 0, "5 credits left · recording goes on for up to 60 min more", true],
    ["one credit, paid: the one-form", { left: 1 }, 0, "1 credit left · recording goes on for up to 60 min more", true],
    ["exactly 0, paid", { left: 10 }, MIN, "0 credits left · recording goes on for up to 60 min more", true],
    ["never paid, under one minute (limit 0): no help", { left: 5, limit: 0 }, 0, "5 credits left", true],
    ["never paid, one credit: no help", { left: 1, limit: 0 }, 0, "1 credit left", true],
    ["never paid, 9 at 10: no help", { left: 9, limit: 0 }, 0, "9 credits left", true],
    ["never paid, 11 at a rate of 12: no help", { left: 11, limit: 0, minute: 12 }, 0, "11 credits left", true],
    ["never paid, after a photo took 10 of 15: no help", { left: 15, limit: 0, photosSeen: 276 }, 0, "5 credits left", true],
    ["never paid at 0", { left: 10, limit: 0 }, 5 * MIN, "0 credits left · recording stops now", true],
    ["a minus limit under one minute, at 0", { left: 0, limit: 5 }, 0, "0 credits left · recording stops now", true],
    ["below 0: −120", { left: 10 }, 13 * MIN, "−120 credits · recording goes on for up to 48 min more", true],
    ["−125", { left: -125 }, 0, "−125 credits · recording goes on for up to 47 min more", true],
    ["−1: the one-form", { left: -1 }, 0, "−1 credit · recording goes on for up to 59 min more", true],
    ["−590: one minute more", { left: -590 }, 0, "−590 credits · recording goes on for up to 1 min more", true],
    ["inside the last minute: −591", { left: -591 }, 0, "−591 credits · recording stops now", true],
    ["the copy's −595", { left: -595 }, 0, "−595 credits · recording stops now", true],
    ["at the limit", { left: 10 }, 61 * MIN, "−600 credits · recording stops now", true],
    ["never below the limit", { left: 10 }, 120 * MIN, "−600 credits · recording stops now", true],
    ["after a refusal at the limit", { left: 25, photosAtStart: 62, photosSeen: 61, shift: -595 }, 2 * MIN, "−600 credits · recording stops now", true],
    ["another limit: 1000", { left: 10, limit: 1000 }, 13 * MIN, "−120 credits · recording goes on for up to 88 min more", true],
    ["grouped below 0", { left: -1200, limit: 100_000 }, 0, "−1,200 credits · recording goes on for up to 9,880 min more", true],
    ["another rate: 12 a minute", { left: 30, minute: 12 }, 0, "30 credits left · about 2 min", false],
    ["another rate, exactly one minute's worth", { left: 12, minute: 12 }, 0, "12 credits left · about 1 min", false],
    ["another rate, under one minute's worth: 11 at 12", { left: 11, minute: 12 }, 0, "11 credits left · recording goes on for up to 50 min more", true],
    ["another rate below 0", { left: -30, minute: 12 }, 0, "−30 credits · recording goes on for up to 47 min more", true],
    ["a photo rate of its own: the help stays on the minute's rate", { left: 1750, photo: 25, photosSeen: 276 }, 0, "1,725 credits left · about 172 min", false],
    ["a big balance", { left: 1_000_000 }, 0, "1,000,000 credits left · about 100,000 min", false],
  ];
  for (const [name, change, elapsed, words, button] of ROWS) {
    it(`${name} → "${words}"`, () => {
      at(AT + elapsed);
      renderInShell(<BalanceLine balance={figures(change)} onBuyPhotos={vi.fn()} />);
      expect(screen.getByText(words)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(MINUTES_WORDS);
      expect(screen.queryByRole("button", { name: "Top up" }) !== null, "Top up").toBe(button);
      expect(screen.queryByRole("button", { name: "Buy more photos" })).toBeNull();
    });
  }

  it("\"Top up\" asks once", () => {
    at(AT + 13 * MIN);
    const onBuyPhotos = vi.fn();
    renderInShell(<BalanceLine balance={figures({ left: 10 })} onBuyPhotos={onBuyPhotos} />);
    fireEvent.click(screen.getByRole("button", { name: "Top up" }));
    expect(onBuyPhotos).toHaveBeenCalledTimes(1);
  });

  it("without a way to open Billing (no onBuyPhotos), the words alone", () => {
    at(AT + 13 * MIN);
    renderInShell(<BalanceLine balance={figures({ left: 10 })} />);
    expect(screen.getByText("−120 credits · recording goes on for up to 48 min more")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("follows the clock with no new answer: 2,170, then 2,160, then 2,150", () => {
    at(AT);
    renderInShell(<BalanceLine balance={figures()} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("2,170 credits left · about 217 min")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(MIN); });
    expect(screen.getByText("2,160 credits left · about 216 min")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(MIN); });
    expect(screen.getByText("2,150 credits left · about 215 min")).toBeTruthy();
  });

  it("a newer photo count shows at once", () => {
    at(AT);
    const { rerender } = renderInShell(<BalanceLine balance={figures()} onBuyPhotos={vi.fn()} />);
    rerender(<BalanceLine balance={figures({ photosSeen: 276 }, 276)} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("2,160 credits left · about 216 min")).toBeTruthy();
  });

  it("the line reads the count, not today's photos figure: a refusal's photos 0 does not move it", () => {
    at(AT);
    renderInShell(<BalanceLine balance={figures({ photosSeen: 276 }, 0)} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("2,160 credits left · about 216 min")).toBeTruthy();
    expect(screen.queryByText(/used your photos/)).toBeNull();
  });

  it("without a credits block: today's line, word for word", () => {
    at(AT + MIN);
    renderInShell(<BalanceLine balance={{ balanceMin: 142, at: AT, photos: 80 }} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("141 minutes · 80 photos left")).toBeTruthy();
    expect(screen.queryByText(/credit|about|min left|min over|used your minutes|recording/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("BalanceLine with credits, credits first (nb, the locale's grouping)", () => {
  const ROWS: Row[] = [
    ["the copy's normal state", { left: 1750 }, 0, "1 750 kreditter igjen · omtrent 175 min", false],
    ["low", { left: 150 }, 0, "150 kreditter igjen · omtrent 15 min", false],
    ["the start", {}, 0, "2 170 kreditter igjen · omtrent 217 min", false],
    ["a big balance", { left: 1_000_000 }, 0, "1 000 000 kreditter igjen · omtrent 100 000 min", false],
    ["exactly one minute's worth", { left: 10 }, 0, "10 kreditter igjen · omtrent 1 min", false],
    ["under one minute, paid: 9", { left: 9 }, 0, "9 kreditter igjen · opptaket fortsetter i inntil 60 min til", true],
    ["the copy's 5, paid", { left: 5 }, 0, "5 kreditter igjen · opptaket fortsetter i inntil 60 min til", true],
    ["one credit, paid: the one-form", { left: 1 }, 0, "1 kreditt igjen · opptaket fortsetter i inntil 60 min til", true],
    ["exactly 0, paid", { left: 10 }, MIN, "0 kreditter igjen · opptaket fortsetter i inntil 60 min til", true],
    ["never paid, under one minute (limit 0): no help", { left: 5, limit: 0 }, 0, "5 kreditter igjen", true],
    ["never paid at 0", { left: 10, limit: 0 }, 5 * MIN, "0 kreditter igjen · opptaket stopper nå", true],
    ["below 0: −120", { left: 10 }, 13 * MIN, "−120 kreditter · opptaket fortsetter i inntil 48 min til", true],
    ["−1: the one-form", { left: -1 }, 0, "−1 kreditt · opptaket fortsetter i inntil 59 min til", true],
    ["grouped below 0", { left: -1200, limit: 100_000 }, 0, "−1 200 kreditter · opptaket fortsetter i inntil 9 880 min til", true],
    ["the copy's −595", { left: -595 }, 0, "−595 kreditter · opptaket stopper nå", true],
    ["at the limit", { left: 10 }, 61 * MIN, "−600 kreditter · opptaket stopper nå", true],
  ];
  for (const [name, change, elapsed, words, button] of ROWS) {
    it(`${name} → "${words}"`, () => {
      at(AT + elapsed);
      renderInShell(<BalanceLine balance={figures(change)} onBuyPhotos={vi.fn()} />, nbShell());
      expect(screen.getByText(words, exact)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(NB_MINUTES_WORDS);
      expect(screen.queryByRole("button", { name: "Fyll på" }) !== null, "Fyll på").toBe(button);
    });
  }
});

describe("the words in en and nb (nb authored, not registered: nb.ts's header)", () => {
  const EN: Array<[string, string]> = [
    ["capture.balance.creditsLeft", "{credits} credits left"],
    ["capture.balance.creditsLeftOne", "1 credit left"],
    ["capture.balance.creditsMinus", "{credits} credits"],
    ["capture.balance.creditsMinusOne", "−1 credit"],
    ["capture.balance.creditsAbout", "about {minutes} min"],
    ["capture.balance.creditsGoesOn", "recording goes on for up to {more} min more"],
    ["capture.balance.creditsStopsNow", "recording stops now"],
    ["capture.balance.buyCredits", "Top up"],
  ];
  const NB: Array<[string, string]> = [
    ["capture.balance.creditsLeft", "{credits} kreditter igjen"],
    ["capture.balance.creditsLeftOne", "1 kreditt igjen"],
    ["capture.balance.creditsMinus", "{credits} kreditter"],
    ["capture.balance.creditsMinusOne", "−1 kreditt"],
    ["capture.balance.creditsAbout", "omtrent {minutes} min"],
    ["capture.balance.creditsGoesOn", "opptaket fortsetter i inntil {more} min til"],
    ["capture.balance.creditsStopsNow", "opptaket stopper nå"],
    ["capture.balance.buyCredits", "Fyll på"],
  ];
  it("en.ts and nb.ts hold each piece, key for key", () => {
    for (const [key, words] of EN) expect(en[key as MessageKey], key).toBe(words);
    for (const [key, words] of NB) expect(nb[key as MessageKey], key).toBe(words);
  });

  it("the minutes-only lines are gone from both", () => {
    for (const key of ["capture.balance.creditsUsed", "capture.balance.creditsUsedMore", "capture.balance.creditsNearLimit"]) {
      expect(key in en, `en ${key}`).toBe(false);
      expect(key in nb, `nb ${key}`).toBe(false);
    }
  });
});
