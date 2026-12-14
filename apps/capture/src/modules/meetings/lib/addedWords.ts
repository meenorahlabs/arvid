// What the Meetings screen says about a file added as a sound file: the short word of its state for a row of the list, and
// the box on its page with its title, its sentences and the ways on. The words are the same as Capture's for the same state.
import type { AddedState } from "@/shell/contract";
import type { Locale, MessageKey, Translate } from "@/shell/services";
import { formatNumber } from "./format";

export type Way = "topUp" | "account" | "own" | "again";

export interface Box {
  title: string;
  /** The sentences under the title, in order. */
  lines: string[];
  /** The bar under them: the sound's percent, or `run` while the text is written. */
  bar: { percent: number } | "run" | null;
  /** The box is a warning: the file has stopped. */
  stopped: boolean;
  ways: Way[];
}

/** One state in a few words, for the list; nothing for a finished file. */
export function shortWords(state: AddedState, t: Translate): string | null {
  switch (state.at) {
    case "waiting": return t("meetings.added.waiting");
    case "working": return state.step === "sending" ? t("meetings.added.sending", { p: state.sent }) : t("meetings.added.writing");
    case "stopped": return t(state.again ? "meetings.added.noYet" : "meetings.added.none");
    case "done": return null;
  }
}

const SENTENCE: Partial<Record<string, MessageKey>> = {
  payment_due: "meetings.added.paymentDue", offline: "meetings.added.offline", unreachable: "meetings.added.unreachable",
  none_yet: "meetings.added.closed", busy: "meetings.added.busy", failed: "meetings.added.failed", not_offered: "meetings.added.failed",
  unsure: "meetings.added.unsure", not_connected: "meetings.added.notConnected", paused: "meetings.added.paused",
  unreadable: "meetings.added.unreadable", kind: "meetings.added.unreadable", no_speech: "meetings.added.noSpeech",
  too_long: "meetings.added.tooLong", language: "meetings.added.language",
};

/** The box for a file that is not finished; null for a finished one. `before` is the name of the file written first. */
export function boxOf(state: AddedState, t: Translate, locale: Locale, before: string | null): Box | null {
  switch (state.at) {
    case "done": return null;
    case "waiting":
      return {
        title: t("meetings.added.waiting"), stopped: false, bar: null, ways: [],
        lines: [before === null ? t("meetings.added.keepOpen") : t("meetings.added.waitingText", { a: before })],
      };
    case "working":
      return {
        title: shortWords(state, t) ?? "", stopped: false, ways: [], lines: [t("meetings.added.keepOpen")],
        bar: state.step === "sending" ? { percent: state.sent } : "run",
      };
    case "stopped": {
      const own = state.why === "payer" || (state.why === "credits" && state.payer !== undefined);
      const sentence = (): string => {
        if (own) {
          return state.payer ? t("meetings.added.payer", { payer: state.payer }) : t("meetings.added.payerNone");
        }
        if (state.why === "credits") {
          if (state.needs === undefined) return t("meetings.added.unsure");
          const n = formatNumber(state.needs, locale);
          return state.has === undefined ? t("meetings.added.needsOnly", { n }) : t("meetings.added.needs", { n, h: formatNumber(state.has, locale) });
        }
        if (state.why === "too_large") return t("meetings.added.tooLarge");
        return t(SENTENCE[state.why] ?? "meetings.added.unsure");
      };
      // Too few credits are topped up; a payment waiting or a paused account is met on the account's own page.
      const account = state.why === "payment_due" || state.why === "paused";
      const pay = state.why === "credits" && !own;
      const ways: Way[] = !state.again ? [] : own ? ["own", "again"] : pay ? ["topUp", "again"] : account ? ["account", "again"] : ["again"];
      return {
        title: t(state.again ? "meetings.added.noYet" : "meetings.added.none"), stopped: true, bar: null, ways,
        lines: [state.again ? `${sentence()} ${t("meetings.added.saved")}` : sentence()],
      };
    }
  }
}
