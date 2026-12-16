// The plain words for a refused Start on an Arvid account. 402 is an account
// with nothing left to start on (control and the meeting server refuse a new
// meeting at 0 credits or below with 402), on every account, a credits block
// read or not: "Not enough credits to start a meeting. Top up in Billing.";
// 401 and 403 keep their words; every other status keeps the core's text.
// `noCreditsToStart` tells the meeting screen an error line is exactly that
// 402's, so it can put "Top up" beside it; the meeting screen's own copy of
// the line (`capture.balance.startNoCredits`) is the same sentence.
import { describe, expect, it } from "vitest";
import { NOT_CONNECTED_LINE, accountStartWords, noCreditsToStart, notConnectedToStart } from "@/modules/capture/activity/direct/accountStartWords";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const NO_CREDITS = "Not enough credits to start a meeting. Top up in Billing.";
const NB_NO_CREDITS = "Ikke nok kreditter til å starte et møte. Fyll på under Betaling.";

describe("accountStartWords", () => {
  it("402: not enough credits to start a meeting", () => {
    expect(accountStartWords(402)).toBe(NO_CREDITS);
  });

  it("401 and 403 keep today's words", () => {
    expect(accountStartWords(401)).toBe("This computer is no longer connected to the Arvid account.");
    expect(accountStartWords(403)).toBe("The Arvid account is paused.");
  });

  it("every other status keeps the core's text", () => {
    for (const status of [200, 400, 404, 409, 429, 500, 503]) expect(accountStartWords(status), String(status)).toBeNull();
  });
});

describe("noCreditsToStart", () => {
  it("is true for exactly the 402's words", () => {
    expect(noCreditsToStart(NO_CREDITS)).toBe(true);
    expect(noCreditsToStart(accountStartWords(402))).toBe(true);
  });

  it("is false for 401's and 403's words, the core's text, the old words, a cut line, a padded line, an empty one and none", () => {
    for (const error of [
      accountStartWords(401), accountStartWords(403), "Event creation failed (402)",
      "The Arvid account has no minutes left. Top up to start a meeting.",
      "The Arvid account has no credits left. Top up to start a meeting.",
      "Not enough credits to start a meeting.", ` ${NO_CREDITS}`, `${NO_CREDITS} `, "", null,
    ]) {
      expect(noCreditsToStart(error), String(error)).toBe(false);
    }
  });
});

describe("the words on the meeting screen", () => {
  it("the code's line and en.ts's are the same sentence; nb.ts holds the Norwegian", () => {
    expect(en["capture.balance.startNoCredits" as MessageKey]).toBe(NO_CREDITS);
    expect(en["capture.balance.startNoCredits" as MessageKey]).toBe(accountStartWords(402));
    expect(nb["capture.balance.startNoCredits" as MessageKey]).toBe(NB_NO_CREDITS);
  });

  it("a refusal carries no number and no help", () => {
    for (const words of [accountStartWords(402), en["capture.balance.startNoCredits" as MessageKey], nb["capture.balance.startNoCredits" as MessageKey]]) {
      expect(words).not.toMatch(/\d|about|omtrent|minut/);
    }
  });
});

describe("notConnectedToStart", () => {
  it("Rust's refusal is `not`, the 401's line is `noLonger`, every other line and none is null", () => {
    expect(NOT_CONNECTED_LINE).toBe("This computer is not connected to the Arvid account. Press Connect in Settings");
    expect(notConnectedToStart(NOT_CONNECTED_LINE)).toBe("not");
    expect(notConnectedToStart("This computer is no longer connected to the Arvid account.")).toBe("noLonger");
    for (const e of [NO_CREDITS, "The Arvid account is paused.", "Event creation failed (401)", "", null]) expect(notConnectedToStart(e), String(e)).toBeNull();
  });
});
