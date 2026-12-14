// What the platform offers for added files: asked on request, kept in the window's storage, so the page is there
// without internet. Only a whole, valid `offered: true` is kept; any other answer (a 404 too) and a computer that is
// not connected are "not offered" and what was kept goes; no answer changes nothing.
import { within, makeWire, type Deps } from "./wire";
import type { Offer } from "@/modules/capture/lib/addedInput";

const NOT: Offer = { offered: false };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const whole = (v: unknown, min: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min;

/** A whole offer in the page's own shape, or null. */
function valid(v: unknown): Offer | null {
  if (!isObject(v) || v.offered !== true) return null;
  const { minute, photo, maxMinutes, kinds, maxBytes } = v;
  if (!whole(minute, 1) || !whole(photo, 0) || !whole(maxMinutes, 1) || !whole(maxBytes, 1)) return null;
  if (!Array.isArray(kinds) || kinds.length === 0 || !kinds.every((k) => typeof k === "string" && k !== "")) return null;
  return { offered: true, minute, photo, maxMinutes, kinds: kinds as string[], maxBytes };
}

function fromWire(v: unknown): Offer | null {
  if (!isObject(v)) return null;
  return valid({ offered: v.offered, minute: v.minute, photo: v.photo === undefined ? 0 : v.photo, maxMinutes: v.max_minutes, kinds: v.kinds, maxBytes: v.max_bytes });
}

export function createOffer(deps: Deps) {
  let known: Offer = NOT;
  try {
    const kept = deps.store.get();
    known = (kept === null ? null : valid(JSON.parse(kept))) ?? NOT;
  } catch { /* a damaged value is no offer */ }

  const keep = (offer: Offer) => {
    known = offer;
    try { deps.store.set(offer.offered ? JSON.stringify(offer) : null); } catch { /* the page still has it this time */ }
    return known;
  };

  return {
    known: () => known,
    /** Never rejects: whatever the parts do, the answer is what is known. */
    async offer(): Promise<Offer> {
      try {
        const got = await within(30_000, Promise.resolve().then(() => deps.account()).then((a) => ({ a: a as unknown }), () => ({ a: "refused" as unknown })));
        if (got === null) return known;
        const account = got.a;
        if (!isObject(account) || typeof account.server !== "string" || typeof account.key !== "string") return keep(NOT);
        const r = await makeWire(deps, { server: account.server, key: account.key }).offer();
        if (r === null || r.status >= 500) return known;
        return keep(r.status === 200 && isObject(r.json) ? (fromWire(r.json) ?? NOT) : NOT);
      } catch {
        return known;
      }
    },
  };
}
