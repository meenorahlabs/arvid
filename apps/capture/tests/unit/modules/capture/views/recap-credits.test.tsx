/* @vitest-environment jsdom */
// The recap of a credits meeting the meeting server ended at the minus limit:
// the end reason max_duration with the figure within 100 credits of −limit at
// the end (`stopAtLimit`, which hands back the limit and the block's minute
// rate) gives "Recording stopped at −600 credits. Top up to record again."
// (the limit in credits, grouped, never divided); a never-paid account
// (limit 0) reads "Recording stopped: your credits are used up. …". Any
// other end (an operator's stop, idle, stt_lost, max_duration with credits
// well above the limit, such as the two-hour cap), or a meeting without a
// credits block, is today's recap.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { RecapModal } from "@/modules/capture/views/recap-modal";
import { stopAtLimit } from "@/modules/capture/lib/credits";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const AT = Date.UTC(2026, 10, 30, 9, 0, 0);
const MIN = 60_000;
const C = { left: 2170, minute: 10, photo: 10, limit: 600, photosAtStart: 277, photosSeen: 277, shift: 0 };
const b = (change: Partial<typeof C> = {}) => ({ at: AT, credits: { ...C, ...change } });

afterEach(() => { cleanup(); });

describe("stopAtLimit", () => {
  const ROWS: Array<[string, { at: number; credits?: typeof C } | null, string | null, number, { limit: number; minute: number } | null]> = [
    ["max_duration at the limit", b({ left: 10 }), "max_duration", 61 * MIN, { limit: 600, minute: 10 }],
    ["max_duration 100 above the limit", b({ left: 0 }), "max_duration", 50 * MIN, { limit: 600, minute: 10 }],
    ["max_duration 101 above the limit", b({ left: 1 }), "max_duration", 50 * MIN, null],
    ["max_duration after a refusal at the limit", b({ left: 25, photosAtStart: 62, photosSeen: 61, shift: -595 }), "max_duration", 3 * MIN, { limit: 600, minute: 10 }],
    ["max_duration with credits well above it (the two-hour cap)", b(), "max_duration", 120 * MIN, null],
    ["a never-paid account at 0", b({ left: 10, limit: 0 }), "max_duration", 5 * MIN, { limit: 0, minute: 10 }],
    ["another rate: 12 a minute", b({ left: 10, minute: 12 }), "max_duration", 61 * MIN, { limit: 600, minute: 12 }],
    ["idle at the limit", b({ left: 10 }), "idle", 61 * MIN, null],
    ["stt_lost at the limit", b({ left: 10 }), "stt_lost", 61 * MIN, null],
    ["an operator's stop at the limit (no reason)", b({ left: 10 }), null, 61 * MIN, null],
    ["no credits block", { at: AT }, "max_duration", 61 * MIN, null],
    ["no figures", null, "max_duration", 61 * MIN, null],
  ];
  for (const [name, balance, reason, ended, want] of ROWS) {
    it(`${name} → ${JSON.stringify(want)}`, () => {
      expect(stopAtLimit(balance, reason, AT + ended)).toEqual(want);
    });
  }
});

describe("RecapModal with the stop at the limit", () => {
  const props = {
    folderName: "2026-11-30 0900 Weekly", durationSeconds: 3660, summaries: [], sourceLang: "no",
    assists: [], onOpenAssist: vi.fn(), onClose: vi.fn(),
  };

  it("limit 600: recording stopped at −600 credits", () => {
    renderInShell(<RecapModal {...props} endReason="max_duration" creditsStop={{ limit: 600, minute: 10 }} />);
    expect(screen.getByText("Recording stopped at −600 credits. Top up to record again.")).toBeTruthy();
  });

  it("limit 1000, grouped: −1,000 credits", () => {
    renderInShell(<RecapModal {...props} endReason="max_duration" creditsStop={{ limit: 1000, minute: 10 }} />);
    expect(screen.getByText("Recording stopped at −1,000 credits. Top up to record again.")).toBeTruthy();
  });

  it("limit 600 at 12 a minute: still −600 credits (the limit is never divided)", () => {
    renderInShell(<RecapModal {...props} endReason="max_duration" creditsStop={{ limit: 600, minute: 12 }} />);
    expect(screen.getByText("Recording stopped at −600 credits. Top up to record again.")).toBeTruthy();
    expect(screen.queryByText(/minute|about|−50/)).toBeNull();
  });

  it("a limit of 5 credits: −5 credits, never the used-up words", () => {
    renderInShell(<RecapModal {...props} endReason="max_duration" creditsStop={{ limit: 5, minute: 10 }} />);
    expect(screen.getByText("Recording stopped at −5 credits. Top up to record again.")).toBeTruthy();
    expect(screen.queryByText(/used up/)).toBeNull();
  });

  it("a never-paid account (limit 0): your credits are used up, never \"−0\" or \"0 credits\"", () => {
    renderInShell(<RecapModal {...props} endReason="max_duration" creditsStop={{ limit: 0, minute: 10 }} />);
    expect(screen.getByText("Recording stopped: your credits are used up. Top up to record again.")).toBeTruthy();
    expect(screen.queryByText(/−0|stopped at 0/)).toBeNull();
  });

  it("without the stop: max_duration has no notice, stt_lost says Arvid lost the connection", () => {
    renderInShell(<RecapModal {...props} endReason="max_duration" />);
    expect(screen.queryByText(/Recording stopped/)).toBeNull();
    expect(screen.queryByText(/lost the connection/)).toBeNull();
    cleanup();
    renderInShell(<RecapModal {...props} endReason="stt_lost" creditsStop={null} />);
    expect(screen.getByText("The meeting ended because Arvid lost the connection. What was said until then is saved.")).toBeTruthy();
  });

  it("the words in en and nb, and the Norwegian recap with the locale's grouping", () => {
    expect(en["capture.recap.endedCreditsLimit" as MessageKey]).toBe("Recording stopped at {credits} credits. Top up to record again.");
    expect(en["capture.recap.endedCreditsUsed" as MessageKey]).toBe("Recording stopped: your credits are used up. Top up to record again.");
    expect(nb["capture.recap.endedCreditsLimit" as MessageKey]).toBe("Opptaket stoppet ved {credits} kreditter. Fyll på for å ta opp igjen.");
    expect(nb["capture.recap.endedCreditsUsed" as MessageKey]).toBe("Opptaket stoppet: kredittene dine er brukt opp. Fyll på for å ta opp igjen.");
    const t = (key: MessageKey, params?: Record<string, string | number>) =>
      (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
    const exact = { normalizer: (s: string) => s.trim() };
    for (const [limit, words] of [
      [600, "Opptaket stoppet ved −600 kreditter. Fyll på for å ta opp igjen."],
      [100_000, "Opptaket stoppet ved −100 000 kreditter. Fyll på for å ta opp igjen."],
      [0, "Opptaket stoppet: kredittene dine er brukt opp. Fyll på for å ta opp igjen."],
    ] as Array<[number, string]>) {
      renderInShell(<RecapModal {...props} endReason="max_duration" creditsStop={{ limit, minute: 10 }} />, { shell: stubShell({ locale: "nb", t }) });
      expect(screen.getByText(words, exact), String(limit)).toBeTruthy();
      cleanup();
    }
  });
});
