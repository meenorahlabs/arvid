// Plain words for the three refusals a Start on an Arvid account can get (401
// the key is not valid, 402 the account does not have enough credits, or the
// credits that pay for its meetings can't be used right now, 403 the account is
// paused). Every other status keeps the core's own text.
import { refusedPayer } from "./createTap";

export function accountStartWords(status: number): string | null {
  switch (status) {
    case 401: return "This computer is no longer connected to the Arvid account.";
    case 402: return "Not enough credits to start a meeting. Top up in Billing.";
    case 403: return "The Arvid account is paused.";
    default: return null;
  }
}

/** The line for a Start refused because the credits that pay for the meetings can't be used (en.ts's capture.balance.startPayer). */
export function payerStartWords(name: string): string {
  return `${name}'s credits can't be used right now. Ask ${name}.`;
}

/** The kept name when `error` is exactly that name's line, else null. */
export function payerRefusedStart(error: string | null): string | null {
  const name = refusedPayer();
  return name !== null && error === payerStartWords(name) ? name : null;
}

/** Rust's refusal of `arvid_account_get` on a website setup without the computer's key (arvid_account.rs). Kept as it is:
 *  the trace's reason word and the plain-line list read it; only the meeting screen shows other words for it. */
export const NOT_CONNECTED_LINE = "This computer is not connected to the Arvid account. Press Connect in Settings";

/** A Start refused because this computer is not connected (Rust's line: `not`) or no longer is (the 401's line:
 *  `noLonger`), so the meeting screen shows a Connect button with it; null for every other line. */
export function notConnectedToStart(error: string | null): "not" | "noLonger" | null {
  if (error === NOT_CONNECTED_LINE) return "not";
  return error !== null && error === accountStartWords(401) ? "noLonger" : null;
}

/** True for exactly the 402's line, so the meeting screen can put "Top up" beside it. */
export function noCreditsToStart(error: string | null): boolean {
  return error !== null && error === accountStartWords(402);
}
