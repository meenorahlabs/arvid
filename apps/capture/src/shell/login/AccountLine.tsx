// The sidebar's bottom line: who is signed in, or that nobody is. Name and email
// are all it ever renders from the view; the line draws its own soft box. Nothing while loading, on a computer
// without the sign-in. In Direct mode with no valid setup it shows "Set up sign-in" (opens Settings → Account).
// An Arvid account set up through its website says whether this computer is connected, and a click
// while it is not starts the same connect as Settings (useArvidConnect). A key-file account has no site
// and keeps the plain line.
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import type { LoginView } from "./useLogin";
import type { ArvidConnect } from "./useArvidConnect";
import { accountConnectState } from "./accountState";
import { shortSiteName } from "./siteName";

const BASE = "h-auto w-full justify-start whitespace-normal rounded-[8px] bg-background px-2.5 py-2 text-left text-xs";

type ConnectLine = Pick<ArvidConnect, "view" | "connecting" | "connect">;

export function AccountLine({ view, site, connect, t, onOpenSettings }: { view: LoginView | null; site?: string | null; connect?: ConnectLine | null; t: Translate; onOpenSettings: () => void }) {
  const setup = view?.direct === true ? view.setup : null;
  // An Arvid account has no sign-in: the line names the account. This comes before the "no setup" line below.
  if (setup?.state === "account" && view?.supported) {
    const name = shortSiteName(site);
    const state = accountConnectState(connect);
    if (state === "connecting") {
      return (
        <Button variant="ghost" size="sm" className={`${BASE} text-sidebar-foreground`} title={t("shell.sidebar.accountConnectingTitle")} onClick={onOpenSettings}>
          {t("shell.sidebar.accountConnecting")}
        </Button>
      );
    }
    if (state === "notConnected") {
      return (
        <Button variant="ghost" size="sm" className={`${BASE} text-amber-700`} title={t("shell.sidebar.accountNotConnectedTitle")} onClick={() => connect?.connect()}>
          {t("shell.sidebar.accountNotConnected")}
        </Button>
      );
    }
    if (state === "connected" && name) {
      return (
        <Button variant="ghost" size="sm" className={`${BASE} text-sidebar-foreground`} onClick={onOpenSettings}>
          {t("shell.sidebar.accountConnected", { host: name })}
        </Button>
      );
    }
    return (
      <Button variant="ghost" size="sm" className={`${BASE} text-sidebar-foreground`} onClick={onOpenSettings}>
        {name ? t("shell.sidebar.accountArvid", { host: name }) : t("shell.sidebar.accountArvidPlain")}
      </Button>
    );
  }
  if (setup && setup.state !== "ready" && view?.supported) {
    return (
      <Button variant="ghost" size="sm" className={`${BASE} text-sidebar-foreground`} title={t("shell.sidebar.accountSetUpTitle")} onClick={onOpenSettings}>
        {t("shell.sidebar.accountSetUp")}
      </Button>
    );
  }
  switch (view?.status) {
    case "signedIn": {
      const name = view.name ?? "";
      const email = view.email ?? "";
      return (
        <Button variant="ghost" size="sm" className={`${BASE} flex-col items-start gap-0 text-sidebar-foreground`} title={t("shell.sidebar.accountSignedInTitle", { name, email })} onClick={onOpenSettings}>
          <span className="w-full truncate text-foreground">{name}</span>
          {email !== name && <span className="w-full truncate text-muted-foreground">{email}</span>}
        </Button>
      );
    }
    case "signedOut":
      return (
        <Button variant="ghost" size="sm" className={`${BASE} text-sidebar-foreground`} title={t(view.direct ? "shell.sidebar.accountSignedOutTitleDirect" : "shell.sidebar.accountSignedOutTitle")} onClick={onOpenSettings}>
          {t("shell.sidebar.accountSignedOut")}
        </Button>
      );
    case "signingIn":
      return <p className="rounded-[8px] bg-background px-2.5 py-2 text-xs text-sidebar-foreground">{t("shell.sidebar.accountSigningIn")}</p>;
    case "needsSignIn":
      return (
        <Button variant="ghost" size="sm" className={`${BASE} text-amber-700`} title={view.reason ?? undefined} onClick={onOpenSettings}>
          {t("shell.sidebar.accountNeedsSignIn")}
        </Button>
      );
    default:
      return null;
  }
}
