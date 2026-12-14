// @vitest-environment jsdom
// The open build's meeting connection: which hook a Start goes to, and what the
// meeting screen reads when something goes wrong. On an Arvid account the line
// comes from the start's own trace (its kind and status, or the watchdog), never
// from a text the server or the browser wrote: 401, 402 and 403 keep their lines
// (the 402 is exactly the line Top up keys on), 409 says a meeting is already
// running, the microphone has one line on macOS and one on Windows, every other
// failure says Arvid could not start the meeting, the watchdog that it could not
// in time. A server warning is never shown; a server error while the meeting is
// live or reconnecting, or after it was live, is not either. The account read
// keeps Rust's three plain lines and says the rest in one line. On the person's
// own cloud the Rust start lines read through the page's words. The trace never
// holds a text the server or the browser wrote.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { RelayHttpError, classifyStartError } from "@arvid/core/lib/relay-events";
import { useAccountConnection, type AccountConnectionDeps } from "@/modules/capture/activity/direct/useAccountConnection";
import { beginCloudMeeting, getSnapshot } from "@/modules/capture/activity/direct/accountMeeting";
import { noCreditsToStart } from "@/modules/capture/activity/direct/accountStartWords";
import { ShellServicesProvider } from "@/shell/services";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { stubShell } from "../../../../../helpers/renderInShell";

const SERVER = "https://gw.example.test";
const KEY = "arvid_ck_test";
const ID = "m-0123456789abcdef0123456789abcdef";
const CFG = {
  baseUrl: "https://settings.example.test", customerToken: "settings-token", eventName: "Weekly",
  sourceLang: "no", targetLanguages: ["en"], pipeline: "meeting",
  audioSource: { kind: "meeting", deviceId: "d1", includeMic: true },
} as never;

const FAILED = "Arvid could not start the meeting. Try Start again.";
const TIMED_OUT = "Arvid could not start the meeting in time. Nothing was recorded. Try Start again.";
const RUNNING = "A meeting is already running on this account.";
const MIC_MAC = "Arvid cannot use the microphone. Check that it is connected and allowed in System Settings → Privacy & Security → Microphone, then press Start.";
const MIC_WIN = "Arvid cannot use the microphone. Check that it is connected and allowed in Settings → Privacy & security → Microphone, then press Start.";
const UNREACHABLE = "Arvid could not reach your account from this computer. Connect again in Settings.";
const NO_CREDITS = "Not enough credits to start a meeting. Top up in Billing.";
const GOOGLE_BUSY = "Google could not take the meeting right now. Try Start again.";
const GOOGLE_SETUP = "Your company's Google setup does not let Arvid use AI. Ask your IT contact.";
const AZURE_BUSY = "Azure could not take the meeting right now. Try Start again.";
const AZURE_SETUP = "Your company's Azure setup does not let Arvid use AI. Ask your IT contact.";
const NB = {
  failed: "Arvid kunne ikke starte møtet. Prøv Start igjen.",
  timedOut: "Arvid fikk ikke startet møtet i tide. Ingenting ble tatt opp. Prøv Start igjen.",
  running: "Et møte er allerede i gang på denne kontoen.",
  micMac: "Arvid får ikke bruke mikrofonen. Sjekk at den er koblet til og tillatt i Systeminnstillinger → Personvern og sikkerhet → Mikrofon, og trykk Start.",
  micWin: "Arvid får ikke bruke mikrofonen. Sjekk at den er koblet til og tillatt i Innstillinger → Personvern og sikkerhet → Mikrofon, og trykk Start.",
  unreachable: "Arvid fikk ikke kontakt med kontoen din fra denne datamaskinen. Koble til igjen under Innstillinger.",
  googleBusy: "Google kunne ikke ta imot møtet akkurat nå. Prøv Start igjen.",
  googleSetup: "Bedriftens Google-oppsett lar ikke Arvid bruke KI. Spør IT-kontakten din.",
  azureBusy: "Azure kunne ikke ta imot møtet akkurat nå. Prøv Start igjen.",
  azureSetup: "Bedriftens Azure-oppsett lar ikke Arvid bruke KI. Spør IT-kontakten din.",
};
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_1) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)";
/** Words the server, a vendor or the browser wrote: none may reach the screen or the trace. */
const FOREIGN = /SENTINEL|OpenAI|Event creation failed|Failed to fetch|Permission denied|Could not start within|core text|terminated|responding slowly/;

const nbT = (key: MessageKey, params?: Record<string, string | number>) =>
  (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
const useUA = (ua: string) => Object.defineProperty(navigator, "userAgent", { value: ua, configurable: true });

// A relay and a Direct hook as far as the dispatcher sees them. Each failure is
// told the way the core tells it: the classified trace line first, then the
// error's own text (which the screen must never show). The fake relay clears its
// event id and token on stop(), as the real hook does.
function rig(answers: { status?: () => Promise<unknown>; account?: () => Promise<unknown> } = {}, language: "en" | "nb" = "en") {
  const ctl = {
    relayStarts: [] as unknown[], directStarts: [] as unknown[], relayStops: 0, directStops: 0,
    invokes: [] as string[], traces: [] as Array<{ type: string; data: unknown }>,
    relay: null as null | {
      create: (id: string, access: string | null) => void;
      fail: (status: number | null, message: string) => void;
      failOther: (message: string) => void;
      mic: (name: string, message: string) => void;
      watchdog: () => void;
      serverError: (message: string) => void;
      warn: (message: string) => void;
      set: (state: string) => void;
    },
    direct: null as null | { live: () => void; fail: (message: string, name?: string) => void },
  };
  const useRelay = ((o: { onTrace?: (t: string, d?: unknown) => void } = {}) => {
    const [state, setState] = useState("disconnected");
    const [eventId, setEventId] = useState<string | null>(null);
    const [access, setAccess] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [warning, setWarning] = useState<string | null>(null);
    const failWith = (step: string, e: unknown, message: string) => act(() => {
      o.onTrace?.("startup_step", { step, at: "error", ...classifyStartError(e, step) });
      setError(message); setState("disconnected");
    });
    ctl.relay = {
      create: (id, acc) => act(() => { setEventId(id); setAccess(acc); setState("live"); }),
      fail: (status, message) => failWith("create_event", status !== null ? new RelayHttpError(status) : new TypeError(message), message),
      failOther: (message) => failWith("pcm_worklet", new Error(message), message),
      mic: (name, message) => failWith("getusermedia", Object.assign(new Error(message), { name }), message),
      watchdog: () => act(() => {
        o.onTrace?.("startup_step", { step: "watchdog", at: "fired", afterMs: 30_000 });
        setError("Could not start within 30 seconds. The session was abandoned and nothing was recorded — please try again.");
        setState("disconnected");
      }),
      serverError: (message) => act(() => { o.onTrace?.("ws", { side: "you", at: "server_error" }); setError(message); }),
      warn: (message) => act(() => { o.onTrace?.("ws", { side: "you", at: "server_warning" }); setWarning(message); }),
      set: (s) => act(() => { setState(s); }),
    };
    return {
      state, error, eventId, access, warning, audioNode: null, themNode: null,
      start: async (c: unknown) => { ctl.relayStarts.push(c); setError(null); setWarning(null); setState("connecting"); },
      stop: () => { ctl.relayStops += 1; setState("disconnected"); setEventId(null); setAccess(null); },
    };
  }) as unknown as AccountConnectionDeps["useRelay"];
  const useDirect = ((o: { onTrace?: (t: string, d?: unknown) => void } = {}) => {
    const [state, setState] = useState("disconnected");
    const [error, setError] = useState<string | null>(null);
    ctl.direct = {
      live: () => act(() => setState("live")),
      fail: (message, name) => act(() => {
        const step = name ? "audio" : "ai_live_start";
        o.onTrace?.("startup_step", { step, at: "error", ...classifyStartError(name ? Object.assign(new Error(message), { name }) : message, step) });
        setError(message); setState("disconnected");
      }),
    };
    return {
      state, error, eventId: null, access: null, warning: null, audioNode: null, themNode: null,
      start: async (c: unknown) => { ctl.directStarts.push(c); setError(null); setState("connecting"); },
      stop: () => { ctl.directStops += 1; setState("disconnected"); },
    };
  }) as unknown as AccountConnectionDeps["useDirect"];
  const deps: AccountConnectionDeps = {
    invoke: async (cmd) => {
      ctl.invokes.push(cmd);
      if (cmd === "ai_status_get") return (answers.status ?? (async () => ({ ready: true, account: true })))();
      if (cmd === "arvid_account_get") return (answers.account ?? (async () => ({ server: SERVER, key: KEY })))();
      throw new Error(`unexpected ${cmd}`);
    },
    useRelay, useDirect,
  };
  const shell = language === "nb" ? stubShell({ locale: "nb", t: nbT }) : stubShell();
  const wrapper = ({ children }: { children: ReactNode }) => <ShellServicesProvider value={shell}>{children}</ShellServicesProvider>;
  const hook = renderHook(() => useAccountConnection({ onTrace: (type, data) => ctl.traces.push({ type, data }) }, deps), { wrapper });
  return { ctl, hook };
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const start = async (h: ReturnType<typeof rig>["hook"]) => { await act(async () => { await h.result.current.start(CFG); }); };
const cloud = async () => ({ ready: true, account: false });

beforeEach(() => { beginCloudMeeting(); useUA(MAC_UA); });
afterEach(() => { delete (navigator as unknown as { userAgent?: string }).userAgent; });

describe("useAccountConnection: the cloud path", () => {
  it("without account, Start goes to the Direct hook with the same options and the relay is not started", async () => {
    const { ctl, hook } = rig({ status: cloud });
    await start(hook);
    expect(ctl.directStarts).toEqual([CFG]);
    expect(ctl.relayStarts).toEqual([]);
    expect(ctl.invokes).toEqual(["ai_status_get"]);
    expect(getSnapshot().mode).toBe("cloud");
  });

  it("a thrown or account-less ai_status_get is cloud", async () => {
    for (const status of [async () => { throw new Error("x"); }, async () => ({ ready: true }), async () => null]) {
      beginCloudMeeting();
      const { ctl, hook } = rig({ status });
      await start(hook);
      expect(ctl.relayStarts, String(status)).toEqual([]);
      expect(ctl.directStarts.length).toBe(1);
      hook.unmount();
    }
  });

  it("the four Rust live-start lines read through the page's words, en and nb", async () => {
    const rows: Array<[string, string]> = [[GOOGLE_BUSY, NB.googleBusy], [GOOGLE_SETUP, NB.googleSetup], [AZURE_BUSY, NB.azureBusy], [AZURE_SETUP, NB.azureSetup]];
    for (const [rust, words] of rows) {
      for (const [language, want] of [["en", rust], ["nb", words]] as const) {
        beginCloudMeeting();
        const { ctl, hook } = rig({ status: cloud }, language);
        await start(hook);
        ctl.direct!.fail(rust);
        expect(hook.result.current.error, `${language} ${rust}`).toBe(want);
        hook.unmount();
      }
    }
  });

  it("the microphone on the own cloud: the same line as on an account, never the browser's text", async () => {
    const { ctl, hook } = rig({ status: cloud });
    await start(hook);
    ctl.direct!.fail("SENTINEL Permission denied", "NotAllowedError");
    expect(hook.result.current.error).toBe(MIC_MAC);
  });

  it("any other own-cloud line is Rust's plain sentence, as it is", async () => {
    const { ctl, hook } = rig({ status: cloud });
    await start(hook);
    ctl.direct!.fail("Sign in again in Settings to use AI");
    expect(hook.result.current.error).toBe("Sign in again in Settings to use AI");
  });

  it("each own-cloud Start has its own failure: the microphone, then Rust's plain sentence", async () => {
    const { ctl, hook } = rig({ status: cloud });
    await start(hook);
    ctl.direct!.fail("SENTINEL Permission denied", "NotAllowedError");
    expect(hook.result.current.error).toBe(MIC_MAC);
    await start(hook);
    ctl.direct!.fail("Sign in again in Settings to use AI");
    expect(hook.result.current.error).toBe("Sign in again in Settings to use AI");
  });
});

describe("useAccountConnection: nothing of the Start before reaches the next one", () => {
  const gate = () => { let open!: (v: unknown) => void; const p = new Promise((r) => { open = r; }); return { p, open }; };

  it("after a 402, the next meeting's server error while live shows nothing", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.fail(402, "core 402");
    expect(hook.result.current.error).toBe(NO_CREDITS);
    await start(hook);
    ctl.relay!.create(ID, "acc-test");
    ctl.relay!.serverError("SENTINEL error of the next meeting");
    expect(hook.result.current.error).toBeNull();
  });

  it("a server error before live in the Start before is not shown while the next Start waits for the account", async () => {
    const g = gate();
    let calls = 0;
    const { ctl, hook } = rig({ account: () => (calls++ === 0 ? Promise.resolve({ server: SERVER, key: KEY }) : g.p) });
    await start(hook);
    ctl.relay!.serverError("SENTINEL before live");
    expect(hook.result.current.error).toBe(FAILED);
    ctl.relay!.set("disconnected");
    let second!: Promise<void>;
    act(() => { second = hook.result.current.start(CFG); });
    await flush();
    expect(hook.result.current.state).toBe("connecting");
    expect(hook.result.current.error).toBeNull();
    await act(async () => { g.open({ server: SERVER, key: KEY }); await second; });
    expect(hook.result.current.error).toBeNull();
  });

  it("after a meeting that went live, the next Start's server error before live says Arvid could not start the meeting", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.create(ID, "acc-test");
    act(() => hook.result.current.stop());
    await start(hook);
    ctl.relay!.serverError("SENTINEL before live");
    expect(hook.result.current.error).toBe(FAILED);
  });
});

describe("useAccountConnection: the account path", () => {
  it("starts the relay on the account's server and key, with no translation, never the Settings values", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    expect(ctl.directStarts).toEqual([]);
    expect(ctl.relayStarts.length).toBe(1);
    expect(ctl.relayStarts[0]).toMatchObject({
      baseUrl: SERVER, customerToken: KEY, targetLanguages: [], pipeline: "meeting", sourceLang: "no", eventName: "Weekly",
    });
    expect(JSON.stringify(ctl.relayStarts[0])).not.toContain("settings");
    expect(getSnapshot()).toMatchObject({ mode: "account", server: SERVER, key: KEY });
  });

  it("Rust's three plain account lines are shown as Rust wrote them, and nothing starts", async () => {
    const PLAIN = [
      "The Arvid account key is missing. Import the setup file again",
      "This computer is not connected to the Arvid account. Press Connect in Settings",
      "No Arvid account is set up",
    ];
    for (const line of PLAIN) {
      beginCloudMeeting();
      const { ctl, hook } = rig({ account: async () => { throw line; } });
      await start(hook);
      expect(ctl.relayStarts).toEqual([]);
      expect(ctl.directStarts).toEqual([]);
      expect(hook.result.current.error, line).toBe(line);
      expect(hook.result.current.state).toBe("disconnected");
      hook.unmount();
    }
  });

  it("any other refusal, a broken answer and a missing key read as one line; the trace names the reason by a word, never the text", async () => {
    const ROWS: Array<[() => Promise<unknown>, string]> = [
      [async () => { throw "Direct mode is off"; }, "direct_off"],
      [async () => { throw "Only the main window can start a meeting"; }, "not_main"],
      [async () => { throw "The account could not be read"; }, "unreadable"],
      [async () => { throw "SENTINEL keychain says no"; }, "other"],
      [async () => { throw new Error("SENTINEL thrown"); }, "other"],
      [async () => { throw ""; }, "other"],
      [async () => ({ server: SERVER }), "other"],
      [async () => null, "other"],
    ];
    for (const [account, reason] of ROWS) {
      beginCloudMeeting();
      const { ctl, hook } = rig({ account });
      await start(hook);
      expect(ctl.relayStarts).toEqual([]);
      expect(hook.result.current.error, reason).toBe(UNREACHABLE);
      expect(ctl.traces, reason).toContainEqual({ type: "account_stream", data: { at: "account_refused", reason } });
      expect(JSON.stringify(ctl.traces)).not.toMatch(/SENTINEL|Direct mode|main window|could not be read/);
      hook.unmount();
    }
  });

  it("copies the event id and the token into the holder, and keeps them after stop() until the next Start", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.create(ID, "acc-test");
    expect(getSnapshot()).toMatchObject({ eventId: ID, access: "acc-test" });
    act(() => hook.result.current.stop());
    expect(ctl.relayStops).toBe(1);
    expect(hook.result.current.eventId).toBeNull();
    expect(getSnapshot()).toMatchObject({ eventId: ID, access: "acc-test" });
    await start(hook);
    expect(getSnapshot()).toMatchObject({ eventId: null, access: null });
  });

  it("an event with no access token stops the relay, says Arvid could not start the meeting, and traces no_access", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.create(ID, null);
    await flush();
    expect(ctl.relayStops).toBe(1);
    expect(hook.result.current.error).toBe(FAILED);
    expect(ctl.traces).toContainEqual({ type: "account_stream", data: { at: "no_access" } });
  });

  it("401, 402 and 403 keep their lines; only the 402 is the line Top up keys on", async () => {
    const words: Array<[number, string]> = [
      [401, "This computer is no longer connected to the Arvid account."],
      [402, NO_CREDITS],
      [403, "The Arvid account is paused."],
    ];
    for (const [status, text] of words) {
      beginCloudMeeting();
      const { ctl, hook } = rig();
      await start(hook);
      ctl.relay!.fail(status, `SENTINEL core text ${status}`);
      expect(hook.result.current.error, String(status)).toBe(text);
      expect(noCreditsToStart(hook.result.current.error), String(status)).toBe(status === 402);
      hook.unmount();
    }
  });

  it("409 says a meeting is already running; every other status, the network and an unknown failure say Arvid could not start the meeting", async () => {
    for (const status of [409, 400, 404, 500, 502, 503, 504]) {
      beginCloudMeeting();
      const { ctl, hook } = rig();
      await start(hook);
      ctl.relay!.fail(status, `Event creation failed (${status}) SENTINEL`);
      expect(hook.result.current.error, String(status)).toBe(status === 409 ? RUNNING : FAILED);
      expect(noCreditsToStart(hook.result.current.error)).toBe(false);
      hook.unmount();
    }
    for (const failure of ["network", "other"] as const) {
      beginCloudMeeting();
      const { ctl, hook } = rig();
      await start(hook);
      if (failure === "network") ctl.relay!.fail(null, "Failed to fetch SENTINEL");
      else ctl.relay!.failOther("SENTINEL worklet died");
      expect(hook.result.current.error, failure).toBe(FAILED);
      hook.unmount();
    }
  });

  it("the microphone, by the browser's kind: one line on macOS and one on Windows, never the browser's text", async () => {
    for (const name of ["NotAllowedError", "NotFoundError", "NotReadableError"]) {
      for (const [ua, want] of [[MAC_UA, MIC_MAC], [WIN_UA, MIC_WIN]] as const) {
        useUA(ua);
        beginCloudMeeting();
        const { ctl, hook } = rig();
        await start(hook);
        ctl.relay!.mic(name, "SENTINEL Permission denied");
        expect(hook.result.current.error, `${name} ${ua}`).toBe(want);
        hook.unmount();
      }
    }
  });

  it("the start watchdog says Arvid could not start the meeting in time", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.watchdog();
    expect(hook.result.current.error).toBe(TIMED_OUT);
  });

  it("a server warning is never shown: while connecting, live and after", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.warn("SENTINEL OpenAI responding slowly (900ms behind)");
    expect(hook.result.current.warning).toBeNull();
    ctl.relay!.create(ID, "acc-test");
    ctl.relay!.warn("OpenAI session ended cleanly");
    expect(hook.result.current.warning).toBeNull();
    expect(hook.result.current.error).toBeNull();
  });

  it("a server error while live, while reconnecting, live again and after Stop shows nothing", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.create(ID, "acc-test");
    ctl.relay!.serverError("OpenAI session terminated unexpectedly SENTINEL");
    expect(hook.result.current.error).toBeNull();
    ctl.relay!.set("reconnecting");
    expect(hook.result.current.error).toBeNull();
    ctl.relay!.set("live");
    expect(hook.result.current.error).toBeNull();
    act(() => hook.result.current.stop());
    expect(hook.result.current.error).toBeNull();
  });

  it("the server's refusal frames (a reason and a message, as warning or error) show nothing; the trace keeps its markers and no text", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.create(ID, "acc-test");
    ctl.relay!.warn("SENTINEL-vendor is unavailable; retrying");
    expect(hook.result.current.warning).toBeNull();
    expect(hook.result.current.error).toBeNull();
    ctl.relay!.serverError("spend limit reached: the service ends");
    expect(hook.result.current.error).toBeNull();
    ctl.relay!.set("reconnecting");
    expect(hook.result.current.error).toBeNull();
    expect(ctl.traces).toContainEqual({ type: "ws", data: { side: "you", at: "server_warning" } });
    expect(ctl.traces).toContainEqual({ type: "ws", data: { side: "you", at: "server_error" } });
    expect(JSON.stringify(ctl.traces)).not.toMatch(/unavailable|spend limit|SENTINEL/);
  });

  it("a server error before the meeting went live says Arvid could not start the meeting", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    expect(hook.result.current.state).toBe("connecting");
    ctl.relay!.serverError("STT relay construction failed: SENTINEL boom");
    expect(hook.result.current.error).toBe(FAILED);
    ctl.relay!.set("disconnected");
    expect(hook.result.current.error).toBe(FAILED);
  });

  it("each Start has its own failure: a 402, then a network failure, then a 409", async () => {
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.fail(402, "core 402");
    expect(hook.result.current.error).toBe(NO_CREDITS);
    await start(hook);
    ctl.relay!.fail(null, "core network");
    expect(hook.result.current.error).toBe(FAILED);
    await start(hook);
    ctl.relay!.fail(409, "core 409");
    expect(hook.result.current.error).toBe(RUNNING);
  });

  it("nb: every line the dispatcher writes reads in Norwegian; the 402 keeps the line Top up keys on", async () => {
    const run = async (fail: (r: NonNullable<ReturnType<typeof rig>["ctl"]["relay"]>) => void) => {
      beginCloudMeeting();
      const { ctl, hook } = rig({}, "nb");
      await start(hook);
      fail(ctl.relay!);
      const error = hook.result.current.error;
      hook.unmount();
      return error;
    };
    expect(await run((r) => r.fail(409, "x"))).toBe(NB.running);
    expect(await run((r) => r.fail(500, "x"))).toBe(NB.failed);
    expect(await run((r) => r.watchdog())).toBe(NB.timedOut);
    expect(await run((r) => r.mic("NotAllowedError", "x"))).toBe(NB.micMac);
    useUA(WIN_UA);
    expect(await run((r) => r.mic("NotFoundError", "x"))).toBe(NB.micWin);
    expect(await run((r) => r.fail(402, "x"))).toBe(NO_CREDITS);
    beginCloudMeeting();
    const { hook } = rig({ account: async () => { throw "Direct mode is off"; } }, "nb");
    await start(hook);
    expect(hook.result.current.error).toBe(NB.unreachable);
  });

  it("no text the server, a vendor or the browser wrote reaches the screen or the trace", async () => {
    const seen: Array<string | null> = [];
    const { ctl, hook } = rig();
    await start(hook);
    ctl.relay!.warn("SENTINEL warning");
    seen.push(hook.result.current.error, hook.result.current.warning);
    ctl.relay!.serverError("SENTINEL error before live");
    seen.push(hook.result.current.error);
    ctl.relay!.set("disconnected");
    await start(hook);
    ctl.relay!.mic("NotAllowedError", "SENTINEL Permission denied");
    seen.push(hook.result.current.error);
    await start(hook);
    ctl.relay!.fail(500, "Event creation failed (500) SENTINEL");
    seen.push(hook.result.current.error);
    await start(hook);
    ctl.relay!.create(ID, "acc-test");
    ctl.relay!.serverError("OpenAI session terminated unexpectedly SENTINEL");
    seen.push(hook.result.current.error, hook.result.current.warning);
    for (const s of seen) expect(s ?? "").not.toMatch(FOREIGN);
    expect(JSON.stringify(ctl.traces)).not.toMatch(FOREIGN);
  });
});

describe("useAccountConnection: the pending window", () => {
  const gate = () => { let open!: (v: unknown) => void; const p = new Promise((r) => { open = r; }); return { p, open }; };

  it("while arvid_account_get is pending the state is connecting, a second Start does nothing, and Stop cancels both hooks", async () => {
    const g = gate();
    const { ctl, hook } = rig({ account: () => g.p });
    let first!: Promise<void>;
    act(() => { first = hook.result.current.start(CFG); });
    await flush();
    expect(hook.result.current.state).toBe("connecting");
    await act(async () => { await hook.result.current.start(CFG); });
    act(() => hook.result.current.stop());
    expect(ctl.relayStops + ctl.directStops).toBe(0);
    await act(async () => { g.open({ server: SERVER, key: KEY }); await first; });
    expect(ctl.relayStarts).toEqual([]);
    expect(ctl.directStarts).toEqual([]);
    expect(ctl.invokes.filter((c) => c === "arvid_account_get").length).toBe(1);
    expect(hook.result.current.state).toBe("disconnected");
    expect(getSnapshot().key).toBeNull();
  });

  it("a Stop while ai_status_get is pending starts nothing either", async () => {
    const g = gate();
    const { ctl, hook } = rig({ status: () => g.p });
    let first!: Promise<void>;
    act(() => { first = hook.result.current.start(CFG); });
    expect(hook.result.current.state).toBe("connecting");
    act(() => hook.result.current.stop());
    await act(async () => { g.open({ account: false }); await first; });
    expect(ctl.directStarts).toEqual([]);
    expect(ctl.relayStarts).toEqual([]);
    expect(hook.result.current.state).toBe("disconnected");
  });

  it("a live-time server error of the meeting before is not shown while the next Start waits for the account", async () => {
    const g = gate();
    let calls = 0;
    const { ctl, hook } = rig({ account: () => (calls++ === 0 ? Promise.resolve({ server: SERVER, key: KEY }) : g.p) });
    await start(hook);
    ctl.relay!.create(ID, "acc-test");
    ctl.relay!.serverError("SENTINEL frame of the meeting before");
    act(() => hook.result.current.stop());
    let second!: Promise<void>;
    act(() => { second = hook.result.current.start(CFG); });
    await flush();
    expect(hook.result.current.state).toBe("connecting");
    expect(hook.result.current.error).toBeNull();
    await act(async () => { g.open({ server: SERVER, key: KEY }); await second; });
    expect(hook.result.current.error).toBeNull();
  });
});
