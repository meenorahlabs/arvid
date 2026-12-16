// Whether a meeting can start in the open build, and the copy that says why
// not. The Rust side answers (`ai_status_get`: signed in, project set, and a
// reason when not). It is asked again on every sign-in status event and when
// the window gains focus, so a project file added after signing in is picked
// up (Rust looks for a missing file again on each ask).
//
// It listens first and asks second, the order useLogin uses, so a change
// between the two cannot be missed; an answer still in flight is dropped when a
// newer ask or event has come.
//
// The hint follows Rust's reason. The reasons are fixed sentences (pinned on the
// Rust side by its status tests); each maps to its own i18n key, and any other
// reason, or none, gets the general key.
import { useEffect, useState } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import type { MessageKey } from "@/shell/services";

export interface ReadyDeps {
  invoke: (cmd: string, args?: unknown) => Promise<unknown>;
  listen: (event: string, handler: (e: { payload: unknown }) => void) => Promise<() => void>;
}

const DEFAULT_DEPS: ReadyDeps = {
  invoke: tauriInvoke as ReadyDeps["invoke"],
  listen: tauriListen as ReadyDeps["listen"],
};

export const AI_STATUS_COMMAND = "ai_status_get";
const LOGIN_STATUS_EVENT = "login:status";
const FALLBACK_KEY: MessageKey = "capture.setup.aiNotReadyTitle";

/** The i18n key for one of Rust's reasons. */
function hintKeyFor(reason: string | null): MessageKey {
  if (reason === "Sign in in Settings to use AI") return "capture.setup.aiSignInTitle";
  if (reason?.startsWith("Add the Google Cloud project")) return "capture.setup.aiProjectTitle";
  if (reason?.startsWith("ai.json:")) return "capture.setup.aiProjectInvalidTitle";
  return FALLBACK_KEY;
}

/** `known` is false until an answer (or a failed ask) has come, and again after a sign-in event until the next one. */
type Status = { known: boolean; ready: boolean; reason: string | null; account: boolean; languages: readonly string[] | null };
const NOT_KNOWN: Status = { known: false, ready: false, reason: null, account: false, languages: null };

/** Our codes for what the service takes: a list of texts with at least one in it, else null (the whole list). */
function readLanguages(raw: unknown): readonly string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((c) => typeof c === "string")) return null;
  return raw as string[];
}

export function useDirectReady(
  _settings: { serverUrl: string; token: string },
  deps: ReadyDeps = DEFAULT_DEPS,
): { ready: boolean; known: boolean; notReadyHintKey: MessageKey; account: boolean; languages: readonly string[] | null } {
  const [status, setStatus] = useState<Status>(NOT_KNOWN);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let asked = 0;
    const ask = async () => {
      const mine = ++asked;
      // A failed ask is an answer too: not ready, and known, so the screen may say so.
      let answer: Status = { ...NOT_KNOWN, known: true };
      try {
        const a = (await deps.invoke(AI_STATUS_COMMAND)) as { ready?: unknown; reason?: unknown; account?: unknown; languages?: unknown } | null;
        answer = {
          known: true,
          ready: a?.ready === true,
          reason: typeof a?.reason === "string" && a.reason !== "" ? a.reason : null,
          account: a?.account === true,
          languages: readLanguages(a?.languages),
        };
      } catch { /* not ready */ }
      if (!disposed && mine === asked) setStatus(answer);
    };
    const onFocus = () => { void ask(); };
    void (async () => {
      const un = await deps.listen(LOGIN_STATUS_EVENT, (e) => {
        if ((e.payload as { status?: unknown } | null)?.status !== "signedIn") {
          asked += 1;       // an answer in flight is older than this event
          setStatus(NOT_KNOWN);
        }
        void ask();
      });
      if (disposed) { un(); return; }
      unlisten = un;
      window.addEventListener("focus", onFocus);
      // After the listener exists: a status that changes between the two cannot be missed.
      await ask();
    })();
    return () => { disposed = true; unlisten?.(); window.removeEventListener("focus", onFocus); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    ready: status.ready,
    // Whether `ready` is an answer yet: the screen says "Not connected" only once it is.
    known: status.known,
    notReadyHintKey: status.ready ? FALLBACK_KEY : hintKeyFor(status.reason),
    // The meeting goes to an Arvid account: Translate and Upload are hidden.
    account: status.account,
    // What the person's own cloud takes, in our codes; null cuts nothing from the list.
    languages: status.languages,
  };
}
