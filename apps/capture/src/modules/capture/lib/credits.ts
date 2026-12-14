// The credits of an Arvid account meeting, as the creation answer's `credits`
// block gives them: `left` (the account's credits when the meeting started, it
// may be below 0), `minute` and `photo` (what a minute and a photo cost) and
// `limit` (how far below 0 the meeting may go). The block is read strictly: a
// value that is not exactly those four whole numbers in range is no block, and
// the meeting's line stays the minutes-and-photos one. The credits are what a
// meeting shows first; the minutes are help after them: the credits divided by
// the block's `minute`, rounded down (below 0 too). Pure: no import, so the
// panel may import it too.

export const LEFT_MAX = 1_000_000_000;
export const RATE_MAX = 1000;
export const LIMIT_MAX = 100_000;
/** The credits within which `stopAtLimit` counts a meeting as ended at its limit. */
export const NEAR_LIMIT = 100;
const MINUTE = 60_000;

export interface CreditBlock {
  left: number;
  minute: number;
  photo: number;
  limit: number;
  /** The shown name of the account whose credits the meeting uses, sent only when that is not the person's own. */
  payer?: string;
}

/** The block plus what the holder counts for it: `photosAtStart` is the photos left in the creation answer,
 *  `photosSeen` the newest photos left a described photo's answer gave, and `shift` (never above 0) the
 *  move a refusal at the limit made so that the figure reads the limit. */
export interface CreditFigures extends CreditBlock {
  photosAtStart: number;
  photosSeen: number;
  shift: number;
}

/** The meeting's credits now: the answer's `left`, less `minute` for each whole minute run since `at`, less `photo` for
 *  each photo the photos left went down by (a raise adds them back), plus the shift a refusal set; never below -limit. */
export function creditsFigure(c: CreditFigures, at: number, now: number): number {
  const minutes = Math.floor(Math.max(0, now - at) / MINUTE);
  const raw = c.left + c.shift - c.minute * minutes - c.photo * (c.photosAtStart - c.photosSeen);
  return Math.max(-c.limit, raw) + 0;
}

/** The credits as whole minutes at `rate` credits a minute, rounded toward minus infinity; never -0. */
export function minutesShown(credits: number, rate: number): number {
  return Math.floor(credits / rate) + 0;
}

/** The minutes left before the minus limit, at least 0; never -0. */
export function minutesMore(credits: number, limit: number, rate: number): number {
  return Math.max(0, Math.floor((credits + limit) / rate)) + 0;
}

/** True within NEAR_LIMIT credits of -limit, the end included. */
export function nearLimit(figure: number, limit: number): boolean {
  return figure <= NEAR_LIMIT - limit;
}

/** A whole number in the locale's grouping, a minus written as U+2212. */
export function formatCredits(n: number, locale: string): string {
  return (n < 0 ? "−" : "") + new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.abs(n));
}

/** `{ limit, minute }` (with `payer` when the block has one) when the meeting server ended a credits meeting at its
 *  minus limit: the end reason is exactly `max_duration` and the figure at `endedAt` is within NEAR_LIMIT of -limit.
 *  Else null. */
export function stopAtLimit(
  balance: { at: number; credits?: CreditFigures } | null,
  endReason: string | null,
  endedAt: number,
): { limit: number; minute: number; payer?: string } | null {
  if (endReason !== "max_duration" || !balance?.credits) return null;
  const c = balance.credits;
  if (!nearLimit(creditsFigure(c, balance.at, endedAt), c.limit)) return null;
  return c.payer === undefined ? { limit: c.limit, minute: c.minute } : { limit: c.limit, minute: c.minute, payer: c.payer };
}

const KEYS = ["left", "minute", "photo", "limit"];

/** The longest payer name, in characters. */
export const PAYER_MAX = 200;

/** A payer's name as the server sent it: 1 to PAYER_MAX characters, not only white space, no control character.
 *  Never trimmed or shortened. Else null. */
export function readPayerName(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 1 || value.length > PAYER_MAX) return null;
  if (value.trim() === "" || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

function whole(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

/** The block of a creation answer's `credits` value (the four numbers, and `payer` when it is a name), or null for
 *  anything that is not exactly one. Never throws. */
export function readCreditsBlock(value: unknown): CreditBlock | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const keys = Object.keys(value);
    const paid = keys.includes("payer");
    if (keys.length !== KEYS.length + (paid ? 1 : 0) || !KEYS.every((k) => keys.includes(k))) return null;
    const v = value as Record<string, unknown>;
    const { left, minute, photo, limit } = v;
    if (!whole(left, -LEFT_MAX, LEFT_MAX) || !whole(minute, 1, RATE_MAX) || !whole(photo, 1, RATE_MAX) || !whole(limit, 0, LIMIT_MAX)) return null;
    if (!paid) return { left, minute, photo, limit };
    const payer = readPayerName(v.payer);
    return payer === null ? null : { left, minute, photo, limit, payer };
  } catch {
    return null;
  }
}
