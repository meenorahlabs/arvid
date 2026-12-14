// The "Account" section of Settings: the sign-in's status and the one button
// that state allows. Props-only (shell rule 1). The strings carry a name and an
// email, never a token.
import { CloudIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import { ArvidConnectRow } from "./ArvidConnectRow";
import { SetupImport, StorageLine, destinationText } from "./SetupImport";
import type { ArvidConnect } from "./useArvidConnect";
import type { LoginView, SetupFile, SetupPreview } from "./useLogin";

export function LoginSection({ view, t, onSignIn, onCancel, onSignOut, onCheck, onSave, connect }: {
  view: LoginView; t: Translate; onSignIn: () => void; onCancel: () => void; onSignOut: () => void;
  onCheck?: (files: SetupFile[]) => Promise<SetupPreview>; onSave?: (files: SetupFile[]) => Promise<void>;
  /** Direct mode: the Arvid account's Connect row, shown in the account branch only. */
  connect?: ArvidConnect;
}) {
  // Direct mode (open build): the setup decides what the row offers. Anything else is today's row.
  const setup = view.direct === true ? view.setup ?? null : null;
  const dest = setup?.state === "ready" ? setup.destination : null;
  // An Arvid account: no sign-in, so no sign-in button either; a new file may replace the key.
  const account = setup?.state === "account" ? setup.destination : null;
  const microsoft = view.provider === "microsoft";
  const signInLabel = t(microsoft ? "shell.settings.loginSignInMicrosoft" : "shell.settings.loginSignIn");
  // The signed-out row names the configured provider and, for Google, its domain. The plain "Google" label is only a fallback: a Google setup always names its domain.
  const providerLabel = microsoft ? t("shell.settings.loginProviderMicrosoft")
    : view.signInDomain ? t("shell.settings.loginProviderDomain", { domain: view.signInDomain }) : t("shell.settings.loginProvider");
  // The account's own website serves the public how-to page; no site (open build before setup) means no link.
  // Rust sends the site as a bare host: https, or http for localhost (accepted only in a dev build).
  const site = connect?.view?.site?.replace(/\/+$/, "");
  const ownCloudUrl = site ? `${/^localhost(:\d+)?$/.test(site) ? "http" : "https"}://${site}/own-cloud` : null;
  const otherSetup = <SetupImport t={t} variant="link" onCheck={onCheck} onSave={onSave} />;
  return (
    <div className="space-y-2 border-t border-border/70 pt-4">
      <p className="font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">{t("shell.settings.loginTitle")}</p>
      {!view.supported ? (
        <p className="text-xs text-muted-foreground">{t("shell.settings.loginUnsupported")}</p>
      ) : account ? (
        <>
          <p className="text-sm">{destinationText(t, account, "Destination", connect?.view?.site ?? null)}</p>
          {connect && <ArvidConnectRow t={t} connect={connect} />}
          {ownCloudUrl ? (
            <div role="group" aria-label={t("shell.settings.ownCloudTitle")} className="space-y-2.5 rounded-lg border border-border bg-secondary p-3">
              <div className="flex items-center gap-2 text-sm">
                <CloudIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>{t("shell.settings.ownCloudTitle")}</span>
              </div>
              <p className="text-xs text-muted-foreground">{t("shell.settings.ownCloudText", { product: "Arvid" })}</p>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" size="sm" onClick={() => connect?.openUrl(ownCloudUrl)}>{t("shell.settings.ownCloudLink")}</Button>
                {otherSetup}
              </div>
            </div>
          ) : otherSetup}
        </>
      ) : setup && setup.state !== "ready" ? (
        <>
          <p className="text-xs text-muted-foreground">{setup.state === "invalid" && setup.reason ? setup.reason : t("shell.settings.loginSetupNone")}</p>
          <SetupImport t={t} variant="button" onCheck={onCheck} onSave={onSave} />
        </>
      ) : !view.configured || view.status === "unavailable" ? (
        <p className="text-xs text-muted-foreground">{t("shell.settings.loginNoClient")}</p>
      ) : view.status === "signedOut" ? (
        <>
          <div className="flex items-center justify-between gap-3 text-sm">
            <span>{dest ? destinationText(t, dest, "Destination") : providerLabel}</span>
            <Button variant="outline" size="sm" onClick={onSignIn}>{signInLabel}</Button>
          </div>
          {dest && <StorageLine t={t} dest={dest} />}
          {dest && otherSetup}
        </>
      ) : view.status === "loading" ? (
        <p className="text-xs text-muted-foreground">{t("shell.settings.loginLoading")}</p>
      ) : view.status === "signingIn" ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">{t(microsoft ? "shell.settings.loginSigningInMicrosoft" : "shell.settings.loginSigningIn")}</span>
          <Button variant="ghost" size="sm" onClick={onCancel}>{t("shell.settings.loginCancel")}</Button>
        </div>
      ) : view.status === "needsSignIn" ? (
        <>
          <p className="text-xs text-amber-700">{t("shell.settings.loginNeedsSignIn", { reason: view.reason ?? "" })}</p>
          <Button variant="outline" size="sm" onClick={onSignIn}>{t("shell.settings.loginSignInAgain")}</Button>
          {dest && otherSetup}
        </>
      ) : (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span>{t("shell.settings.loginSignedIn", { name: view.name ?? "", email: view.email ?? "" })}</span>
          <Button variant="ghost" size="sm" onClick={onSignOut}>{t("shell.settings.loginSignOut")}</Button>
        </div>
      )}
      {dest && view.status !== "signedOut" && view.supported && (
        <>
          <p className="text-xs text-muted-foreground">{destinationText(t, dest, "Destination")}</p>
          <StorageLine t={t} dest={dest} />
        </>
      )}
      {view.lastError && (
        <p className="text-xs text-amber-700">{t("shell.settings.loginLastError", { error: view.lastError })}</p>
      )}
    </div>
  );
}
