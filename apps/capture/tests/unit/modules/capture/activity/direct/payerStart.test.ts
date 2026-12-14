// The words of a Start refused because the credits that pay for the
// account's meetings can't be used right now. The dispatcher's line is the
// code's English "{name}'s credits can't be used right now. Ask {name}.",
// en.ts's capture.balance.startPayer with the name in both places, so the
// screen can draw it in the person's language. payerRefusedStart answers the
// name for exactly that line of the name the create tap kept, and null for
// every other line, so the button sits beside nothing else. The button's
// words and the line shown while the next Start will use the person's own
// credits, en and nb; none names the mechanism or a reason.
import { beforeEach, describe, expect, it } from "vitest";
import { accountStartWords, noCreditsToStart, payerRefusedStart, payerStartWords } from "@/modules/capture/activity/direct/accountStartWords";
import * as tap from "@/modules/capture/activity/direct/createTap";
import { makeT } from "@/shell/services";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const NAME = "Kari Nordmann";
const LINE = "Kari Nordmann's credits can't be used right now. Ask Kari Nordmann.";
const NO_CREDITS = "Not enough credits to start a meeting. Top up in Billing.";

/** The create tap's reading of a refused create naming `name`. */
async function kept(name: string) {
  const real = async () => new Response(JSON.stringify({ error: "payer_unavailable", message: "x", payer: name }), { status: 402 });
  await tap.makeCreateTap(real as unknown as typeof fetch, () => {})("https://gw.example.test/api/events", { method: "POST", body: "{}" });
}

beforeEach(() => { tap._resetCreateTapForTests?.(); });

describe("payerStartWords", () => {
  it("names the account twice, in the code's English", () => {
    expect(payerStartWords(NAME)).toBe(LINE);
  });

  it("is en.ts's capture.balance.startPayer with the name filled in", () => {
    expect(makeT("en")("capture.balance.startPayer" as MessageKey, { name: NAME })).toBe(payerStartWords(NAME));
  });

  it("is never the 402's own line, so Top up never sits beside it", () => {
    expect(noCreditsToStart(payerStartWords(NAME))).toBe(false);
    expect(accountStartWords(402)).toBe(NO_CREDITS);
  });
});

describe("payerRefusedStart", () => {
  it("the line of the name the tap kept: that name", async () => {
    await kept(NAME);
    expect(payerRefusedStart(LINE)).toBe(NAME);
  });

  const NOT: Array<[string, string | null]> = [
    ["no line", null],
    ["the 402's own line", NO_CREDITS],
    ["the line padded", ` ${LINE}`],
    ["the line cut", "Kari Nordmann's credits can't be used right now."],
    ["another name's line", "Ola Hansen's credits can't be used right now. Ask Ola Hansen."],
    ["Arvid's own failure", "Arvid could not start the meeting. Try Start again."],
  ];
  for (const [name, error] of NOT) {
    it(`${name}: null`, async () => {
      await kept(NAME);
      expect(payerRefusedStart(error)).toBeNull();
    });
  }

  it("no name kept: null for the line too", () => {
    expect(payerRefusedStart(LINE)).toBeNull();
  });
});

describe("the words in en and nb (nb authored, not registered)", () => {
  const EN: Array<[string, string]> = [
    ["capture.balance.startPayer", "{name}'s credits can't be used right now. Ask {name}."],
    ["capture.balance.useOwnCredits", "Use my own credits for this meeting"],
    ["capture.balance.ownCreditsNext", "This meeting will use your own credits."],
  ];
  const NB: Array<[string, string]> = [
    ["capture.balance.startPayer", "Kredittene til {name} kan ikke brukes akkurat nå. Spør {name}."],
    ["capture.balance.useOwnCredits", "Bruk mine egne kreditter til dette møtet"],
    ["capture.balance.ownCreditsNext", "Dette møtet bruker dine egne kreditter."],
  ];
  it("en.ts and nb.ts hold each, key for key", () => {
    for (const [key, words] of EN) expect(en[key as MessageKey], key).toBe(words);
    for (const [key, words] of NB) expect(nb[key as MessageKey], key).toBe(words);
  });

  it("no line in either file names the mechanism or a reason", () => {
    for (const [key] of EN) {
      expect(en[key as MessageKey], `en ${key}`).toBeDefined();
      expect(nb[key as MessageKey], `nb ${key}`).toBeDefined();
      expect(`${en[key as MessageKey]} ${nb[key as MessageKey]}`).not.toMatch(/payer|member|link|\bpot\b|paid_by|account|konto|used up|overdue|invoice|switched off|brukt opp|faktura|stengt/i);
    }
  });
});
