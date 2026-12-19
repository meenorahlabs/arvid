// The Paste link box of Settings' Team meetings part and its read. Props only (shell rule 1): it talks to Rust
// through `team` alone, and hands the answer (or the refusal) to the part.
import { useEffect, useState } from "react";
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

  const use = () => read(text.trim(), true);

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <input
        type="text"
        value={text}
        aria-label={t("shell.team.pasteLink")}
        placeholder={t("shell.team.pasteLink")}
        onChange={(e) => setText(e.target.value)}
        className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs"
      />
      <Button variant="outline" size="sm" disabled={text.trim() === "" || !idle} onClick={() => { void use(); }}>
        {t("shell.team.useLink")}
      </Button>
    </div>
  );
}
