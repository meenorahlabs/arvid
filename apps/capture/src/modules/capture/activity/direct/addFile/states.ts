// What the platform's answers mean for the person: the states a file ends in, and how a refused create or a failed file
// is told apart. Pure; no call is made here.
import type { AddedState, AddedWhy } from "@/shell/contract";
import { readPayerName } from "@/modules/capture/lib/credits";
import type { Reply } from "./wire";

export type Outcome = Extract<AddedState, { at: "done" | "stopped" }>;

/** Sending the file again can't change these. */
const FINAL = new Set<AddedWhy>(["kind", "too_large", "too_long", "language", "unreadable", "no_speech"]);

/** The refusals whose sentence says or implies "You have not paid". For a file that may have been paid for, they are told as unsure. */
export const NOT_PAID = new Set<AddedWhy>(["failed", "not_offered", "kind", "too_large", "too_long", "language"]);

export function stopped(why: AddedWhy, online: boolean, extra: { needs?: number; has?: number; payer?: string } = {}): Outcome {
  const word = why === "unreachable" && !online ? "offline" : why;
  return { at: "stopped", why: word, again: !FINAL.has(word), ...extra };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const whole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** `needs` and `has`, or `payer` when somebody else pays. */
function credits(body: Record<string, unknown>): { needs?: number; has?: number; payer?: string } {
  const out: { needs?: number; has?: number; payer?: string } = {};
  if (whole(body.needs)) out.needs = body.needs;
  const payer = body.payer === undefined ? null : readPayerName(body.payer);
  if (payer !== null) out.payer = payer; else if (whole(body.has)) out.has = body.has;
  return out;
}

/** The refusal a create got, as the state the file stops in; "retry" for no answer or a 5xx, which is asked again. */
export function createRefusal(r: Reply | null, online: boolean): Outcome | "retry" {
  if (r === null || r.status >= 500) return "retry";
  const body = isObject(r.json) ? r.json : {};
  const error = typeof body.error === "string" ? body.error : "";
  const stop = (why: AddedWhy, extra = {}) => stopped(why, online, extra);
  switch (r.status) {
    case 401: return stop("not_connected");
    case 423: return stop("unreachable");
    case 402:
      if (error === "file_credits") return stop("credits", credits(body));
      if (error === "payer_unavailable") { const payer = readPayerName(body.payer); return stop("payer", payer === null ? {} : { payer }); }
      return stop(error === "payment_due" ? "payment_due" : "failed");
    case 403: return stop(error === "files_not_offered" ? "not_offered" : "paused");
    case 409: return stop(error === "file_busy" ? "busy" : "failed");
    case 400: return stop(error === "file_kind" ? "kind" : error === "file_too_long" ? "too_long" : error === "file_too_large" ? "too_large" : "failed");
    case 422: return stop(error === "language_not_offered" ? "language" : "failed");
    default: return stop("failed");
  }
}

export type StateRead =
  | { is: "none" }
  | { is: "gone" }
  | { is: "working" }
  | { is: "done" }
  | { is: "failed"; outcome: (online: boolean) => Outcome };

/** What the state call said. No usable answer (the network, a 5xx, a body of another shape) is `none`. */
export function readState(r: Reply | null): StateRead {
  if (r === null) return { is: "none" };
  if (r.status === 404) return { is: "gone" };
  if (r.status !== 200 || !isObject(r.json)) return { is: "none" };
  const body = r.json;
  if (body.state === "working") return { is: "working" };
  if (body.state === "done") return { is: "done" };
  if (body.state !== "failed") return { is: "none" };
  const reason = body.reason;
  return {
    is: "failed",
    outcome: (online) =>
      reason === "unreadable" || reason === "no_speech" || reason === "too_long" ? stopped(reason, online)
      : reason === "credits" ? stopped("credits", online, credits(body))
      : stopped("failed", online),
  };
}
