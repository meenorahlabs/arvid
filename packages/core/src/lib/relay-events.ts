// Shared relay event lifecycle — used by BOTH the mic/file driver
// (useRelayConnection) and the meeting driver (useMeetingConnection). Owns event
// create / delete / extend and the audio-agnostic types, so neither hook depends
// on the other.
//
// Note: `mode: "relay"` (always sent) is the transport mode (relay vs not). The
// broadcast-vs-meeting interpretation choice is the ORTHOGONAL `pipeline` field —
// a meeting is still a relay event, it just wants a different server pipeline.
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

export type ConnectionState =
  | "disconnected"
  | "connecting"
  | "live"
  | "reconnecting"
  | "interrupted";

/** Event-creation config shared by mic/file and meeting sources. */
export interface EventConfig {
  /** Base server URL, e.g. "http://localhost:8765" — the event-creation HTTP URL
   *  and the WebSocket URL are constructed from this. */
  baseUrl: string;
  customerToken: string;
  /** Defaults to "arvid-broadcast" if not provided. */
  eventName?: string;
  /** ISO-ish source language code. Defaults to "da". */
  sourceLang?: string;
  /** Target language codes for translation. Defaults to ["en"]. */
  targetLanguages?: string[];
  /** Target-language codes voiced by a human interpreter rather than AI TTS.
   *  Sent as `voice_by_lang`; only entries that are also target languages
   *  are sent (a stray key is a server 400). */
  humanLanguages?: string[];
  /** Interpretation pipeline selector, separate from the always-"relay"
   *  transport `mode`. The broadcaster always sends one explicitly:
   *  "broadcast" (mic/file) ⇒ the church broadcast config; "meeting" ⇒ the
   *  meeting config. Omitted ⇒ the server defaults to broadcast. */
  pipeline?: "broadcast" | "meeting";
  /** Per-speaker source languages for dual capture. Sent only in dual mode;
   *  single mode uses sourceLang. */
  sourceLanguages?: { you?: string; them?: string };
}

/** Result of creating a relay-mode event. */
export interface CreatedEvent {
  eventId: string;
  /** Per-event hinterpreter secret, or null when the server omits it. */
  hinterpreterKey: string | null;
  /** The event's access token for its live text (a meeting's, or a PIN
   *  room's), or null when the server sends none. */
  access: string | null;
  /** Server-resolved dual-capture flag (meeting pipeline). True only when the
   *  response says `dual_capture: true`; absent/non-bool → false. The client
   *  uses this to decide whether to open the second per-speaker stream. */
  dualCapture: boolean;
  /** The assist feature (MEE-236) is configured on this server AND granted to
   *  this customer. The client says "not enabled" from this — a later 403
   *  would read like "nothing heard". True only when the response says
   *  `assist: true`; absent/non-bool → false. */
  assistEnabled: boolean;
}

/** A non-2xx from create-event, carrying the STATUS CODE and nothing else.
 *
 *  Deliberately no statusText and no response body: both are server-controlled
 *  free text, and this Error's message is written to the on-disk session trace
 *  by the start path. A raw body can carry URLs, token fragments or customer
 *  content — the same reason `clampEndReason` exists and sync-api drains its
 *  error text without tracing it (MEE-139). The number is the whole diagnostic. */
export class RelayHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Event creation failed (${status})`);
    this.name = "RelayHttpError";
    this.status = status;
  }
}

/** DOMException names worth naming in a trace. Anything else collapses to
 *  "other" — an unclamped `name` is still server/platform-supplied text. */
const START_ERROR_KINDS = ["NotAllowedError", "NotFoundError", "NotReadableError"];

/** Reduce a start-path failure to a coarse classification safe for disk.
 *  NEVER includes message text — only a kind and, for an HTTP failure, the
 *  numeric status. `step` disambiguates the one case a bare exception cannot:
 *  a rejection out of create-event that is not a RelayHttpError is the fetch
 *  itself failing, i.e. the network. */
export function classifyStartError(
  e: unknown,
  step: string,
): { kind: string; status?: number } {
  if (e instanceof RelayHttpError) return { kind: "http", status: e.status };
  if (step === "create_event") return { kind: "network" };
  const name = (e as { name?: unknown } | null | undefined)?.name;
  if (typeof name === "string" && START_ERROR_KINDS.includes(name)) {
    return { kind: name };
  }
  return { kind: "other" };
}

/** The message shown to the user for a failed start. Softens the statuses an
 *  operator can act on; every other error keeps its own text, which for a
 *  RelayHttpError is the bare `Event creation failed (<status>)`. Called only
 *  AFTER the classified trace line is written — the trace carries the status,
 *  the UI carries the advice. */
export function startErrorMessage(e: unknown): string {
  if (e instanceof RelayHttpError) {
    if (e.status === 502 || e.status === 503 || e.status === 504) {
      return "The meeting server didn't answer — it may still be starting up. Try Start again.";
    }
    if (e.status === 401 || e.status === 403) {
      return "Server rejected the token — check it in Settings ⌘,";
    }
    if (e.status === 409) {
      return "A meeting is already running on this account.";
    }
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/** The server event to DELETE on teardown. Matches deleteRelayEvent's arg. */
export interface PendingConn {
  baseUrl: string;
  customerToken: string;
  eventId: string;
}

/** Create a relay-mode event on the server. */
export async function createRelayEvent(opts: EventConfig): Promise<CreatedEvent> {
  const u = new URL(opts.baseUrl);
  // /api/events sits at the server root; strip any operator-provided path
  // so http://host/extra still resolves correctly.
  u.pathname = "/api/events";
  u.search = "";
  u.hash = "";

  const targetLanguages = opts.targetLanguages ?? ["en"];

  // voice_by_lang lists only human-voiced languages, and only those that are
  // actually target languages of the event (the server 400s on a stray key).
  // Omitted entirely when no language is human (absent = all AI).
  const voiceByLang: Record<string, "human"> = {};
  for (const lang of opts.humanLanguages ?? []) {
    if (targetLanguages.includes(lang)) voiceByLang[lang] = "human";
  }

  const body: Record<string, unknown> = {
    name: opts.eventName ?? "arvid-broadcast",
    mode: "relay",
    source_lang: opts.sourceLang ?? "da",
    target_languages: targetLanguages,
  };
  if (Object.keys(voiceByLang).length > 0) {
    body.voice_by_lang = voiceByLang;
  }
  // Pipeline selector (orthogonal to the relay transport mode). The backend
  // strictly validates this ("broadcast" | "meeting"); the broadcaster always
  // sends one. Omitting it stays valid (server defaults to broadcast).
  if (opts.pipeline) {
    body.pipeline = opts.pipeline;
  }
  if (opts.sourceLanguages) {
    body.source_languages = opts.sourceLanguages;
  }

  const res = await tauriFetch(u.toString(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.customerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  // A 409 means a genuine, non-orphan event is already active. There is no
  // reuse path: the server auto-ends an orphaned relay event before creating,
  // and 409 no longer returns the active event (tenant isolation). Surface it.
  if (!res.ok) {
    await res.text().catch(() => ""); // drain; the body must not reach the Error
    throw new RelayHttpError(res.status);
  }
  const payload = (await res.json()) as {
    id?: unknown;
    hinterpreter_key?: unknown;
    dual_capture?: unknown;
    assist?: unknown;
    access?: unknown;
  };
  if (typeof payload.id !== "string" || !payload.id) {
    throw new Error("Server response missing event id");
  }
  return {
    eventId: payload.id,
    dualCapture: payload.dual_capture === true,
    assistEnabled: payload.assist === true,
    hinterpreterKey:
      typeof payload.hinterpreter_key === "string"
        ? payload.hinterpreter_key
        : null,
    access:
      typeof payload.access === "string" && payload.access
        ? payload.access
        : null,
  };
}

/** End the relay event on the server. Best-effort; ignores network errors. */
export async function deleteRelayEvent(opts: PendingConn): Promise<void> {
  const u = new URL(opts.baseUrl);
  u.pathname = `/api/events/${encodeURIComponent(opts.eventId)}`;
  u.search = "";
  u.hash = "";
  try {
    await tauriFetch(u.toString(), {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${opts.customerToken}`,
      },
    });
  } catch (e) {
    console.warn("[relay-events] DELETE /api/events failed:", e);
  }
}

/** Keep an event alive past an auto-end countdown ("Continue broadcast").
 *  Returns true iff the server confirmed the extend (2xx). */
export async function extendRelayEvent(opts: PendingConn): Promise<boolean> {
  const u = new URL(opts.baseUrl);
  u.pathname = `/api/events/${encodeURIComponent(opts.eventId)}/extend`;
  u.search = "";
  u.hash = "";
  try {
    const res = await tauriFetch(u.toString(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.customerToken}`,
      },
    });
    return res.ok;
  } catch (e) {
    console.warn("[relay-events] POST /api/events/extend failed:", e);
    return false;
  }
}
