// "Buy more photos" opens the Arvid account's Billing page in the browser:
// `https://<site>/account/billing`, the site being the one Settings' Connect
// card shows (Rust's `arvid_connect_status_get`; http only for localhost, as
// the own-cloud link does). No site, a refused read or a refused open: nothing
// opens and nothing throws.
import { describe, expect, it, vi } from "vitest";
import { billingUrl, openAccountBilling } from "@/modules/capture/activity/direct/accountBilling";

describe("billingUrl", () => {
  it("is the site's /account/billing over https, http only for localhost", () => {
    expect(billingUrl("account.example.test")).toBe("https://account.example.test/account/billing");
    expect(billingUrl("account.example.test/")).toBe("https://account.example.test/account/billing");
    expect(billingUrl("localhost:8080")).toBe("http://localhost:8080/account/billing");
    expect(billingUrl("localhost.example.test")).toBe("https://localhost.example.test/account/billing");
  });

  it("is null with no site", () => {
    for (const site of [null, undefined, "", "/"]) expect(billingUrl(site), String(site)).toBeNull();
  });
});

describe("openAccountBilling", () => {
  it("reads the site from Rust once and opens its Billing page", async () => {
    const invoke = vi.fn(async () => ({ site: "account.example.test", connected: true, connecting: false }));
    const openUrl = vi.fn(async () => {});
    await openAccountBilling({ invoke, openUrl });
    expect(invoke.mock.calls).toEqual([["arvid_connect_status_get"]]);
    expect(openUrl.mock.calls).toEqual([["https://account.example.test/account/billing"]]);
  });

  it("opens nothing when the setup names no site, or the answer is odd", async () => {
    for (const answer of [{ site: null, connected: false, connecting: false }, null, "x", { site: 7 }]) {
      const openUrl = vi.fn(async () => {});
      await openAccountBilling({ invoke: vi.fn(async () => answer), openUrl });
      expect(openUrl, JSON.stringify(answer)).not.toHaveBeenCalled();
    }
  });

  it("a refused read or a refused open ends quietly", async () => {
    const openUrl = vi.fn(async () => {});
    await expect(openAccountBilling({ invoke: vi.fn(async () => { throw "Direct mode is off"; }), openUrl })).resolves.toBeUndefined();
    expect(openUrl).not.toHaveBeenCalled();
    await expect(openAccountBilling({
      invoke: vi.fn(async () => ({ site: "account.example.test", connected: true, connecting: false })),
      openUrl: vi.fn(async () => { throw new Error("no browser"); }),
    })).resolves.toBeUndefined();
  });
});
