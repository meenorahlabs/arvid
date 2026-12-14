// @vitest-environment jsdom
// Under the open build's resolver (vitest.open.config.ts, with the tap): core's own createRelayEvent reaches the app's
// createTap.ts, so an Arvid account meeting's creation answer gives the meeting its account, person and profile
// number; a cloud meeting's and a refused create's give nothing. Only the plugin's fetch is a fake. Run only by
// vitest.open.config.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({ answer: { status: 200, body: {} as unknown } }));
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: vi.fn(async () => new Response(JSON.stringify(fakes.answer.body), { status: fakes.answer.status, headers: { "Content-Type": "application/json" } })),
}));

import { createRelayEvent } from "@arvid/core/lib/relay-events";
import { _resetAccountStartForTests, accountStartFor } from "@/modules/capture/activity/direct/accountStart";
import { _resetAccountBalanceForTests } from "@/modules/capture/activity/direct/accountBalance";
import { beginAccountMeeting, beginCloudMeeting } from "@/modules/capture/activity/direct/accountMeeting";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const ANSWER = { id: ID, hours: { balance_min: 142, warning: false }, photos: { left: 80 }, access: "acc-test", profile: "ceremony", owner: { account: "a-fjordlys", person: "17" }, profile_number: 4 };

beforeEach(() => {
  fakes.answer = { status: 200, body: ANSWER };
  _resetAccountStartForTests();
  _resetAccountBalanceForTests();
  beginCloudMeeting();
});
afterEach(() => { vi.clearAllMocks(); });

describe("the Start answer through core's own createRelayEvent", () => {
  it("an account meeting: the meeting holds the answer's account, person and profile number", async () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    await createRelayEvent({ baseUrl: SERVER, customerToken: "arvid_ck_test", targetLanguages: [], pipeline: "meeting" });
    expect(accountStartFor(ID)).toEqual({ owner: { account: "a-fjordlys", person: "17" }, profile: 4 });
  });

  it("an account answer without them holds nothing to add", async () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    fakes.answer = { status: 200, body: { id: ID, hours: { balance_min: 142, warning: false }, photos: { left: 80 }, access: "acc-test", profile: "ceremony" } };
    await createRelayEvent({ baseUrl: SERVER, customerToken: "arvid_ck_test", targetLanguages: [], pipeline: "meeting" });
    expect(accountStartFor(ID)).toEqual({});
  });

  it("a cloud meeting's create holds nothing", async () => {
    await createRelayEvent({ baseUrl: SERVER, customerToken: "tok" });
    expect(accountStartFor(ID)).toBeNull();
  });

  it("a refused create (402) holds nothing", async () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    fakes.answer = { status: 402, body: { error: "no minutes" } };
    await expect(createRelayEvent({ baseUrl: SERVER, customerToken: "arvid_ck_test" })).rejects.toThrow();
    expect(accountStartFor(ID)).toBeNull();
  });
});
