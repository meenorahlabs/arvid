// Who sees a meeting, under its facts on the page: the line Rust answers and its one action. Make private asks first in
// a dialog (Escape is Cancel); Share with the team needs no question. The line is asked for when the page shows, after
// each change the person makes and each time a storage pass ends, and an answer for an older ask is dropped. Nothing
// is drawn while Rust answers no line. A change that did not happen shows one plain line. Nothing is logged.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { UsersRoundIcon } from "lucide-react";
import { useShell } from "@/shell/services";
import type { MessageKey } from "@/shell/services";
import type { PageLine, PageLineWord, Sharing } from "../lib/sharing";

const WORDS: Record<PageLineWord, MessageKey> = {
  shared: "meetings.team.shared",
  notYet: "meetings.team.notYet",
  private: "meetings.team.private",
  cannotShare: "meetings.team.cannotShare",
  elsewhere: "meetings.team.elsewhere",
  waiting: "meetings.team.waiting",
};
const BUTTON =
  "rounded-md border border-input px-3 py-1.5 text-sm text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export function TeamPageLine({ id, sharing }: { id: string; sharing: Sharing }) {
  const { t } = useShell();
  const [line, setLine] = useState<PageLine>({ line: null, action: null });
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const ask = useRef(0);
  const alive = useRef(true);
  const cancel = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(async () => {
    const mine = ++ask.current;
    const answer = await sharing.line(id);
    if (alive.current && mine === ask.current) setLine(answer);
  }, [id, sharing]);

  useEffect(() => {
    alive.current = true;
    setFailed(false);
    void refresh();
    const stop = sharing.subscribePassEnded?.(() => { void refresh(); });
    return () => {
      alive.current = false;
      stop?.();
    };
  }, [refresh, sharing]);

  useEffect(() => {
    if (asking) cancel.current?.focus();
  }, [asking]);

  const change = async (job: () => Promise<string>) => {
    setBusy(true);
    setFailed(false);
    const answer = await job();
    if (!alive.current) return;
    setBusy(false);
    setAsking(false);
    setFailed(answer === "running" || answer === "failed");
    await refresh();
  };

  if (line.line === null) return null;
  const action = line.action;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); setAsking(false); }
  };
  return (
    <>
      <p data-slot="team-line" className="mt-1 flex flex-wrap items-center gap-2 text-sm text-foreground">
        {line.line === "shared" && <UsersRoundIcon aria-hidden="true" className="size-4 shrink-0 text-[#314753]" />}
        <span>{t(WORDS[line.line])}</span>
        {action === "makePrivate" && <button type="button" disabled={busy} onClick={() => setAsking(true)} className={BUTTON}>{t("meetings.team.makePrivate")}</button>}
        {action === "share" && <button type="button" disabled={busy} onClick={() => void change(() => sharing.share(id))} className={BUTTON}>{t("meetings.team.share")}</button>}
      </p>
      {failed && <p role="status" className="text-sm text-foreground">{t("meetings.team.notChanged")}</p>}
      {asking && (
        <div role="dialog" aria-modal="true" aria-labelledby="team-confirm-title" onKeyDown={onKey} className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
          <div className="flex max-w-md flex-col gap-3 rounded-lg border border-input bg-background p-6">
            <h2 id="team-confirm-title" className="text-base font-semibold text-foreground">{t("meetings.team.confirmTitle")}</h2>
            <p className="text-sm text-foreground">{t("meetings.team.confirmBody")}</p>
            <div className="flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => void change(() => sharing.makePrivate(id))} className={BUTTON}>{t("meetings.team.makePrivate")}</button>
              <button ref={cancel} type="button" disabled={busy} onClick={() => setAsking(false)} className={BUTTON}>{t("meetings.team.cancel")}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
