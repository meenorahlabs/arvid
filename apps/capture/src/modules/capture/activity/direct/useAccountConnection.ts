// The open build's meeting connection: the relay hook's shape, answered by one
// of two pieces chosen at every Start. Rust's `ai_status_get.account` says which:
//
//   false  the person's own cloud: the Direct-mode hook (useDirectConnection),
//          started with the options the session passed, exactly as before.
//   true   an Arvid account: the core relay hook (useRelayConnection) started
//          against the account's server with the account's key. The server and
//          the key come from `arvid_account_get`, never from the Settings
//          fields; no translation is asked.
//
// Both hooks run on every render (the rule of hooks forbids choosing one at run
// time): an idle relay hook does nothing until `start`, and an idle Direct hook
// is only state.
//
// The pending window: the two awaits before a hook takes over (`ai_status_get`,
// and `arvid_account_get`, which can wait on a Keychain prompt) would leave both
// hooks `disconnected`. So the dispatcher answers `connecting` from the call of
// `start` until a hook has taken over (the session then reports `busy`, which
// holds an import off), ignores a second `start`, and lets `stop` cancel it.
//
// What the screen reads. On an account the line comes from this Start's own
// trace (the kind and status of the failed step, or the watchdog), never from a
// text the server or the browser wrote: 401, 402 and 403 keep their words, 409
// says a meeting is already running, a 422 that the platform named
// `language_not_offered` says the language can't be used right now (the create
// tap read that from a copy of the answer; every other 422 is a failure like the
// rest), the microphone has one line per system, every other failure says Arvid could not start the meeting. A server warning
// is never shown, and a server error is shown only when it came before the
// meeting went live in this Start. The account read keeps Rust's three plain
// lines and says every other refusal in one line. On the person's own cloud the
// Direct hook's error passes as it is, except the four Rust start sentences,
// which read through the page's words, and the microphone.
//
// The trace keeps its lines and gets no text: the one `account_stream` line
// carries a fixed word, and no line carries an address, a key or a token.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { useRelayConnection } from "@arvid/core/hooks/useRelayConnection";
import { useDirectConnection } from "./useDirectConnection";
import { resetVisionLatch } from "./accountDescribe";
import { accountStartWords, payerStartWords } from "./accountStartWords";
import { forgetOwnCredits, languageRefused, refusedPayer } from "./createTap";
import { useShell, type MessageKey, type Translate } from "@/shell/services";
import {
  beginAccountMeeting, beginCloudMeeting, getSnapshot, setAccountEvent, subscribe,
} from "./accountMeeting";

type Relay = ReturnType<typeof useRelayConnection>;
type Direct = ReturnType<typeof useDirectConnection>;
type StartOptions = Parameters<Relay["start"]>[0];

export interface AccountConnectionDeps {
  invoke: (cmd: string, args?: unknown) => Promise<unknown>;
  useRelay: typeof useRelayConnection;
  useDirect: typeof useDirectConnection;
}

const DEFAULT_DEPS: AccountConnectionDeps = {
  invoke: tauriInvoke as AccountConnectionDeps["invoke"],
  useRelay: useRelayConnection,
  useDirect: useDirectConnection,
};

/** Rust's three plain lines from `arvid_account_get` (arvid_account.rs), shown as they are. */
export const PLAIN_ACCOUNT_LINES: readonly string[] = [
  "The Arvid account key is missing. Import the setup file again",
  "This computer is not connected to the Arvid account. Press Connect in Settings",
  "No Arvid account is set up",
];

/** Rust's four live-start sentences (ai/commands.rs) and the page's words for each. */
export const CLOUD_START_LINES: Readonly<Record<string, MessageKey>> = {
  "Google could not take the meeting right now. Try Start again.": "capture.start.googleBusy",
  "Your company's Google setup does not let Arvid use AI. Ask your IT contact.": "capture.start.googleSetup",
  "Azure could not take the meeting right now. Try Start again.": "capture.start.azureBusy",
  "Your company's Azure setup does not let Arvid use AI. Ask your IT contact.": "capture.start.azureSetup",
};

const MIC_KINDS = ["NotAllowedError", "NotFoundError", "NotReadableError"];

// The trace's fixed word for each refusal of the account read.
const REFUSAL_REASONS: Readonly<Record<string, string>> = {
  "Direct mode is off": "direct_off",
  "Only the main window can start a meeting": "not_main",
  "No Arvid account is set up": "no_account",
  "The Arvid account key is missing. Import the setup file again": "no_key",
  "This computer is not connected to the Arvid account. Press Connect in Settings": "not_connected",
  "The account could not be read": "unreadable",
};

/** What a Start's failed step looked like on the trace: a kind and a status, or the watchdog. */
type StartFailure = { kind: string; status: number | null } | "watchdog";

const micLine = (t: Translate): string =>
  t(/windows/i.test(navigator.userAgent) ? "capture.start.micWindows" : "capture.start.micMac");

/** The account path's line for this Start's failure; null when the server's text would be all there is. */
function accountLine(failure: StartFailure | null, earlyServerError: boolean, t: Translate): string | null {
  if (failure === "watchdog") return t("capture.start.timedOut");
  if (failure !== null) {
    if (failure.kind === "http") {
      if (failure.status === 409) return t("capture.start.alreadyRunning");
      const payer = failure.status === 402 ? refusedPayer() : null;
      if (payer !== null) return payerStartWords(payer);
      if (failure.status === 422 && languageRefused()) return t("capture.start.language");
      return (failure.status !== null ? accountStartWords(failure.status) : null) ?? t("capture.start.failed");
    }
    return MIC_KINDS.includes(failure.kind) ? micLine(t) : t("capture.start.failed");
  }
  return earlyServerError ? t("capture.start.failed") : null;
}

export interface AccountConnectionOptions {
  onTrace?: (type: string, data?: unknown) => void;
}

export function useAccountConnection(opts: AccountConnectionOptions = {}, deps: AccountConnectionDeps = DEFAULT_DEPS) {
  const onTraceRef = useRef(opts.onTrace);
  onTraceRef.current = opts.onTrace;
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const trace = useCallback((type: string, data?: unknown): void => {
    try { onTraceRef.current?.(type, data); } catch { /* never break capture */ }
  }, []);

  const { t } = useShell();
  const tRef = useRef(t);
  tRef.current = t;

  // This Start's failure, read off the core's own trace lines (the shape
  // classifyStartError gives, and the watchdog's), and whether the server's
  // error frame came before the meeting went live. All reset at every Start.
  const failureRef = useRef<StartFailure | null>(null);
  const earlyServerErrorRef = useRef(false);
  const wasLiveRef = useRef(false);
  const tapped = useCallback((type: string, data?: unknown): void => {
    const d = data as { at?: unknown; step?: unknown; kind?: unknown; status?: unknown } | null;
    if (type === "startup_step") {
      if (d?.step === "watchdog") failureRef.current = "watchdog";
      else if (d?.at === "error" && typeof d.kind === "string") {
        failureRef.current = { kind: d.kind, status: typeof d.status === "number" ? d.status : null };
      }
    } else if (type === "ws" && d?.at === "server_error") {
      const state = relayRef.current.state;
      if (!wasLiveRef.current && state !== "live" && state !== "reconnecting") earlyServerErrorRef.current = true;
    }
    trace(type, data);
  }, [trace]);

  // The microphone kind of the Direct hook's failed start, from its trace.
  const directMicRef = useRef(false);
  const tappedDirect = useCallback((type: string, data?: unknown): void => {
    const d = data as { at?: unknown; kind?: unknown } | null;
    if (type === "startup_step" && d?.at === "error" && typeof d.kind === "string" && MIC_KINDS.includes(d.kind)) {
      directMicRef.current = true;
    }
    trace(type, data);
  }, [trace]);

  const direct = deps.useDirect({ onTrace: tappedDirect });
  const relay = deps.useRelay({ onTrace: tapped });
  const directRef = useRef(direct);
  directRef.current = direct;
  const relayRef = useRef(relay);
  relayRef.current = relay;
  if (relay.state === "live") wasLiveRef.current = true;

  const meeting = useSyncExternalStore(subscribe, getSnapshot);
  const account = meeting.mode === "account";
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const cancelRef = useRef(false);
  // An error of the dispatcher's own: a refused account, or a create answer with no live text.
  const [ownError, setOwnError] = useState<string | null>(null);

  const start = useCallback(async (cfg: StartOptions): Promise<void> => {
    if (pendingRef.current) return;
    const running = getSnapshot().mode === "account" ? relayRef.current.state : directRef.current.state;
    if (running !== "disconnected") return;
    pendingRef.current = true;
    cancelRef.current = false;
    failureRef.current = null;
    earlyServerErrorRef.current = false;
    wasLiveRef.current = false;
    directMicRef.current = false;
    setOwnError(null);
    setPending(true);
    try {
      let isAccount = false;
      try {
        const s = (await depsRef.current.invoke("ai_status_get")) as { account?: unknown } | null;
        isAccount = s?.account === true;
      } catch { /* a broken answer is never an account */ }
      if (cancelRef.current) return;
      if (!isAccount) {
        forgetOwnCredits();
        beginCloudMeeting();
        void directRef.current.start(cfg as unknown as Parameters<Direct["start"]>[0]);
        return;
      }
      let got: { server?: unknown; key?: unknown } | null;
      try {
        got = (await depsRef.current.invoke("arvid_account_get")) as { server?: unknown; key?: unknown } | null;
      } catch (e) {
        if (cancelRef.current) return;
        forgetOwnCredits();
        const line = typeof e === "string" ? e : "";
        trace("account_stream", { at: "account_refused", reason: REFUSAL_REASONS[line] ?? "other" });
        setOwnError(PLAIN_ACCOUNT_LINES.includes(line) ? line : tRef.current("capture.start.accountUnreachable"));
        return;
      }
      if (cancelRef.current) return;
      if (typeof got?.server !== "string" || typeof got.key !== "string" || got.server === "" || got.key === "") {
        forgetOwnCredits();
        trace("account_stream", { at: "account_refused", reason: "other" });
        setOwnError(tRef.current("capture.start.accountUnreachable"));
        return;
      }
      beginAccountMeeting({ server: got.server, key: got.key });
      resetVisionLatch();
      void relayRef.current.start({
        ...cfg,
        baseUrl: got.server,
        customerToken: got.key,
        targetLanguages: [],
        pipeline: "meeting",
      }).catch(() => {});
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, []);

  const stop = useCallback(() => {
    forgetOwnCredits();
    if (pendingRef.current) { cancelRef.current = true; return; }
    (getSnapshot().mode === "account" ? relayRef.current : directRef.current).stop();
  }, []);

  // The relay's event id and token into the holder (non-null values only).
  useEffect(() => {
    if (account) setAccountEvent(relay.eventId, relay.access);
  }, [account, relay.eventId, relay.access]);

  // A meeting is never recorded with no live text and no message.
  useEffect(() => {
    if (!account || relay.eventId === null || relay.access !== null) return;
    trace("account_stream", { at: "no_access" });
    relay.stop();
    setOwnError(tRef.current("capture.start.failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, relay.eventId, relay.access]);

  const active = account ? relay : direct;
  let error: string | null;
  if (ownError !== null) error = ownError;
  else if (account) error = relay.error === null ? null : accountLine(failureRef.current, earlyServerErrorRef.current && !wasLiveRef.current, t);
  else if (direct.error === null) error = null;
  else if (directMicRef.current) error = micLine(t);
  else error = CLOUD_START_LINES[direct.error] ? t(CLOUD_START_LINES[direct.error]) : direct.error;

  return {
    ...active,
    warning: account ? null : active.warning,
    state: pending ? ("connecting" as const) : active.state,
    error,
    start,
    stop,
  };
}
