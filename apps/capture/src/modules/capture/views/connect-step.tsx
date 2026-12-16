// "Connect this computer" as the first step before a recording, shown only while this computer is not connected to the
// Arvid account (an account set up through its website): in the meeting's setup box and on the Add a recording page.
// The connect is the shell's own (useShell().account, the same as Settings → Account). Once it is done the step goes
// and the person goes on where they were. Nothing here is shown in the team build or on a key file.
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@arvid/core/lib/utils";
import { useShell } from "@/shell/services";

/** True while the step is shown: the computer must still be connected before a recording. */
export function useNeedsConnect(): boolean {
  const { account } = useShell();
  return account.state === "notConnected" || account.state === "connecting";
}

/** A step's number in a round mark, for a box whose steps are numbered while the connect step is there. */
export function StepNumber({ n }: { n: number }) {
  return (
    <span aria-hidden className="mr-2 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-[11px] font-medium text-background">
      {n}
    </span>
  );
}

export function ConnectStep({ numbered = false, className }: { numbered?: boolean; className?: string }) {
  const { t, account } = useShell();
  const head = useId();
  if (account.state !== "notConnected" && account.state !== "connecting") return null;
  const waiting = account.state === "connecting";
  const site = account.site;
  const text = waiting
    ? (site ? t("capture.connect.waiting", { site }) : t("capture.connect.waitingPlain"))
    : (site ? t("capture.connect.text", { site }) : t("capture.connect.textPlain"));
  return (
    <section data-slot="connect-step" aria-labelledby={head} className={cn("rounded-md border border-primary/30 bg-primary/[0.05] px-4 py-3", className)}>
      <h3 id={head} className="flex items-center text-sm font-medium">
        {numbered && <StepNumber n={1} />}
        {t("capture.connect.title")}
      </h3>
      <p className="mt-1 text-xs text-muted-foreground">{text}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={waiting} onClick={account.connect}>
          {waiting ? t("capture.connect.waitingButton") : t("capture.connect.button")}
        </Button>
        {waiting && (
          <Button type="button" size="sm" variant="ghost" onClick={account.cancel}>{t("capture.connect.cancel")}</Button>
        )}
      </div>
    </section>
  );
}
