// The one in-memory holder of the current meeting's account facts, for the
// open build: whether the meeting goes to the person's own cloud or to an
// Arvid account, and (account only) the server, the key, the event id and the
// event's access token. The connection, stream and photo dispatchers meet here
// because the session hands them nothing to share (the same reason as
// `sessionBus` in localBus.ts). Memory only: nothing here is traced or stored.
//
// The holder LATCHES. `setAccountEvent` takes only non-null values and only a
// new Start (`beginAccountMeeting`, `beginCloudMeeting`) clears the event id
// and the token. The relay clears its own event id at every Stop; if the holder
// followed it, the stream would close at Stop and the stop flush, the summary
// frame and `event_end` would never arrive. Only the key leaves earlier
// (`dropAccountKey`).
//
// It also keeps the meeting's frame ids, to answer one question for "saved": did
// the stream deliver every frame of the meeting, without a gap, and then a real
// `event_end`? An `event_end` alone does not prove it: the server's replay ring
// holds 500 frames, a slow reader's queue drops new ones, the router can send an
// end of its own with no id, and a resumed event's ids jump. See `noteFrameId`.

export interface AccountMeeting {
  mode: "cloud" | "account";
  server: string | null;
  key: string | null;
  eventId: string | null;
  access: string | null;
  /** The highest frame id seen, or null before the first frame. */
  lastId: number | null;
  /** A frame was skipped, or a frame had no usable id. */
  incomplete: boolean;
  /** An `event_end` arrived whose id is exactly the highest id plus one. */
  cleanEnd: boolean;
}

const FRESH = { lastId: null, incomplete: false, cleanEnd: false } as const;
const CLOUD: AccountMeeting = { mode: "cloud", server: null, key: null, eventId: null, access: null, ...FRESH };

let current: AccountMeeting = CLOUD;
const listeners = new Set<() => void>();

function set(next: AccountMeeting): void {
  current = next;
  for (const l of Array.from(listeners)) l();
}

/** A new meeting on the person's own cloud (or any non-account meeting). */
export function beginCloudMeeting(): void {
  set(CLOUD);
}

/** A new meeting on an Arvid account: the earlier meeting's event and token are gone. */
export function beginAccountMeeting(a: { server: string; key: string }): void {
  set({ mode: "account", server: a.server, key: a.key, eventId: null, access: null, ...FRESH });
}

/** The relay's event id and access token, copied in. A null never overwrites. */
export function setAccountEvent(eventId: string | null, access: string | null): void {
  if (current.mode !== "account") return;
  const id = eventId ?? current.eventId;
  const acc = access ?? current.access;
  if (id === current.eventId && acc === current.access) return;
  set({ ...current, eventId: id, access: acc });
}

/** One frame's SSE id and whether it is `event_end`. A frame whose id is more than one above the highest
 *  seen, or has no numeric id, makes the meeting incomplete; a frame at or below the highest (a replay after a
 *  reopen) is a duplicate and changes nothing. An `event_end` is clean only with exactly the highest id plus one:
 *  the router's own end has no id, and an end that repeats the last id was carried over by a reconnect. */
export function noteFrameId(id: string, isEnd: boolean): void {
  if (current.mode !== "account") return;
  const n = /^\d{1,15}$/.test(id) ? Number(id) : null;
  if (n === null) {
    if (!isEnd && !current.incomplete) set({ ...current, incomplete: true });
    return;
  }
  const high = current.lastId ?? 0;
  const gap = n > high + 1;
  const clean = isEnd && n === high + 1;
  if (n <= high) return;
  set({
    ...current,
    lastId: n,
    incomplete: current.incomplete || gap,
    cleanEnd: current.cleanEnd || clean,
  });
}

/** The holder drops its copy of the key (the core relay hook keeps its start options until the next Start);
 *  the rest of the meeting's facts stay for the stream. */
export function dropAccountKey(): void {
  if (current.key === null) return;
  set({ ...current, key: null });
}

/** `<server>/api/events/<id>/stream?access=<token>`; null when any piece is missing. */
export function accountStreamUrl(m: AccountMeeting): string | null {
  if (m.mode !== "account" || !m.server || !m.eventId || !m.access) return null;
  return `${m.server.replace(/\/+$/, "")}/api/events/${encodeURIComponent(m.eventId)}/stream?access=${encodeURIComponent(m.access)}`;
}

export function getSnapshot(): AccountMeeting {
  return current;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
