// @vitest-environment jsdom
// Under the open build's resolver (vitest.open.config.ts, with the tap): core's
// own createRelayEvent, unchanged, reaches the app's createTap.ts, so an Arvid
// account meeting's creation answer becomes the meeting's figures; a cloud
// meeting's and a refused create's do not. Only the plugin's fetch is a fake.
// Run only by vitest.open.config.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({ answer: { status: 200, body: {} as unknown }, calls: [] as Array<{ url: string; method?: string }> }));
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: vi.fn(async (url: string, init?: RequestInit) => {
    fakes.calls.push({ url, method: init?.method });
    return new Response(JSON.stringify(fakes.answer.body), { status: fakes.answer.status, headers: { "Content-Type": "application/json" } });
  }),
}));

import { createRelayEvent, deleteRelayEvent } from "@arvid/core/lib/relay-events";
import { _resetAccountBalanceForTests, getBalance } from "@/modules/capture/activity/direct/accountBalance";
import { beginAccountMeeting, beginCloudMeeting } from "@/modules/capture/activity/direct/accountMeeting";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const AT = Date.UTC(2026, 10, 25, 9, 0, 0);
const ANSWER = { id: ID, hours: { balance_min: 142, warning: false }, photos: { left: 80 }, access: "acc-test" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AT);
  fakes.calls.length = 0;
  fakes.answer = { status: 200, body: ANSWER };
  _resetAccountBalanceForTests();
  beginCloudMeeting();
});
afterEach(() => { vi.useRealTimers(); });

describe("the creation answer through core's own createRelayEvent", () => {
  it("an account meeting: core gets its event as before, and the figures hold the answer's minutes and photos", async () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    const created = await createRelayEvent({ baseUrl: SERVER, customerToken: "arvid_ck_test", targetLanguages: [], pipeline: "meeting" });
    expect(created).toMatchObject({ eventId: ID, access: "acc-test" });
    expect(fakes.calls).toEqual([{ url: `${SERVER}/api/events`, method: "POST" }]);
    expect(getBalance()).toEqual({ eventId: ID, balanceMin: 142, at: AT, photos: 80 });
  });

  it("a cloud meeting's create records nothing", async () => {
    await createRelayEvent({ baseUrl: SERVER, customerToken: "tok" });
    expect(getBalance()).toBeNull();
  });

  it("a refused create (402) throws as before and records nothing", async () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    fakes.answer = { status: 402, body: { error: "no minutes" } };
    await expect(createRelayEvent({ baseUrl: SERVER, customerToken: "arvid_ck_test" })).rejects.toThrow();
    expect(getBalance()).toBeNull();
  });

  it("the end of the event (DELETE) is passed on and records nothing", async () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    await deleteRelayEvent({ baseUrl: SERVER, customerToken: "arvid_ck_test", eventId: ID });
    expect(fakes.calls.map((c) => c.method)).toEqual(["DELETE"]);
    expect(getBalance()).toBeNull();
  });
});
