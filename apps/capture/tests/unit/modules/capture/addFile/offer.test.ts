// The offer is asked on every start of the page, so it must meet any answer of the desktop side without throwing: an account
// that is not one is "not connected", and whatever the parts do, `offer()` gives an answer and never rejects.
import { describe, expect, it, vi } from "vitest";
import { createOffer } from "@/modules/capture/activity/direct/addFile/offer";
import type { Deps } from "@/modules/capture/activity/direct/addFile/wire";

const KEPT = JSON.stringify({ offered: true, minute: 7, photo: 10, maxMinutes: 300, kinds: ["m4a"], maxBytes: 1e9 });

function make(over: Partial<Deps> = {}) {
  let kept: string | null = KEPT;
  const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
  const deps = { account: async () => ({ server: "https://a.example", key: "k" }), fetch, store: { get: () => kept, set: (t: string | null) => { kept = t; } }, ...over } as unknown as Deps;
  return { offer: createOffer(deps), fetch, kept: () => kept };
}

describe("the offer", () => {
  it.each([["undefined", undefined], ["null", null], ["a text", "oops"], ["no key", { server: "https://a.example" }], ["no server", { key: "k" }]])(
    "an account answer that is %s is not connected: nothing offered, what was kept goes, no call",
    async (_, answer) => {
      const { offer, fetch, kept } = make({ account: (async () => answer) as never });
      expect(offer.known().offered).toBe(true);
      await expect(offer.offer()).resolves.toEqual({ offered: false });
      expect(kept()).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("never rejects, whatever the parts do", async () => {
    const parts: Array<Partial<Deps>> = [
      { account: (() => { throw new Error("sync"); }) as never },
      { account: () => Promise.reject(new Error("no")) },
      { fetch: () => Promise.reject(new Error("network")) },
      { fetch: (() => { throw new Error("sync"); }) as never },
      { store: { get: () => { throw new Error("get"); }, set: () => { throw new Error("set"); } } },
    ];
    for (const over of parts) {
      const { offer } = make(over);
      await expect(offer.offer()).resolves.toBeDefined();
    }
  });
});
