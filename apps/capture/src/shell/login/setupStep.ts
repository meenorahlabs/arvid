// What stands between this computer and its first meeting, as one step Home shows in place of Start: built from what
// the shell already knows (the sign-in's view and the Arvid account's connect state, the same `accountConnectState`
// the sidebar line reads), never asked for again. Null when nothing does.
//   - An Arvid account set up through its website: connect, then wait for the browser; "connected" only right after
//     this session saw it connect, until a meeting starts (`justConnected`).
//   - An own cloud (Direct mode) without valid setup files: import them. With them, signed out: sign in.
//   - The team build, signed out: sign in.
// A computer without the sign-in, a key-file account and every state while it loads show nothing.
import { useState } from "react";
import type { AccountConnectState } from "../contract";
import type { LoginProviderId, LoginView } from "./useLogin";

export type SetupStep =
  | { kind: "connect" }
  | { kind: "waiting" }
  | { kind: "connected" }
  | { kind: "import" }
  | { kind: "signIn"; provider: LoginProviderId }
  | { kind: "signingIn" };

export function setupStep(view: LoginView | null, account: AccountConnectState, justConnected: boolean): SetupStep | null {
  if (account === "notConnected") return { kind: "connect" };
  if (account === "connecting") return { kind: "waiting" };
  if (account === "connected") return justConnected ? { kind: "connected" } : null;
  if (!view?.supported) return null;
  const setup = view.direct === true ? view.setup ?? null : null;
  if (view.direct === true && setup?.state === "account") return null;
  if (view.direct === true && setup?.state !== "ready") return { kind: "import" };
  if (view.status === "signingIn") return { kind: "signingIn" };
  if (view.status === "signedOut" || view.status === "needsSignIn") {
    return { kind: "signIn", provider: view.provider === "microsoft" ? "microsoft" : "google" };
  }
  return null;
}

/** Whether this session saw the account connect (from not connected, or connecting), and no meeting has run since. */
export function useJustConnected(account: AccountConnectState, busy: boolean): boolean {
  const [seen, setSeen] = useState({ account, just: false });
  let just = seen.just;
  if (seen.account !== account) {
    just = account === "connected" && (seen.account === "notConnected" || seen.account === "connecting") ? true : account === "connected" && just;
  }
  if (busy) just = false;
  if (seen.account !== account || seen.just !== just) setSeen({ account, just });
  return just;
}
