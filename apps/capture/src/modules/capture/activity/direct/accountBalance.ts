// The open build's one holder of an Arvid account meeting's figures: the
// minutes and photos left the creation answer gave (`hours.balance_min`,
// `photos.left`), read once when the meeting is created, and the newest photos
// left a describe answer or a refusal gave since. Memory only: nothing here is
// traced or stored. The figures belong to one event; `useAccountBalance` shows
// them only while the account meeting that runs now is that event. A valid
// `credits` block of the creation answer is kept beside them, with the count of
// the meeting's photos (the newest photos left an answer gave) and the shift a
// refusal at the limit sets; an answer without a valid block has no `credits`.
// The block's `payer` (the name of the account whose credits the meeting uses,
// when that is not the person's own) rides along unchanged.
import { useSyncExternalStore } from "react";
import { getSnapshot, subscribe } from "./accountMeeting";
import { readCreditsBlock, type CreditFigures } from "@/modules/capture/lib/credits";

export interface AccountBalance {
  eventId: string;
  balanceMin: number;
  /** The moment the creation answer was read (the app's clock). */
  at: number;
  photos: number;
  credits?: CreditFigures;
}

const MAX = 1_000_000_000;
const whole = (v: unknown, min: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= MAX;

let current: AccountBalance | null = null;
const listeners = new Set<() => void>();

function set(next: AccountBalance | null): void {
  current = next;
  for (const l of Array.from(listeners)) l();
}

/** The figures of a valid creation answer, else none (an earlier meeting's are dropped either way). Never throws. */
export function readCreateAnswer(body: unknown, at: number): void {
  set(figuresOf(body, at));
}

function figuresOf(body: unknown, at: number): AccountBalance | null {
  try {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
    const b = body as { id?: unknown; hours?: unknown; photos?: unknown };
    const hours = b.hours as { balance_min?: unknown } | null | undefined;
    const photos = b.photos as { left?: unknown } | null | undefined;
    if (typeof b.id !== "string" || b.id === "") return null;
    if (typeof hours !== "object" || hours === null || typeof photos !== "object" || photos === null) return null;
    const m = hours.balance_min;
    if (typeof m !== "number" || !Number.isInteger(m) || m < -MAX || m > MAX) return null;
    if (!whole(photos.left, 0)) return null;
    const block = readCreditsBlock((body as { credits?: unknown }).credits);
    const credits = block ? { ...block, photosAtStart: photos.left, photosSeen: photos.left, shift: 0 } : null;
    return { eventId: b.id, balanceMin: m, at, photos: photos.left, ...(credits ? { credits } : {}) };
  } catch {
    return null;
  }
}

/** The newest photos left, for the figures' own event; tells subscribers only on a change. */
export function notePhotosLeft(eventId: string | null, left: number): void {
  if (!current || eventId === null || eventId !== current.eventId || !whole(left, 0)) return;
  const credits = current.credits;
  if (left === current.photos && (!credits || left === credits.photosSeen)) return;
  set({ ...current, photos: left, ...(credits ? { credits: { ...credits, photosSeen: left } } : {}) });
}

/** A photo refused at the limit, for the figures' own event: today's photos go to 0 and the photo count stays.
 *  On a credits meeting the shift moves the figure to the minus limit (never up from below it). */
export function notePhotosRefused(eventId: string | null, now: number = Date.now()): void {
  if (!current || eventId === null || eventId !== current.eventId) return;
  const credits = current.credits;
  let shift = credits ? credits.shift : 0;
  if (credits) {
    const minutes = Math.floor(Math.max(0, now - current.at) / 60_000);
    const sum = credits.left + credits.shift - credits.minute * minutes - credits.photo * (credits.photosAtStart - credits.photosSeen);
    if (sum > -credits.limit) shift = credits.shift - (sum + credits.limit);
  }
  if (current.photos === 0 && (!credits || shift === credits.shift)) return;
  set({ ...current, photos: 0, ...(credits ? { credits: { ...credits, shift } } : {}) });
}

export function getBalance(): AccountBalance | null {
  return current;
}

export function subscribeBalance(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function _resetAccountBalanceForTests(): void {
  current = null;
}

/** The figures while the holder's mode is `account` and its event is the figures' event, else none. */
export function useAccountBalance(): AccountBalance | null {
  const balance = useSyncExternalStore(subscribeBalance, getBalance);
  const meeting = useSyncExternalStore(subscribe, getSnapshot);
  return balance && meeting.mode === "account" && meeting.eventId === balance.eventId ? balance : null;
}
