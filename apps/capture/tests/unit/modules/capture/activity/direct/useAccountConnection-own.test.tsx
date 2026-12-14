// @vitest-environment jsdom
// The open build's meeting connection with "Use my own credits for this
// meeting". A Start refused because the other account's credits can't be
// used (the create tap read payer_unavailable and the name from the 402's
// body) reads "{name}'s credits can't be used right now. Ask {name}.", and
// payerRefusedStart gives the name, so the screen can put the button beside
// it; a 402 for the account's own credits keeps today's line, and the name
// never stands in another status's line. A held flag ends at Stop (also while
// the Start still waits for the account) and at a Start that ends before any
// create (the account read refused or unreadable, or the person's own cloud);
// a Start that reaches the create leaves it to that create's answer
// (createTap-own.test.ts).
import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { RelayHttpError, classifyStartError } from "@arvid/core/lib/relay-events";
import { useAccountConnection, type AccountConnectionDeps } from "@/modules/capture/activity/direct/useAccountConnection";
import { beginCloudMeeting } from "@/modules/capture/activity/direct/accountMeeting";
import { noCreditsToStart, payerRefusedStart } from "@/modules/capture/activity/direct/accountStartWords";
import * as tap from "@/modules/capture/activity/direct/createTap";
import { ShellServicesProvider } from "@/shell/services";
import { stubShell } from "../../../../../helpers/renderInShell";

const SERVER = "https://gw.example.test";
const NAME = "Kari Nordmann";
const PAYER_LINE = "Kari Nordmann's credits can't be used right now. Ask Kari Nordmann.";
const NO_CREDITS = "Not enough credits to start a meeting. Top up in Billing.";
const FAILED = "Arvid could not start the meeting. Try Start again.";
const CFG = {
  baseUrl: "https://settings.example.test", customerToken: "settings-token", pipeline: "meeting",
  audioSource: { kind: "meeting", deviceId: "d1", includeMic: true },
} as never;

// A relay hook as far as the dispatcher sees it: a Start goes to connecting; a
// refused create is told as the core tells it (the classified trace line, then
// its own text, which the screen never shows).
function rig(answers: { status?: () => Promise<unknown>; account?: () => Promise<unknown> } = {}) {
  const ctl = { fail: null as null | ((status: number) => void) };
  const useRelay = ((o: { onTrace?: (t: string, d?: unknown) => void } = {}) => {
    const [state, setState] = useState("disconnected");
    const [error, setError] = useState<string | null>(null);
    ctl.fail = (status) => act(() => {
      o.onTrace?.("startup_step", { step: "create_event", at: "error", ...classifyStartError(new RelayHttpError(status), "create_event") });
      setError(`Event creation failed (${status})`);
      setState("disconnected");
    });
    return {
      state, error, eventId: null, access: null, warning: null, audioNode: null, themNode: null,
      start: async () => { setError(null); setState("connecting"); },
      stop: () => { setState("disconnected"); },
    };
  }) as unknown as AccountConnectionDeps["useRelay"];
  const useDirect = (() => ({
    state: "disconnected", error: null, eventId: null, access: null, warning: null, audioNode: null, themNode: null,
    start: async () => {}, stop: () => {},
  })) as unknown as AccountConnectionDeps["useDirect"];
  const deps: AccountConnectionDeps = {
    invoke: async (cmd) => {
      if (cmd === "ai_status_get") return (answers.status ?? (async () => ({ ready: true, account: true })))();
      if (cmd === "arvid_account_get") return (answers.account ?? (async () => ({ server: SERVER, key: "arvid_ck_test" })))();
      throw new Error(`unexpected ${cmd}`);
    },
    useRelay, useDirect,
  };
  const wrapper = ({ children }: { children: ReactNode }) => <ShellServicesProvider value={stubShell()}>{children}</ShellServicesProvider>;
  const hook = renderHook(() => useAccountConnection({}, deps), { wrapper });
  return { ctl, hook };
}
const start = async (h: ReturnType<typeof rig>["hook"]) => { await act(async () => { await h.result.current.start(CFG); }); };

/** The create tap's reading of a refused create with `body`, as core's create call reaches it. */
async function refusedCreate(body: unknown) {
  const real = async () => new Response(JSON.stringify(body), { status: 402, headers: { "Content-Type": "application/json" } });
  await tap.makeCreateTap(real as unknown as typeof fetch, () => {})(`${SERVER}/api/events`, { method: "POST", body: "{}" });
}

beforeEach(() => { beginCloudMeeting(); tap._resetCreateTapForTests?.(); });

describe("a Start refused for the other account's credits", () => {
  it("the line names the account; payerRefusedStart gives the name; it is not the Top up line", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    await refusedCreate({ error: "payer_unavailable", message: "x", payer: NAME });
    ctl.fail!(402);
    expect(hook.result.current.error).toBe(PAYER_LINE);
    expect(payerRefusedStart(hook.result.current.error)).toBe(NAME);
    expect(noCreditsToStart(hook.result.current.error)).toBe(false);
  });

  it("a 402 for the account's own credits keeps today's line", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    await refusedCreate({ error: "hours_used_up" });
    ctl.fail!(402);
    expect(hook.result.current.error).toBe(NO_CREDITS);
    expect(payerRefusedStart(hook.result.current.error)).toBeNull();
    expect(noCreditsToStart(hook.result.current.error)).toBe(true);
  });

  it("the name never stands in another status's line: a 503 says Arvid could not start", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    await refusedCreate({ error: "payer_unavailable", message: "x", payer: NAME });
    ctl.fail!(503);
    expect(hook.result.current.error).toBe(FAILED);
    expect(payerRefusedStart(hook.result.current.error)).toBeNull();
  });
});

describe("a held flag ends at Stop and at a Start that ends before any create", () => {
  it("Stop after the Start reached the relay", async () => {
    const { hook } = rig();
    tap.armOwnCredits();
    await start(hook);
    expect(tap.ownCreditsHeld()).toBe(true);
    act(() => hook.result.current.stop());
    expect(tap.ownCreditsHeld()).toBe(false);
  });

  it("Stop while the Start still waits for the account", async () => {
    const { hook } = rig({ account: () => new Promise(() => {}) });
    tap.armOwnCredits();
    act(() => { void hook.result.current.start(CFG); });
    act(() => hook.result.current.stop());
    expect(tap.ownCreditsHeld()).toBe(false);
  });

  it("the account read refused", async () => {
    const { hook } = rig({ account: async () => { throw "No Arvid account is set up"; } });
    tap.armOwnCredits();
    await start(hook);
    expect(hook.result.current.error).toBe("No Arvid account is set up");
    expect(tap.ownCreditsHeld()).toBe(false);
  });

  it("an account answer without a server", async () => {
    const { hook } = rig({ account: async () => ({ server: "", key: "arvid_ck_test" }) });
    tap.armOwnCredits();
    await start(hook);
    expect(tap.ownCreditsHeld()).toBe(false);
  });

  it("the person's own cloud", async () => {
    const { hook } = rig({ status: async () => ({ ready: true, account: false }) });
    tap.armOwnCredits();
    await start(hook);
    expect(tap.ownCreditsHeld()).toBe(false);
  });

  it("a Start that reaches the create leaves it to that create's answer", async () => {
    const { hook } = rig();
    tap.armOwnCredits();
    await start(hook);
    expect(tap.ownCreditsHeld()).toBe(true);
  });
});
