// @vitest-environment jsdom
// What the screen reads when a Start on an Arvid account is refused with a 422. Only the refusal named language_not_offered
// is about the language, and it gets its own sentence, in English and Norwegian. The three others with the same number, an
// answer that can't be read, and every later failure read as they always did.
import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { RelayHttpError, classifyStartError } from "@arvid/core/lib/relay-events";
import { beginCloudMeeting } from "@/modules/capture/activity/direct/accountMeeting";
import { noCreditsToStart, payerRefusedStart } from "@/modules/capture/activity/direct/accountStartWords";
import * as tap from "@/modules/capture/activity/direct/createTap";
import { useAccountConnection, type AccountConnectionDeps } from "@/modules/capture/activity/direct/useAccountConnection";
import { ShellServicesProvider } from "@/shell/services";
import { NB } from "../../../../../helpers/addFakes";
import { stubShell } from "../../../../../helpers/renderInShell";

const SERVER = "https://gw.example.test";
const LANGUAGE = "This language can't be used right now. Choose another.";
const FAILED = "Arvid could not start the meeting. Try Start again.";
const CFG = { baseUrl: "", customerToken: "", pipeline: "meeting", audioSource: { kind: "meeting", deviceId: "d1", includeMic: true } } as never;

/** The dispatcher over a relay hook whose create goes through the tap, as core's does, and is traced as core traces it. */
function rig(shell = stubShell()) {
  const answers: Array<{ status: number; body: string }> = [];
  const create = tap.makeCreateTap((async () => { const a = answers.shift()!; return new Response(a.body, { status: a.status }); }) as unknown as typeof fetch, () => {});
  const useRelay = ((o: { onTrace?: (t: string, d?: unknown) => void } = {}) => {
    const [state, setState] = useState("disconnected");
    const [error, setError] = useState<string | null>(null);
    return {
      state, error, eventId: null, access: null, warning: null, audioNode: null, themNode: null,
      start: async () => {
        setError(null);
        setState("connecting");
        const res = await create(`${SERVER}/api/events`, { method: "POST", body: "{}" });
        if (res.ok) { setState("live"); return; }
        o.onTrace?.("startup_step", { step: "create_event", at: "error", ...classifyStartError(new RelayHttpError(res.status), "create_event") });
        setError(`Event creation failed (${res.status})`);
        setState("disconnected");
      },
      stop: () => { setState("disconnected"); },
    };
  }) as unknown as AccountConnectionDeps["useRelay"];
  const useDirect = (() => ({
    state: "disconnected", error: null, eventId: null, access: null, warning: null, audioNode: null, themNode: null, start: async () => {}, stop: () => {},
  })) as unknown as AccountConnectionDeps["useDirect"];
  const deps: AccountConnectionDeps = {
    invoke: async (cmd) => (cmd === "ai_status_get" ? { ready: true, account: true, languages: null } : { server: SERVER, key: "arvid_ck_test" }),
    useRelay, useDirect,
  };
  const wrapper = ({ children }: { children: ReactNode }) => <ShellServicesProvider value={shell}>{children}</ShellServicesProvider>;
  const { result } = renderHook(() => useAccountConnection({}, deps), { wrapper });
  /** One press of Start that gets this answer: the line on the screen afterwards. */
  return async (status: number, body: unknown): Promise<string | null> => {
    answers.push({ status, body: typeof body === "string" ? body : JSON.stringify(body) });
    await act(async () => { await result.current.start(CFG); for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); });
    return result.current.error;
  };
}
const named = (error: string) => ({ error, message: "SENTINEL" });

beforeEach(() => { beginCloudMeeting(); tap._resetCreateTapForTests(); });

describe("a Start refused for its language", () => {
  it("has its own sentence, in English and Norwegian, and is neither of the lines about credits", async () => {
    const line = await rig()(422, named("language_not_offered"));
    expect(line).toBe(LANGUAGE);
    expect([noCreditsToStart(line), payerRefusedStart(line)]).toEqual([false, null]);
    beginCloudMeeting();
    expect(await rig(stubShell({ t: NB, locale: "nb" }))(422, named("language_not_offered"))).toBe("Dette språket kan ikke brukes akkurat nå. Velg et annet.");
  });

  it("the other refusals with the same number, and an answer that can't be read, say what they always said", async () => {
    for (const body of [named("plan_limit"), named("too_many_languages"), named("stt_not_in_profile"), "<html>language_not_offered</html>", "", "null"]) {
      beginCloudMeeting();
      expect(await rig()(422, body), JSON.stringify(body)).toBe(FAILED);
    }
  });

  it("a later Start has its own line: another refusal, a failure, no line when it starts, and the sentence again when the language is refused again", async () => {
    const start = rig();
    expect(await start(422, named("language_not_offered"))).toBe(LANGUAGE);
    expect(await start(422, named("plan_limit"))).toBe(FAILED);
    expect(await start(422, named("language_not_offered"))).toBe(LANGUAGE);
    expect(await start(503, named("language_not_offered"))).toBe(FAILED);
    expect(await start(422, named("language_not_offered"))).toBe(LANGUAGE);
    expect(await start(409, {})).toBe("A meeting is already running on this account.");
    expect(await start(422, named("language_not_offered"))).toBe(LANGUAGE);
    expect(await start(200, {})).toBeNull();
  });
});
