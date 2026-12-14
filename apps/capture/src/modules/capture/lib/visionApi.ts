// apps/capture/src/modules/capture/lib/visionApi.ts
// The describer behind the DescribeImage seam (MEE-214 slice 2): one POST to
// `/api/vision/describe` on the meeting server, through the gateway, in the
// sync-api.ts idiom — tauriFetch, Bearer, apiUrl — with the image shaped for
// the wire by imageWire.ts and the meeting's transcript tail as context. The
// request and response shapes, the caps and the fixed error strings are the
// WIRE CONTRACT with routers/vision.py; change them there first. The body's
// `kind` field is `"screenshot"` for a screenshot and absent for a photo.
//
// Built by the Activity, which closes over the gateway settings, the caption
// history and the meeting details, and handed to useVisualContext as
// `describe`. The hook stays ignorant of HTTP and captions: it hands over the
// image facts and records the outcome; this module owns everything between.
//
// Never traced: the URL, the token, the description, or any response text the
// contract does not name. The server's error strings are fixed and short, so
// a 503 "vision not configured" (the server has no vendor) can be told from a
// 502 "vision vendor error" in the file an operator sends in — anything else
// in a body is classified by status alone. The one exception is a 429 at a
// photo limit (read by visionLimits.ts): its figures become the typed `photoLimit` on the VisionError,
// and the trace gains only `limitReason`. The other is the account's photo
// count: `photosLeft` of an answer and the refusal `photos_used` go to
// `onPhotosLeft`, and never into a trace. Capture-only, hence a module lib
// and not core (ARCHITECTURE.md, the core rule).
//
// This file imports @tauri-apps/plugin-http. Only the Activity may import it:
// panel-imports.test.ts is not transitive, so a panel-importable file
// (visualContext.ts, anything under views/) that imported this one would
// hoist `plugin:http` into the shared chunk the panel preloads, guard green.
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { GATEWAY_MAX_BODY_BYTES, WireImageError, encodeForWire, type WireImage } from "./imageWire";
import { isInt, limitReasonOf, photoLimitOf429 } from "./visionLimits";
import type { DescribeImage, PhotoLimit } from "./visualContext";

export const VISION_PATH = "/api/vision/describe";
// routers/vision.py TAIL_MAX_LINES / TAIL_MAX_CHARS / NAME_MAX_CHARS. The
// server 400s on the first line over; the client never sends one. Pinned as
// literals in visionApi.test.ts — through the constants alone a drift here
// would 400 every photo with the suite green.
export const TAIL_MAX_LINES = 20;
export const TAIL_MAX_CHARS = 500;
export const NAME_MAX_CHARS = 200;
/** Cap on the server's `model` before it is kept on the picture's in-memory
 *  entry. No vendor, region or model reaches the trace or meeting.json. */
export const FIELD_MAX_CHARS = 100;

/** Every `error` string the route can send — require_customer's 401
 *  (server_app/auth.py), routers/vision.py's own, its body parser's and the
 *  two 429 photo-limit answers — the only response text allowed into the
 *  trace or an error message. */
const KNOWN_SERVER_ERRORS: ReadonlySet<string> = new Set([
  "customer token required",
  "vision capability required", "vision not configured", "vision credentials missing",
  "rate limited", "invalid mime", "invalid image", "invalid lang", "invalid context",
  "image too large", "body too large", "vision vendor error", "vision timeout",
  "expected JSON object", "bad content-length",
  "photos used this hour", "trial photos used", "photos used",
  "invalid kind",
]);

export type VisionFailure = "encode" | "network" | "http" | "bad-response" | "latched";

// --- session-scoped disabled latch (sync-api.ts's shape: 401 = bad token,
// 403 = no `vision` capability, 503 = no vendor configured — verdicts on the
// credentials or the server, permanent for the session) ---
//
// Not a nicety: vision.py reads and parses the whole body (a Depends) BEFORE
// the capability check, so a customer whose token lacks `vision` — the
// rollout window before it is granted — would otherwise upload every photo
// in full to earn a 403 each time. The latch IS the status that tripped it;
// `null` = not latched. Retired by resetVisionLatch on a credential change
// (the Activity, beside resetSyncLatch — MEE-84's lesson), never by time.
const shared: { status: number | null } = { status: null };
export function visionDisabled(): boolean { return shared.status !== null; }
export function resetVisionLatch(): void { shared.status = null; }
export function _resetVisionStateForTests(): void { resetVisionLatch(); }

export class VisionError extends Error {
  readonly reason: VisionFailure;
  readonly status?: number;
  /** A fixed contract string only: the server's `error` when known, or the
   *  WireImageError reason for `encode`. */
  readonly error?: string;
  readonly maxBytes?: number;
  /** Set on a 429 at a photo limit only; never part of the message or trace. */
  readonly photoLimit?: PhotoLimit;
  constructor(reason: VisionFailure, detail: { status?: number; error?: string; maxBytes?: number; photoLimit?: PhotoLimit } = {}) {
    super(`vision describe: ${reason}${detail.status !== undefined ? ` ${detail.status}` : ""}`);
    this.name = "VisionError";
    this.reason = reason;
    this.status = detail.status;
    this.error = detail.error;
    this.maxBytes = detail.maxBytes;
    if (detail.photoLimit) this.photoLimit = detail.photoLimit;
  }
}

/** A caption-history line, structurally (the hook type lives under
 *  @arvid/core/hooks, which a module lib may not name — rule 4). */
export interface TailSource {
  kind: string;
  text: string;
  speaker?: "you" | "them";
}

export interface VisionDeps {
  baseUrl: string;
  token: string;
  /** The route; the gateway's own by default (VISION_PATH). */
  path?: string;
  /** The meeting's spoken language; normalized by wireLang. */
  lang: string;
  /** Read at CALL time — the tail as of the photo, not of the describer. */
  context: () => { history: readonly TailSource[]; name?: string; topic?: string };
  fetchImpl?: typeof fetch;
  encode?: (bytes: Uint8Array, mime: string) => Promise<WireImage>;
  /** Classification only — NEVER urls, tokens or text. */
  onTrace?: (type: string, data: Record<string, unknown>) => void;
  /** The account's photos left: each answer's `photosLeft` (a whole number 0 to
   *  1 000 000 000) and 0 for the refusal `photos_used`. Never traced; a throw is ignored. */
  onPhotosLeft?: (left: number) => void;
  /** A latch of its own, read and set in place of the shared one: a describer that is not a live meeting's (an added
   *  file's) neither reads nor trips the live meeting's. */
  latch?: { status: number | null };
}

function notePhotosLeft(deps: VisionDeps, left: number): void {
  try { deps.onPhotosLeft?.(left); } catch { /* a sink's failure never breaks a describe */ }
}

function apiUrl(baseUrl: string, path: string): string {
  const u = new URL(baseUrl);
  u.pathname = path;
  u.search = "";
  u.hash = "";
  return u.toString();
}

/** The server's `lang` is `[a-z]{2,3}`, fullmatch. The primary subtag,
 *  lowercased; anything that still would not match falls back to English
 *  rather than earn a 400 for the photo. */
export function wireLang(code: string): string {
  const primary = code.split("-")[0].toLowerCase();
  return /^[a-z]{2,3}$/.test(primary) ? primary : "en";
}

function capChars(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join("");
}

/** The last TAIL_MAX_LINES committed SOURCE lines, each trimmed, tagged
 *  `YOU: ` / `THEM: ` in a dual meeting (the transcript.txt convention) and
 *  capped at TAIL_MAX_CHARS code points — the server counts the whole string,
 *  tag included. Translations are left out: they are a model's output, not
 *  what was said. */
export function transcriptTail(history: readonly TailSource[]): string[] {
  const lines: string[] = [];
  for (const e of history) {
    if (e.kind !== "source") continue;
    const text = e.text.trim();
    if (!text) continue;
    const who = e.speaker ? `${e.speaker.toUpperCase()}: ` : "";
    lines.push(capChars(`${who}${text}`, TAIL_MAX_CHARS));
  }
  return lines.slice(-TAIL_MAX_LINES);
}

function wireName(s: string | undefined): string | undefined {
  const t = (s ?? "").trim();
  return t ? capChars(t, NAME_MAX_CHARS) : undefined;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

interface OkBody {
  description?: unknown;
  vendor?: unknown;
  region?: unknown;
  model?: unknown;
  latencyMs?: unknown;
  photosLeft?: unknown;
}

const str = (v: unknown): string | undefined =>
  (typeof v === "string" && v ? v.slice(0, FIELD_MAX_CHARS) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

export function makeDescribeImage(deps: VisionDeps): DescribeImage {
  const fetchImpl = deps.fetchImpl ?? tauriFetch;
  const latch = deps.latch ?? shared;
  const encode = deps.encode ?? encodeForWire;
  const trace = (data: Record<string, unknown>): void => {
    try { deps.onTrace?.("vision", data); } catch { /* never break the describe path */ }
  };

  return async ({ bytes, mime, takenAt, kind }) => {
    const base = { takenAt: takenAt.toISOString(), bytes: bytes.byteLength, ...(kind ? { kind } : {}) };
    const fail = (reason: VisionFailure,
                  detail: { status?: number; error?: string; maxBytes?: number; photoLimit?: PhotoLimit } = {},
                  sizes: Record<string, unknown> = {}): VisionError => {
      const { photoLimit: _kept, ...traced } = detail;
      trace({ at: "error", ...base, reason, ...traced, ...sizes });
      return new VisionError(reason, detail);
    };

    if (latch.status !== null) throw fail("latched", { status: latch.status });

    let wire: WireImage;
    try {
      wire = await encode(bytes, mime);
    } catch (e) {
      throw fail("encode", e instanceof WireImageError ? { error: e.reason } : {});
    }
    const ctx = deps.context();
    const tail = transcriptTail(ctx.history);
    const name = wireName(ctx.name);
    const topic = wireName(ctx.topic);
    const sizes = { wireBytes: wire.bytes.byteLength, reencoded: wire.reencoded, tail: tail.length };
    const body = JSON.stringify({
      mime: wire.mime,
      image: toBase64(wire.bytes),
      lang: wireLang(deps.lang),
      context: { transcriptTail: tail, ...(name ? { name } : {}), ...(topic ? { topic } : {}) },
      ...(kind === "screenshot" ? { kind } : {}),
    });
    // The gateway's own limit, checked here: a body it would refuse never
    // leaves the machine, and the refusal is a classified line instead of a
    // 413 whose body is not the server's JSON. Unreachable while the budget
    // holds (imageWire.test.ts); load-bearing the day it is raised.
    if (new TextEncoder().encode(body).byteLength > GATEWAY_MAX_BODY_BYTES) {
      throw fail("encode", { error: "body-too-large" }, sizes);
    }

    let res: Response;
    try {
      res = await fetchImpl(apiUrl(deps.baseUrl, deps.path ?? VISION_PATH), {
        method: "POST",
        headers: { Authorization: `Bearer ${deps.token}`, "Content-Type": "application/json" },
        body,
      });
    } catch {
      throw fail("network", {}, sizes);
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: unknown; maxBytes?: unknown } | null;
      const error = str(errBody?.error);
      const latched = res.status === 401 || res.status === 403 || res.status === 503;
      if (latched) latch.status = res.status;
      const limitBody = res.status === 429 && errBody !== null && typeof errBody === "object" && !Array.isArray(errBody)
        ? (errBody as Record<string, unknown>) : null;
      const limitReason = limitReasonOf(limitBody);
      const photoLimit = photoLimitOf429(limitBody);
      if (photoLimit?.kind === "photos") notePhotosLeft(deps, 0);
      throw fail("http", {
        status: res.status,
        ...(error && KNOWN_SERVER_ERRORS.has(error) ? { error } : {}),
        ...(num(errBody?.maxBytes) !== undefined ? { maxBytes: num(errBody?.maxBytes) } : {}),
        ...(photoLimit ? { photoLimit } : {}),
      }, { ...sizes, ...(latched ? { latched: true } : {}), ...(limitReason ? { limitReason } : {}) });
    }
    const data = (await res.json().catch(() => null)) as OkBody | null;
    const text = typeof data?.description === "string" ? data.description : null;
    if (text === null) throw fail("bad-response", { status: res.status }, sizes);
    const model = str(data?.model);
    trace({
      at: "ok", ...base, status: res.status,
      latencyMs: num(data?.latencyMs),
      ...sizes,
    });
    const photosLeft = data?.photosLeft;
    if (isInt(photosLeft, 0, 1_000_000_000)) notePhotosLeft(deps, photosLeft);
    return model ? { text, model } : { text };
  };
}
