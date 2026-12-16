// Home's setup panel, wired: the step from the sign-in's view and the Arvid account's connect state (setupStep.ts), and
// the actions Settings already has (Connect and its Cancel, Sign in and its Cancel, Settings for the import). Shell
// calls it once and hands Home the result: null while nothing stands before a meeting, else a render of the panel
// around the buttons Home would have shown.
import type { ReactNode } from "react";
import type { Translate } from "../i18n";
import type { LoginView } from "../login/useLogin";
import type { ArvidConnect } from "../login/useArvidConnect";
import { accountConnectState } from "../login/accountState";
import { setupStep, useJustConnected } from "../login/setupStep";
import { shortSiteName } from "../login/siteName";
import { SetupPanel } from "./SetupPanel";

export type HomeSetup = ((buttons: ReactNode) => ReactNode) | null;

export function useHomeSetup({ view, signIn, cancelSignIn, connect, busy, t, openSettings }: {
  view: LoginView | null;
  signIn: () => void;
  cancelSignIn: () => void;
  connect: Pick<ArvidConnect, "view" | "connecting" | "connect" | "cancel">;
  /** A module runs something: a meeting has started, so "connected" has done its work. */
  busy: boolean;
  t: Translate;
  openSettings: () => void;
}): HomeSetup {
  const account = accountConnectState(connect);
  const just = useJustConnected(account, busy);
  const step = setupStep(view, account, just);
  if (!step) return null;
  const site = shortSiteName(connect.view?.site);
  const actions = { onConnect: connect.connect, onCancelConnect: connect.cancel, onSignIn: signIn, onCancelSignIn: cancelSignIn, onOpenSettings: openSettings };
  return (buttons) => <SetupPanel step={step} site={site} buttons={buttons} t={t} actions={actions} />;
}
