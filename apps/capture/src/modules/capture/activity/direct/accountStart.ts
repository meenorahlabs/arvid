// The open build's holder of an Arvid account meeting's Start answer: the account, the person and the profile's plain
// number the creation answer gave (`owner`, `profile_number`), read when the meeting is created and held for that
// event only, until the next Start answer. The answer's own `profile` key is the caption buffer's style name and is
// never read. Memory only; nothing here is traced or stored.
import { useSyncExternalStore } from "react";
import type { StartAnswer } from "@/lib/meetingStamp";

const text = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The account, person and profile number of a creation answer; null when it has no event id. */
export function readStartAnswer(body: unknown): (StartAnswer & { eventId: string }) | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const b = body as { id?: unknown; owner?: unknown; profile_number?: unknown };
  if (!text(b.id)) return null;
  const out: StartAnswer & { eventId: string } = { eventId: b.id };
  const owner = b.owner as { account?: unknown; person?: unknown } | null | undefined;
  if (typeof owner === "object" && owner !== null && !Array.isArray(owner) && text(owner.account)) {
    out.owner = text(owner.person) ? { account: owner.account, person: owner.person } : { account: owner.account };
  }
  const n = b.profile_number;
  if (typeof n === "number" && Number.isInteger(n) && n >= 1) out.profile = n;
  return out;
}

let held: { eventId: string; answer: StartAnswer } | null = null;
const listeners = new Set<() => void>();

/** Holds the read of a creation answer for its event; an answer that does not read changes nothing. */
export function noteStartAnswer(body: unknown): void {
  const read = readStartAnswer(body);
  if (!read) return;
  const { eventId, ...answer } = read;
  held = { eventId, answer };
  for (const l of Array.from(listeners)) l();
}

/** The held answer when it is this event's, else null. The same object until the next note. */
export function accountStartFor(eventId: string | null): StartAnswer | null {
  return held && eventId !== null && held.eventId === eventId ? held.answer : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAccountStart(eventId: string | null): StartAnswer | null {
  return useSyncExternalStore(subscribe, () => accountStartFor(eventId));
}

export function _resetAccountStartForTests(): void {
  held = null;
}
