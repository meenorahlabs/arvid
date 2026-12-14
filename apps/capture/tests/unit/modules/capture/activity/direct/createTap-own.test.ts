// "Use my own credits for this meeting" in the open build, at the create tap:
// the button arms a flag that rides the create of the Start it makes as
// `"credits": "own"` beside core's own fields. The flag is kept for the next
// press of Start only when that create answers 502, 503 or 504, or gets no
// answer at all (the network): the app then says to try Start again. A 2xx,
// any other answer and a Stop end it. A create without the flag goes out
// exactly as core built it, and no other call ever carries the flag. A
// refused create (402) is read from a copy of its body for its `error` and,
// for payer_unavailable, its `payer`: that name, only when it is a name, is
// kept in memory for the Start's line until the next create goes out. Nothing
// is traced or logged, and the caller (core) still reads the same body.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as tap from "@/modules/capture/activity/direct/createTap";

const CREATE = "https://gw.example.test/api/events";
const BODY = JSON.stringify({ name: "Weekly", mode: "relay", source_lang: "no", target_languages: [], pipeline: "meeting" });
const NAME = "Kari Nordmann";
const REFUSED = { error: "payer_unavailable", message: "The credits that pay for your meetings can't be used right now.", payer: NAME };
const ANSWER = { id: "m-0123456789abcdef0123456789abcdef", hours: { balance_min: 142, warning: false }, photos: { left: 80 }, access: "acc-test" };
const json = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A tap over a fake fetch answering each call with the next of `answers` (an Error is thrown, as a network failure is). */
function rig(...answers: Array<Response | Error>) {
  const sent: Array<RequestInit | undefined> = [];
  const real = vi.fn(async (_url: unknown, init?: RequestInit) => {
    sent.push(init);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next ?? json(200, ANSWER);
  });
  const f = tap.makeCreateTap(real as unknown as typeof fetch, () => {}, () => 0);
  const create = () => f(CREATE, { method: "POST", headers: { "Content-Type": "application/json" }, body: BODY });
  return { f, real, sent, create };
}
const own = (init: RequestInit | undefined) => (JSON.parse(String(init?.body)) as { credits?: unknown }).credits;

beforeEach(() => { tap._resetCreateTapForTests?.(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("the own flag on the create", () => {
  it("without the button, a create goes out as core built it: the same init, the body byte for byte", async () => {
    const { f, real } = rig(json(200, ANSWER));
    const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: BODY };
    await f(CREATE, init);
    expect(real.mock.calls[0][1]).toBe(init);
    expect(tap.ownCreditsHeld()).toBe(false);
  });

  it("after the button, the create carries \"credits\": \"own\" beside core's fields and headers; its 2xx ends the flag", async () => {
    const { sent, create } = rig(json(200, ANSWER), json(200, ANSWER));
    tap.armOwnCredits();
    expect(tap.ownCreditsHeld()).toBe(true);
    await create();
    expect(JSON.parse(String(sent[0]!.body))).toEqual({ ...JSON.parse(BODY), credits: "own" });
    expect(Object.keys(JSON.parse(String(sent[0]!.body))).at(-1)).toBe("credits");
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.headers).toEqual({ "Content-Type": "application/json" });
    expect(tap.ownCreditsHeld()).toBe(false);
    await create();
    expect(sent[1]!.body).toBe(BODY);
  });

  for (const status of [502, 503, 504]) {
    it(`a ${status} keeps it for the next press, which carries it again; that press's 200 ends it`, async () => {
      const { sent, create } = rig(json(status, { error: "unavailable" }), json(200, ANSWER), json(200, ANSWER));
      tap.armOwnCredits();
      expect((await create()).status).toBe(status);
      expect(tap.ownCreditsHeld()).toBe(true);
      await create();
      expect(own(sent[0])).toBe("own");
      expect(own(sent[1])).toBe("own");
      expect(tap.ownCreditsHeld()).toBe(false);
      await create();
      expect(sent[2]!.body).toBe(BODY);
    });
  }

  it("no answer at all (the network) keeps it like a 503; the failure reaches the caller unchanged", async () => {
    const failure = new TypeError("Failed to fetch");
    const { sent, create } = rig(failure, json(200, ANSWER));
    tap.armOwnCredits();
    await expect(create()).rejects.toBe(failure);
    expect(tap.ownCreditsHeld()).toBe(true);
    await create();
    expect(own(sent[1])).toBe("own");
    expect(tap.ownCreditsHeld()).toBe(false);
  });

  const ENDS: Array<[number, unknown]> = [
    [400, { error: "bad_request" }], [401, { error: "unauthorized" }], [402, { error: "hours_used_up" }],
    [402, REFUSED], [403, { error: "paused" }], [404, {}], [409, { error: "already_running" }], [500, {}], [501, {}],
  ];
  for (const [status, body] of ENDS) {
    it(`any other answer ends it: ${status} ${JSON.stringify(body)}`, async () => {
      const { sent, create } = rig(json(status, body), json(200, ANSWER));
      tap.armOwnCredits();
      await create();
      expect(tap.ownCreditsHeld()).toBe(false);
      await create();
      expect(sent[1]!.body).toBe(BODY);
    });
  }

  it("Stop ends it (forgetOwnCredits), and a listener hears each change", () => {
    const heard = vi.fn();
    const off = tap.subscribeOwnCredits(heard);
    tap.armOwnCredits();
    tap.forgetOwnCredits();
    expect(tap.ownCreditsHeld()).toBe(false);
    off();
    tap.armOwnCredits();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(tap.ownCreditsHeld()).toBe(true);
  });

  it("no other call carries it, and none of them ends it: a photo, the end of an event, another path", async () => {
    const { f, sent } = rig(json(200, {}), json(500, {}), json(200, {}));
    tap.armOwnCredits();
    await f("https://gw.example.test/api/events/m-1/describe", { method: "POST", body: BODY });
    await f("https://gw.example.test/api/events/m-1", { method: "DELETE" });
    await f("https://gw.example.test/api/eventsx", { method: "POST", body: BODY });
    expect(sent.map((i) => i?.body)).toEqual([BODY, undefined, BODY]);
    expect(tap.ownCreditsHeld()).toBe(true);
  });
});

describe("the refused create's body", () => {
  it("payer_unavailable: the name is kept for the line, and the caller still reads the same body", async () => {
    const { create } = rig(json(402, REFUSED));
    const res = await create();
    expect(tap.refusedPayer()).toBe(NAME);
    expect(res.status).toBe(402);
    expect(await res.text()).toBe(JSON.stringify(REFUSED));
  });

  const NOT_KEPT: Array<[string, number, unknown]> = [
    ["another 402 with a payer", 402, { error: "hours_used_up", payer: NAME }],
    ["payer_unavailable without a payer", 402, { error: "payer_unavailable", message: "x" }],
    ["an empty payer", 402, { ...REFUSED, payer: "" }],
    ["a payer of spaces", 402, { ...REFUSED, payer: "   " }],
    ["a payer of 201 characters", 402, { ...REFUSED, payer: "K".repeat(201) }],
    ["a payer with a line break", 402, { ...REFUSED, payer: "Kari\nNordmann" }],
    ["a payer that is a number", 402, { ...REFUSED, payer: 42 }],
    ["a body that is not JSON", 402, "not json"],
    ["a body that is a list", 402, [REFUSED]],
    ["payer_unavailable on a 403", 403, REFUSED],
    ["payer_unavailable on a 503", 503, REFUSED],
    ["payer_unavailable on a 200", 200, REFUSED],
  ];
  for (const [name, status, body] of NOT_KEPT) {
    it(`no name kept: ${name}`, async () => {
      const { create } = rig(json(status, body));
      const res = await create();
      expect(tap.refusedPayer()).toBeNull();
      expect(await res.text()).toBe(typeof body === "string" ? body : JSON.stringify(body));
    });
  }

  it("the name lasts until the next create goes out, whatever that one answers", async () => {
    const { create } = rig(json(402, REFUSED), json(503, { error: "unavailable" }), json(402, REFUSED), json(200, ANSWER));
    await create();
    expect(tap.refusedPayer()).toBe(NAME);
    await create();
    expect(tap.refusedPayer()).toBeNull();
    await create();
    expect(tap.refusedPayer()).toBe(NAME);
    await create();
    expect(tap.refusedPayer()).toBeNull();
  });

  it("nothing is traced or logged on the way, the flag's create included", async () => {
    const spies = (["log", "info", "warn", "error", "debug", "trace"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const { create } = rig(json(503, { error: "unavailable" }), json(402, { ...REFUSED, message: "SENTINEL" }));
    tap.armOwnCredits();
    await create();
    await create();
    expect(tap.refusedPayer()).toBe(NAME);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
