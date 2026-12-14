// apps/capture/src/modules/capture/lib/visionLimits.ts
// The reading of a describe route's 429 body, read by visionApi.ts: the limit
// word of `reason` and the typed photo limit of the known bodies. Nothing here
// touches the network or Tauri; the type comes from visualContext.ts only.
import type { PhotoLimit } from "./visualContext";

export const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** The `reason` of a 429 body when it is exactly one of the two limit words. */
export function limitReasonOf(body: Record<string, unknown> | null): "hour_used" | "trial_used" | "photos_used" | undefined {
  const r = body?.reason;
  return r === "hour_used" || r === "trial_used" || r === "photos_used" ? r : undefined;
}

/** A photo limit from a 429 body: exactly one of the two error/reason pairs,
 *  `limit` a whole number 1-1000 and, for the hour, `retryAfterS` absent
 *  (no more this meeting) or a whole number 1-3600 (minutes, rounded up).
 *  Anything else is none. The Retry-After header is not read. */
export function photoLimitOf429(body: Record<string, unknown> | null): PhotoLimit | undefined {
  if (body?.error === "photos used" && body.reason === "photos_used" && body.left === 0) return { kind: "photos" };
  if (!body || !isInt(body.limit, 1, 1000)) return undefined;
  if (body.error === "photos used this hour" && body.reason === "hour_used") {
    if (!("retryAfterS" in body) || body.retryAfterS === undefined) return { kind: "meeting" };
    return isInt(body.retryAfterS, 1, 3600) ? { kind: "hour", minutes: Math.ceil(body.retryAfterS / 60) } : undefined;
  }
  if (body.error === "trial photos used" && body.reason === "trial_used") return { kind: "trial", limit: body.limit };
  return undefined;
}
