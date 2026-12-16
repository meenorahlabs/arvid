// The box on an added recording's page while its text is not there: what is happening or why it stopped, with the ways on
// that can help. A status region named by its heading.
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@arvid/core/lib/utils";
import { useShell } from "@/shell/services";
import type { AddedState } from "@/shell/contract";
import { boxOf } from "../lib/addedWords";

export function AddedBox({ state, before, onTopUp, onAgain, onOwn }: {
  state: AddedState;
  before: string | null;
  onTopUp: () => void;
  onAgain: () => void;
  onOwn: () => void;
}) {
  const { t, locale, account } = useShell();
  const head = useId();
  const box = boxOf(state, t, locale, before);
  if (!box) return null;
  const press = { topUp: onTopUp, account: onTopUp, own: onOwn, again: onAgain };
  // Not connected: the shell's own connect sits first in the box, where there is an account website to connect to.
  const connect = state.at === "stopped" && state.why === "not_connected" && account.state !== "none";
  const label = { topUp: t("meetings.added.topUp"), account: t("meetings.added.openAccount"), own: t("meetings.added.ownCredits"), again: t("meetings.added.tryAgain") };
  return (
    <section
      role="status"
      aria-labelledby={head}
      className={cn("my-4 rounded-md border px-[18px] py-4", box.stopped ? "border-warning/45 bg-warning/[0.07]" : "border-border bg-card")}
    >
      <h3 id={head} className="text-[15px] font-medium">{box.title}</h3>
      {box.lines.map((line) => (
        <p key={line} className={cn("mt-0.5 max-w-[68ch] text-sm", box.stopped ? "text-foreground" : "text-muted-foreground")}>{line}</p>
      ))}
      {box.bar !== null && (
        <div aria-hidden="true" className="mt-[13px] h-1 overflow-hidden rounded-sm bg-foreground/[0.12]">
          <div
            className={cn("h-full rounded-sm bg-primary", box.bar === "run" ? "w-[28%] animate-[added-slide_1.8s_ease-in-out_infinite_alternate] motion-reduce:animate-none" : "transition-[width] duration-200 ease-linear")}
            style={box.bar === "run" ? undefined : { width: `${box.bar.percent}%` }}
          />
        </div>
      )}
      {(box.ways.length > 0 || connect) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {connect && (
            <Button type="button" size="sm" disabled={account.state === "connecting"} onClick={account.connect}>
              {account.state === "connecting" ? t("meetings.added.connecting") : t("meetings.added.connect")}
            </Button>
          )}
          {box.ways.map((w) => (
            <Button key={w} type="button" size="sm" variant={w === "topUp" || w === "account" ? "default" : "outline"} onClick={press[w]}>{label[w]}</Button>
          ))}
        </div>
      )}
    </section>
  );
}
