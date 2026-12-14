// URL helpers for the relay client.
// Pure, testable, no external deps.

/** Build the WebSocket URL for a relay-mode event given the base server URL.
 *  `speaker` (dual-capture meetings only) appends `?speaker=you|them`; when
 *  omitted the URL is query-less — byte-identical to single-stream today. */
export function wsUrlFromBase(
  baseUrl: string,
  eventId: string,
  speaker?: "you" | "them",
): string {
  const u = new URL(baseUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = `/api/audio-in/${encodeURIComponent(eventId)}`;
  u.search = speaker ? `?speaker=${speaker}` : "";
  u.hash = "";
  return u.toString();
}

/** Derive the captions SSE URL for a specific event from the base server URL.
 *  Returns null on garbage input. */
export function sseUrlFromBaseUrl(
  baseUrl: string,
  eventId: string,
): string | null {
  try {
    const u = new URL(baseUrl);
    u.pathname = `/api/events/${encodeURIComponent(eventId)}/stream`;
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/** Build the human-interpreter join URL for one language of an event.
 *  Preserves the base server URL's scheme (http for a local dev server,
 *  https for a deployed one). Returns null on un-parseable input. */
export function hinterpreterUrl(
  baseUrl: string,
  eventId: string,
  lang: string,
  key: string,
): string | null {
  try {
    const u = new URL(baseUrl);
    u.pathname = "/hinterpreter";
    u.search = new URLSearchParams({ e: eventId, lang, k: key }).toString();
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}
