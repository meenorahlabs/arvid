// A create that the platform refuses for the language, at the create tap: only a 422 whose body names language_not_offered
// counts. Three other refusals share that number, and a body can be unreadable: those are not about the language. It lasts
// until the next create goes out, the caller still reads the same answer, and nothing is logged.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as tap from "@/modules/capture/activity/direct/createTap";

const CREATE = "https://gw.example.test/api/events";
const REFUSED = { error: "language_not_offered", message: "SENTINEL" };
const json = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

/** A tap whose calls get these answers one after the other; an Error is thrown, as a network failure is. */
function rig(...answers: Array<Response | Error>) {
  const real = async () => {
    const next = answers.shift()!;
    if (next instanceof Error) throw next;
    return next;
  };
  const call = tap.makeCreateTap(real as unknown as typeof fetch, () => {}, () => 0);
  return { call, create: () => call(CREATE, { method: "POST", body: "{}" }) };
}

beforeEach(() => { tap._resetCreateTapForTests(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("a create refused for its language", () => {
  it("is known from the refusal's name, and the caller still reads the same answer", async () => {
    const { create } = rig(json(422, REFUSED));
    expect(tap.languageRefused()).toBe(false);
    const res = await create();
    expect(tap.languageRefused()).toBe(true);
    expect([res.status, await res.text()]).toEqual([422, JSON.stringify(REFUSED)]);
  });

  const NOT: Array<[string, number, unknown]> = [
    ["plan_limit, the same number", 422, { error: "plan_limit", message: "Languages not offered" }],
    ["too_many_languages, the same number", 422, { error: "too_many_languages" }],
    ["stt_not_in_profile, the same number", 422, { error: "stt_not_in_profile" }],
    ["the name in another key", 422, { error: "plan_limit", message: "language_not_offered", code: "language_not_offered" }],
    ["the name inside a longer one", 422, { error: "spoken_language_not_offered" }],
    ["an error that is not a text", 422, { error: ["language_not_offered"] }],
    ["a body without a name", 422, { detail: [{ msg: "language_not_offered" }] }],
    ["a body that is a list", 422, [REFUSED]],
    ["a body that is the name alone", 422, "\"language_not_offered\""],
    ["a body that is null", 422, "null"],
    ["a body that is not JSON", 422, "<html>language_not_offered</html>"],
    ["an empty body", 422, ""],
    ["the name with a 400", 400, REFUSED],
    ["the name with a 402", 402, REFUSED],
    ["the name with a 409", 409, REFUSED],
    ["the name with a 503", 503, REFUSED],
    ["the name with a 200", 200, REFUSED],
  ];
  it("is not taken for one: another refusal, another number, a body that can't be read", async () => {
    for (const [what, status, body] of NOT) {
      const res = await rig(json(status, body)).create();
      expect(tap.languageRefused(), what).toBe(false);
      expect(await res.text(), what).toBe(typeof body === "string" ? body : JSON.stringify(body));
    }
  });

  it("a body that breaks off on the way is not one either, and the refusal still reaches the caller", async () => {
    const broken = new Response(new ReadableStream({ start: (c) => { c.error(new Error("cut")); } }), { status: 422 });
    const res = await rig(broken).create();
    expect([res.status, tap.languageRefused()]).toEqual([422, false]);
  });

  it("lasts until the next create goes out, whatever that one answers, and no other call touches it", async () => {
    const failure = new TypeError("Failed to fetch");
    for (const next of [json(200, { id: "m-1" }), json(503, {}), json(422, { error: "plan_limit" }), json(402, { error: "payer_unavailable", payer: "Kari Nordmann" }), failure]) {
      const { call, create } = rig(json(422, REFUSED), json(422, { error: "plan_limit" }), next);
      await create();
      await call(`${CREATE}/m-1/describe`, { method: "POST", body: "{}" });
      expect(tap.languageRefused()).toBe(true);
      await create().catch((e: unknown) => { expect(e).toBe(failure); });
      expect(tap.languageRefused()).toBe(false);
    }
  });

  it("another call refused with the same name is not a create", async () => {
    await rig(json(422, REFUSED)).call(`${CREATE}/m-1/describe`, { method: "POST", body: "{}" });
    expect(tap.languageRefused()).toBe(false);
  });

  it("ends \"use my own credits\" as every final refusal does, and logs nothing", async () => {
    const spies = (["log", "info", "warn", "error", "debug", "trace"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    tap.armOwnCredits();
    await rig(json(422, REFUSED)).create();
    expect([tap.languageRefused(), tap.ownCreditsHeld(), tap.refusedPayer()]).toEqual([true, false, null]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
