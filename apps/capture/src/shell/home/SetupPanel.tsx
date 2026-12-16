// The panel Home shows in place of Start while this computer is not set up for a meeting: one step, its words and its
// one action. Pure display: the step and every action come in as props (setupStep.ts decides the step); in the
// "connected" step it shows the buttons Home would have shown in its header (Start meeting, Add a recording).
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import type { SetupStep } from "../login/setupStep";

export interface SetupActions {
  onConnect: () => void;
  onCancelConnect: () => void;
  onSignIn: () => void;
  onCancelSignIn: () => void;
  onOpenSettings: () => void;
}

export function SetupPanel({ step, site, buttons, t, actions }: {
  step: SetupStep;
  /** The account website's short name (`arvid.help`), or null. */
  site: string | null;
  buttons: ReactNode;
  t: Translate;
  actions: SetupActions;
}) {
  const where = site ?? t("shell.home.setup.theSite");
  let title: string;
  let text: string;
  let body: ReactNode;
  switch (step.kind) {
    case "connect":
      title = t("shell.home.setup.connectTitle");
      text = t("shell.home.setup.connectText", { site: where });
      body = (
        <>
          <Button className="bg-go text-white hover:bg-go/90" onClick={actions.onConnect}>{t("shell.settings.arvidConnect")}</Button>
          <span className="text-xs text-muted-foreground">{t("shell.home.setup.connectNote")}</span>
        </>
      );
      break;
    case "waiting":
    case "signingIn":
      title = t(step.kind === "waiting" ? "shell.home.setup.waitingTitle" : "shell.home.setup.signingInTitle");
      text = step.kind === "waiting" ? t("shell.home.setup.waitingText", { site: where }) : t("shell.home.setup.signingInText");
      body = (
        <>
          <span role="status" className="text-sm text-muted-foreground">{t("shell.home.setup.waitingBrowser")}</span>
          <Button variant="outline" size="sm" onClick={step.kind === "waiting" ? actions.onCancelConnect : actions.onCancelSignIn}>
            {t("shell.settings.loginCancel")}
          </Button>
        </>
      );
      break;
    case "connected":
      title = t("shell.home.setup.connectedTitle");
      text = t("shell.home.setup.connectedText");
      body = buttons;
      break;
    case "import":
      title = t("shell.home.setup.importTitle");
      text = t("shell.settings.loginSetupNone");
      body = <Button className="bg-go text-white hover:bg-go/90" onClick={actions.onOpenSettings}>{t("shell.settings.loginSetupImport")}</Button>;
      break;
    case "signIn":
      title = t("shell.home.setup.signInTitle");
      text = t("shell.home.setup.signInText");
      body = (
        <Button className="bg-go text-white hover:bg-go/90" onClick={actions.onSignIn}>
          {t(step.provider === "microsoft" ? "shell.settings.loginSignInMicrosoft" : "shell.settings.loginSignIn")}
        </Button>
      );
      break;
  }
  return (
    <section aria-label={title} data-slot="setup-panel" data-step={step.kind} className="flex max-w-xl flex-col gap-3 rounded-xl border border-border/70 bg-card p-6 text-card-foreground shadow-xs">
      <h3 className="font-display text-xl font-medium tracking-tight text-foreground">{title}</h3>
      <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
      <div className="flex flex-wrap items-center gap-3 pt-1">{body}</div>
    </section>
  );
}
