/* @vitest-environment jsdom */
// Credits first on a credits meeting. Every state of the meeting line, in en
// and in nb, opens with the credit figure and its word ("credits left",
// "credits", one: "credit"; "kreditter igjen", "kreditter", one: "kreditt"),
// the minutes appear only as "about … min" / "omtrent … min" help at one
// minute's worth or more, and no minutes word stands where the credits now
// are ("min left", "min over", "used your minutes", …), in the text, every
// title and every aria-label. Both end notes and the 402 line say credits,
// with no help. A photo refused at the limit keeps its words: no number, no
// help. Every key named for credits holds no minutes-only words in either
// language.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { BalanceLine } from "@/modules/capture/views/balance";
import { RecapModal } from "@/modules/capture/views/recap-modal";
import { accountStartWords } from "@/modules/capture/activity/direct/accountStartWords";
import { photoLimitText, type PhotoLimit } from "@/modules/capture/lib/visualContext";
import { makeT } from "@/shell/services";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const AT = new Date(2026, 10, 30, 9, 0, 0).getTime();
const MIN = 60_000;
const C = { left: 2170, minute: 10, photo: 10, limit: 600, photosAtStart: 277, photosSeen: 277, shift: 0 };
const nbT = (key: MessageKey, params?: Record<string, string | number>) =>
  (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
const SHELLS: Array<["en" | "nb", (() => { shell: ReturnType<typeof stubShell> }) | undefined]> = [
  ["en", undefined],
  ["nb", () => ({ shell: stubShell({ locale: "nb", t: nbT }) })],
];
// A never-paid line under one minute's worth is the credits alone, then Top up.
const OPENS = {
  en: /^−?\d[\d,]* credits?( left)?( · |Top up)/,
  nb: /^−?\d[\d ]* kreditt(er)?( igjen)?( · |Fyll på)/,
};
const HELP = /about|omtrent/;
const MINUTES_WORDS = /min left|min over|minutes? over|minutes? left|used your minutes|minutes are used up|min igjen|minuttene dine|minutter over|minutter igjen|ingen minutter/;

/** What a person reads: the text, and every title and aria-label. */
function visible(): string {
  const parts = [document.body.textContent ?? ""];
  for (const el of Array.from(document.body.querySelectorAll("[title], [aria-label]"))) {
    parts.push(el.getAttribute("title") ?? "", el.getAttribute("aria-label") ?? "");
  }
  return parts.join(" | ");
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("credits first on a credits meeting", () => {
  const LINE_STATES: Array<[name: string, change: Partial<typeof C>, elapsed: number, help: boolean]> = [
    ["one minute's worth or more", {}, 0, true],
    ["exactly one minute's worth", { left: 10 }, 0, true],
    ["under one minute, paid", { left: 9 }, 0, false],
    ["one credit, paid", { left: 1 }, 0, false],
    ["exactly 0, paid", { left: 10 }, MIN, false],
    ["never paid, under one minute", { left: 5, limit: 0 }, 0, false],
    ["never paid at 0", { left: 10, limit: 0 }, 5 * MIN, false],
    ["below 0", { left: -125 }, 0, false],
    ["minus one", { left: -1 }, 0, false],
    ["inside the last minute", { left: -591 }, 0, false],
    ["at the limit", { left: 10 }, 61 * MIN, false],
  ];

  for (const [language, shell] of SHELLS) {
    it(`${language}: every state of the meeting line opens with the credits; help only at one minute's worth or more`, () => {
      for (const [name, change, elapsed, help] of LINE_STATES) {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        vi.setSystemTime(AT + elapsed);
        renderInShell(<BalanceLine balance={{ balanceMin: 277, at: AT, photos: 277, credits: { ...C, ...change } }} onBuyPhotos={vi.fn()} />, shell?.());
        const text = visible();
        expect(text, name).toMatch(OPENS[language]);
        expect(text, name).not.toMatch(MINUTES_WORDS);
        expect(HELP.test(text), `${name}: help`).toBe(help);
        cleanup();
        vi.useRealTimers();
      }
    });

    it(`${language}: both end notes say credits, with no help`, () => {
      const props = {
        folderName: "2026-11-30 0900 Weekly", durationSeconds: 3660, summaries: [], sourceLang: "no",
        assists: [], onOpenAssist: vi.fn(), onClose: vi.fn(), endReason: "max_duration",
      };
      for (const stop of [{ limit: 600, minute: 10 }, { limit: 0, minute: 10 }]) {
        renderInShell(<RecapModal {...props} creditsStop={stop} />, shell?.());
        const text = visible();
        expect(text, JSON.stringify(stop)).toMatch(language === "en" ? /Recording stopped(: your credits| at −600 credits)/ : /Opptaket stoppet(: kredittene| ved −600 kreditter)/);
        expect(text, JSON.stringify(stop)).not.toMatch(MINUTES_WORDS);
        expect(text, JSON.stringify(stop)).not.toMatch(HELP);
        cleanup();
      }
    });

    it(`${language}: the 402 line says credits, with no help`, () => {
      const words = language === "en" ? accountStartWords(402) : nb["capture.balance.startNoCredits" as MessageKey];
      expect(words).toMatch(language === "en" ? /credits/ : /kreditter/);
      expect(words).not.toMatch(MINUTES_WORDS);
      expect(words).not.toMatch(HELP);
    });

    it(`${language}: a photo refused at the limit keeps its words, with no number and no help`, () => {
      const t = language === "en" ? makeT("en") : nbT;
      const want = language === "en" ? "Photo not added. Top up to add more photos." : "Bildet ble ikke lagt til. Fyll på for å ta flere bilder.";
      for (const limit of [600, 0, 100_000]) {
        const words = photoLimitText({ kind: "credits", limit } as PhotoLimit, t, language);
        expect(words, String(limit)).toBe(want);
        expect(words, String(limit)).not.toMatch(/\d/);
        expect(words, String(limit)).not.toMatch(HELP);
      }
    });
  }

  it("every key named for credits holds no minutes-only words, en and nb", () => {
    const keys = Object.keys(en).filter((k) => /credit/i.test(k)) as MessageKey[];
    expect(keys.length).toBeGreaterThanOrEqual(12);
    for (const key of keys) {
      expect(nb[key], `nb ${key}`).toBeDefined();
      expect(en[key], `en ${key}`).not.toMatch(MINUTES_WORDS);
      expect(nb[key], `nb ${key}`).not.toMatch(MINUTES_WORDS);
    }
  });
});
