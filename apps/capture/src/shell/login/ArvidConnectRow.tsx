// The Arvid account's Connect section in Settings → Account, drawn as one card tinted with the brand accent and
// headed by the app's logo: the state's text and the one button it allows, then the failure in plain words. The
// logo is a single imported asset. Props-only (shell rule 1). Every text through `t`.
import { CircleCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import type { ArvidConnect } from "./useArvidConnect";
import { shortSiteName } from "./siteName";
import { readRemoveKeyError } from "./removeKeyError";
import { CONNECT_PLAIN } from "./connectError";
import arvidLogo from "../../../src-tauri/icons/128x128.png";

/** A failed action: Rust's plain Connect lines as they are, a Keychain form as words (with the Terminal line in its own `<code>`), any other text as a plain could-not line for the action that failed. */
function ErrorLine({ t, error, failed }: { t: Translate; error: string; failed: "connect" | "disconnect" | null | undefined }) {
  const form = readRemoveKeyError(error);
  if (!form) {
    if (CONNECT_PLAIN.includes(error)) return <p className="text-xs text-amber-700">{error}</p>;
    return <p className="text-xs text-amber-700">{failed === "disconnect" ? t("shell.settings.arvidDisconnectFailed") : t("shell.settings.arvidConnectFailed")}</p>;
  }
  if (form.kind === "none") return <p className="text-xs text-amber-700">{t("shell.settings.arvidRemoveNone")}</p>;
  const words = t(form.kind === "refused" ? "shell.settings.arvidRemoveRefused" : "shell.settings.arvidRemoveOther");
  return (
    <p className="text-xs text-amber-700">
      {words}{" "}
      <code className="select-all break-all font-mono">{t("shell.settings.arvidRemoveCommand", { service: form.service })}</code>
    </p>
  );
}

export function ArvidConnectRow({ t, connect }: { t: Translate; connect: ArvidConnect }) {
  const site = shortSiteName(connect.view?.site);
  if (!connect.view?.site || !site) return null;
  const logo = <img src={arvidLogo} alt={t("shell.wordmark")} className="size-5 shrink-0 rounded-sm" />;
  return (
    <div role="group" aria-label={t("shell.wordmark")} className="space-y-2.5 rounded-lg border border-primary/30 bg-primary/10 p-3">
      {connect.connecting ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <div className="flex items-center gap-2">
            {logo}
            <span className="text-muted-foreground">{t("shell.settings.arvidConnecting", { site })}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={connect.cancel}>{t("shell.settings.loginCancel")}</Button>
        </div>
      ) : connect.view?.connected ? (
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {logo}
            <div>
              <div className="flex items-center gap-1.5 text-sm">
                <CircleCheckIcon className="size-4 shrink-0 text-go" aria-hidden="true" />
                <span>{t("shell.settings.arvidConnected")}</span>
              </div>
              <p className="font-mono text-xs text-muted-foreground">{site}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" disabled={connect.pending} onClick={connect.disconnect}>{t("shell.settings.arvidDisconnect")}</Button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 text-sm">
            {logo}
            <span className="text-muted-foreground">{t("shell.settings.arvidNotConnected")}</span>
          </div>
          <Button variant="default" size="lg" className="w-full" disabled={connect.pending} onClick={connect.connect}>{t("shell.settings.arvidConnect")}</Button>
        </>
      )}
      {connect.error && <ErrorLine t={t} error={connect.error} failed={connect.failed} />}
    </div>
  );
}
