// The link field of Settings' Team meetings part and its read. Props only (shell rule 1): it talks to Rust
// through `team` alone, and hands the answer (or the refusal) to the part.
import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import type { Team, TeamPreview } from "./useTeam";

interface Props {
  t: Translate;
  team: Team;
  idle: boolean;
  offered: boolean;
  onBusy(): void;
  onRead(read: { text: string; preview: TeamPreview }): void;
  onRefused(e: unknown): void;
}

export function TeamLinkBox({ t, team, idle, offered, onBusy, onRead, onRefused }: Props) {
  const [text, setText] = useState("");
  const id = useId();

  const read = async (link: string, pasted: boolean) => {
    onBusy();
    try {
      const answer = await team.checkLink(link);
      if (pasted) setText("");
      onRead(answer);
    } catch (e) {
      onRefused(e);
    }
  };

  // A link handed over from outside Arvid is read like a pasted one, unless a screen is open or a read is busy: then it
  // is dropped. It never goes into the box and is never shown. Runs whether or not the box is drawn.
  useEffect(() => {
    if (team.arrived === null) return;
    const link = team.arrived;
    team.clearArrived();
    if (idle) void read(link, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team.arrived]);

  if (!offered) return null;

  const empty = text.trim() === "";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (empty || !idle) return;
    void read(text.trim(), true);
  };

  return (
    <form onSubmit={submit} className="space-y-1 text-sm">
      <label htmlFor={id} className="block text-xs text-muted-foreground">{t("shell.team.pasteLink")}</label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs"
        />
        <Button type="submit" variant="outline" size="sm" disabled={empty || !idle}>
          {t("shell.team.connect")}
        </Button>
      </div>
    </form>
  );
}
