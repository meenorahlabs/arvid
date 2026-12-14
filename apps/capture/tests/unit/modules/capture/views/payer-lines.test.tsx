/* @vitest-environment jsdom */
// A meeting paid for by another account: its creation answer's credits block
// carried that account's shown name. The line under the meters opens with
// "Paid by {name}", then the same credits and the same help or recording
// words as an own meeting ("Paid by Kari Nordmann · 2,170 credits left ·
// about 217 min"); a photo refused at the limit reads "Photo not added.
// Kari Nordmann's credits are used up." in the photo list, the larger view
// and the panel; a meeting the server ended at the limit reads "Recording
// stopped: Kari Nordmann's credits are used up.". "Top up" (and nb "Fyll
// på") is nowhere on such a meeting: buying would add to the person's own
// credits, which the meeting does not use. visual.txt and meeting.json keep
// today's words and never hold the name. An own meeting is today's, word for
// word. nb.ts holds the words.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { BalanceLine } from "@/modules/capture/views/balance";
import { RecapModal } from "@/modules/capture/views/recap-modal";
import { VisualsSection } from "@/modules/capture/views/visuals";
import { PanelImages } from "@/modules/capture/panel/PanelImages";
import { visualsOf } from "@/modules/capture/lib/panelBridge";
import {
  formatVisualLine, photoLimitOf, photoLimitText, visualsProvenance, type PhotoLimit, type VisualEntry,
} from "@/modules/capture/lib/visualContext";
import { makeT } from "@/shell/services";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const AT = new Date(2026, 11, 3, 9, 0, 0).getTime();
const MIN = 60_000;
const NAME = "Kari Nordmann";
const C = { left: 2170, minute: 10, photo: 10, limit: 600, photosAtStart: 277, photosSeen: 277, shift: 0 };
const PAID = { ...C, payer: NAME };
const nbT = (key: MessageKey, params?: Record<string, string | number>) =>
  (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
const nbShell = () => ({ shell: stubShell({ locale: "nb", t: nbT }) });
// The default text matcher folds U+00A0 into a space; this one keeps it.
const exact = { normalizer: (s: string) => s.trim() };
const TOP_UP = /Top up|Fyll på/;
const LIMIT_EN = "Photo not added. Kari Nordmann's credits are used up.";
const LIMIT_NB = "Bildet ble ikke lagt til. Kredittene til Kari Nordmann er brukt opp.";
const ENDED_EN = "Recording stopped: Kari Nordmann's credits are used up.";
const ENDED_NB = "Opptaket stoppet: kredittene til Kari Nordmann er brukt opp.";

afterEach(() => { cleanup(); vi.useRealTimers(); });

function at(now: number) {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
}

type Row = [name: string, change: Partial<typeof C>, elapsed: number, words: string];

describe("BalanceLine on a paid-for meeting (en): \"Paid by {name}\", then today's credits words, never Top up", () => {
  const ROWS: Row[] = [
    ["the start", {}, 0, "Paid by Kari Nordmann · 2,170 credits left · about 217 min"],
    ["one minute in", {}, MIN, "Paid by Kari Nordmann · 2,160 credits left · about 216 min"],
    ["a big balance", { left: 1_000_000 }, 0, "Paid by Kari Nordmann · 1,000,000 credits left · about 100,000 min"],
    ["exactly one minute's worth", { left: 10 }, 0, "Paid by Kari Nordmann · 10 credits left · about 1 min"],
    ["under one minute: 5", { left: 5 }, 0, "Paid by Kari Nordmann · 5 credits left · recording goes on for up to 60 min more"],
    ["one credit: the one-form", { left: 1 }, 0, "Paid by Kari Nordmann · 1 credit left · recording goes on for up to 60 min more"],
    ["exactly 0", { left: 10 }, MIN, "Paid by Kari Nordmann · 0 credits left · recording goes on for up to 60 min more"],
    ["below 0: −120", { left: 10 }, 13 * MIN, "Paid by Kari Nordmann · −120 credits · recording goes on for up to 48 min more"],
    ["−1: the one-form", { left: -1 }, 0, "Paid by Kari Nordmann · −1 credit · recording goes on for up to 59 min more"],
    ["inside the last minute: −591", { left: -591 }, 0, "Paid by Kari Nordmann · −591 credits · recording stops now"],
    ["at the limit", { left: 10 }, 61 * MIN, "Paid by Kari Nordmann · −600 credits · recording stops now"],
    ["another rate: 12 a minute", { left: 30, minute: 12 }, 0, "Paid by Kari Nordmann · 30 credits left · about 2 min"],
  ];
  for (const [name, change, elapsed, words] of ROWS) {
    it(`${name} → "${words}"`, () => {
      at(AT + elapsed);
      renderInShell(<BalanceLine balance={{ balanceMin: 277, at: AT, photos: 277, credits: { ...PAID, ...change } }} onBuyPhotos={vi.fn()} />);
      expect(screen.getByText(words)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
      expect(document.body.textContent).not.toMatch(TOP_UP);
    });
  }

  it("follows the clock as an own meeting does: 2,170, then 2,160", () => {
    at(AT);
    renderInShell(<BalanceLine balance={{ balanceMin: 277, at: AT, photos: 277, credits: PAID }} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("Paid by Kari Nordmann · 2,170 credits left · about 217 min")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(MIN); });
    expect(screen.getByText("Paid by Kari Nordmann · 2,160 credits left · about 216 min")).toBeTruthy();
  });
});

describe("BalanceLine on a paid-for meeting (nb, the locale's grouping)", () => {
  const ROWS: Row[] = [
    ["the start", {}, 0, "Betalt av Kari Nordmann · 2 170 kreditter igjen · omtrent 217 min"],
    ["under one minute: 5", { left: 5 }, 0, "Betalt av Kari Nordmann · 5 kreditter igjen · opptaket fortsetter i inntil 60 min til"],
    ["one credit", { left: 1 }, 0, "Betalt av Kari Nordmann · 1 kreditt igjen · opptaket fortsetter i inntil 60 min til"],
    ["below 0: −120", { left: 10 }, 13 * MIN, "Betalt av Kari Nordmann · −120 kreditter · opptaket fortsetter i inntil 48 min til"],
    ["at the limit", { left: 10 }, 61 * MIN, "Betalt av Kari Nordmann · −600 kreditter · opptaket stopper nå"],
  ];
  for (const [name, change, elapsed, words] of ROWS) {
    it(`${name} → "${words}"`, () => {
      at(AT + elapsed);
      renderInShell(<BalanceLine balance={{ balanceMin: 277, at: AT, photos: 277, credits: { ...PAID, ...change } }} onBuyPhotos={vi.fn()} />, nbShell());
      expect(screen.getByText(words, exact)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
    });
  }
});

describe("an own meeting's line is today's, word for word", () => {
  it("credits first, no \"Paid by\"; \"Top up\" under one minute's worth as today", () => {
    at(AT);
    renderInShell(<BalanceLine balance={{ balanceMin: 277, at: AT, photos: 277, credits: C }} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("2,170 credits left · about 217 min")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    renderInShell(<BalanceLine balance={{ balanceMin: 277, at: AT, photos: 277, credits: { ...C, left: 5 } }} onBuyPhotos={vi.fn()} />);
    expect(screen.getByText("5 credits left · recording goes on for up to 60 min more")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Top up" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Paid by/);
  });
});

const failed = (photoLimit?: PhotoLimit, id = "v"): VisualEntry => ({
  id, file: "photo_07.png", takenAt: new Date(2026, 11, 3, 14, 30, 0), source: "paste",
  status: "failed", failure: "failed", ...(photoLimit ? { photoLimit } : {}),
});
const PAID_LIMIT = { kind: "credits", limit: 600, payer: NAME } as PhotoLimit;

describe("a photo refused at the limit of a paid-for meeting", () => {
  const ROWS: Array<[string, unknown, unknown]> = [
    ["the limit and a name", { kind: "credits", limit: 600, payer: NAME }, { kind: "credits", limit: 600, payer: NAME }],
    ["a never-paid limit and a name", { kind: "credits", limit: 0, payer: NAME }, { kind: "credits", limit: 0, payer: NAME }],
    ["a payer that is not a name", { kind: "credits", limit: 600, payer: "" }, undefined],
    ["a payer that is a number", { kind: "credits", limit: 600, payer: 7 }, undefined],
    ["no payer: today's", { kind: "credits", limit: 600 }, { kind: "credits", limit: 600 }],
  ];
  for (const [name, value, want] of ROWS) {
    it(`photoLimitOf: ${name}`, () => {
      expect(photoLimitOf(Object.assign(new Error("x"), { photoLimit: value }))).toStrictEqual(want);
    });
  }

  it("photoLimitText names the account, en and nb; no number, no Top up", () => {
    expect(photoLimitText(PAID_LIMIT, makeT("en"))).toBe(LIMIT_EN);
    expect(photoLimitText(PAID_LIMIT, nbT, "nb")).toBe(LIMIT_NB);
    expect(photoLimitText({ kind: "credits", limit: 600 } as PhotoLimit, makeT("en"))).toBe("Photo not added. Top up to add more photos.");
  });

  it("the photo list: the words and no \"Top up\", while an own meeting's refused photo keeps its button", () => {
    renderInShell(<VisualsSection onCamera={vi.fn()} onScreenshot={vi.fn()} entries={[
      failed(PAID_LIMIT, "a"), failed({ kind: "credits", limit: 600 } as PhotoLimit, "b"),
    ]} enabled onImage={() => true} onBuyPhotos={vi.fn()} />);
    const [paid, own] = screen.getAllByRole("listitem");
    expect(within(paid).getByText(LIMIT_EN)).toBeTruthy();
    expect(within(paid).queryByRole("button")).toBeNull();
    expect(within(own).getByRole("button", { name: "Top up" })).toBeTruthy();
  });

  it("the panel's Images tab: the same words, no button", () => {
    const images = { notice: null, sending: [], take: vi.fn(), paste: vi.fn() };
    render(<PanelImages visuals={visualsOf([failed(PAID_LIMIT, "a")])} enabled images={images} t={makeT("en")} />);
    expect(screen.getAllByRole("listitem").map((li) => li.lastElementChild!.textContent)).toEqual([LIMIT_EN]);
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
  });

  it("visual.txt and meeting.json keep today's failed photo and never hold the name", () => {
    const entry = failed(PAID_LIMIT);
    expect(formatVisualLine(entry)).toBe("[14:30:00] photo_07.png: (not added — no credits left)\n");
    expect(JSON.stringify(visualsProvenance([entry]))).not.toContain(NAME);
  });
});

describe("the end note of a paid-for meeting the server ended at the limit", () => {
  const props = {
    folderName: "2026-12-03 0900 Weekly", durationSeconds: 3660, summaries: [], sourceLang: "no",
    assists: [], onOpenAssist: vi.fn(), onClose: vi.fn(), endReason: "max_duration",
  };

  it("names the account, with no Top up, at a minus limit and at 0", () => {
    for (const limit of [600, 0]) {
      renderInShell(<RecapModal {...props} creditsStop={{ limit, minute: 10, payer: NAME } as never} />);
      expect(screen.getByText(ENDED_EN), String(limit)).toBeTruthy();
      expect(document.body.textContent, String(limit)).not.toMatch(TOP_UP);
      expect(document.body.textContent, String(limit)).not.toMatch(/−600|your credits/);
      cleanup();
    }
  });

  it("nb: the authored sentence", () => {
    renderInShell(<RecapModal {...props} creditsStop={{ limit: 600, minute: 10, payer: NAME } as never} />, nbShell());
    expect(screen.getByText(ENDED_NB)).toBeTruthy();
  });

  it("an own meeting's end note is today's", () => {
    renderInShell(<RecapModal {...props} creditsStop={{ limit: 600, minute: 10 }} />);
    expect(screen.getByText("Recording stopped at −600 credits. Top up to record again.")).toBeTruthy();
  });
});

describe("the words in en and nb (nb authored, not registered)", () => {
  const EN: Array<[string, string]> = [
    ["capture.balance.paidBy", "Paid by {name}"],
    ["capture.visual.creditsLimitPayer", "Photo not added. {name}'s credits are used up."],
    ["capture.recap.endedCreditsPayer", "Recording stopped: {name}'s credits are used up."],
  ];
  const NB: Array<[string, string]> = [
    ["capture.balance.paidBy", "Betalt av {name}"],
    ["capture.visual.creditsLimitPayer", "Bildet ble ikke lagt til. Kredittene til {name} er brukt opp."],
    ["capture.recap.endedCreditsPayer", "Opptaket stoppet: kredittene til {name} er brukt opp."],
  ];
  it("en.ts and nb.ts hold each, key for key", () => {
    for (const [key, words] of EN) expect(en[key as MessageKey], key).toBe(words);
    for (const [key, words] of NB) expect(nb[key as MessageKey], key).toBe(words);
  });

  it("no line in either file names the mechanism", () => {
    for (const [key] of EN) {
      expect(String(en[key as MessageKey]), `en ${key}`).toMatch(/\{name\}/);
      expect(String(nb[key as MessageKey]), `nb ${key}`).toMatch(/\{name\}/);
      expect(`${en[key as MessageKey]} ${nb[key as MessageKey]}`).not.toMatch(/payer|member|link|\bpot\b|paid_by|account|konto/i);
    }
  });
});
