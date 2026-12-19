// Home's Meetings card: a search box and the latest meetings, over the one index client. Enter opens the Meetings screen
// with the words in its box; a row opens its meeting there. With the index off, or no meeting yet, the card says where
// meetings are kept and how to turn the index on. The list is asked again when a scan ends, when the switch changes and
// when a meeting starts or ends.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { useShell } from "@/shell/services";
import type { IndexClient } from "../lib/client";
import type { ListResult } from "../lib/types";
import { MEETINGS_ROOT } from "../lib/root";
import { useAddedRows, useAddedService } from "../hooks/useAdded";
import { ownIdsOf, useSharedIds, type AskShared } from "../hooks/useSharedIds";
import { MeetingList } from "./MeetingList";

/** How many of the latest meetings the card lists. */
export const HOME_LATEST = 5;

type Shown = { at: "loading" } | { at: "off" } | { at: "unavailable" } | { at: "failed" } | { at: "list"; result: ListResult };

/** An answer of the list's shape; anything else reads as a failure, so a bad answer never breaks Home. */
const isList = (a: unknown): a is ListResult =>
  typeof a === "object" && a !== null && Array.isArray((a as ListResult).meetings) && typeof (a as ListResult).total === "number";

const wordOf = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { message?: unknown }).message : undefined);

export function HomeCard({ client, askShared, again }: {
  client: IndexClient;
  /** Rust's answer to which of the shown own meetings are shared. */
  askShared?: AskShared;
  /** A new value is a new ask for the same ids. */
  again?: unknown;
}) {
  const { t, locale, navigate, openSettings, meeting } = useShell();
  const added = useAddedService();
  const current = useSyncExternalStore(meeting.subscribeCurrent, meeting.getCurrent);
  const liveId = current?.folderName ?? null;
  const [shown, setShown] = useState<Shown>({ at: "loading" });
  const [text, setText] = useState("");
  const alive = useRef(true);
  const ask = useRef(() => {});
  ask.current = () => {
    client.list({ limit: HOME_LATEST }).then(
      (result) => { if (alive.current) setShown(isList(result) ? { at: "list", result } : { at: "failed" }); },
      (e) => {
        if (!alive.current) return;
        const word = wordOf(e);
        // A helper that restarts answers again soon; what shows stays until then.
        if (word === "restarting") return;
        setShown({ at: word === "off" ? "off" : word === "unavailable" ? "unavailable" : "failed" });
      },
    );
  };

  useEffect(() => {
    alive.current = true;
    let unlisten: (() => void) | null = null;
    client.onProgress((p) => { if (p.done >= p.total) ask.current(); })
      .then((un) => { if (alive.current) unlisten = un; else un(); }, () => {});
    const unswitch = client.onSwitch(() => ask.current());
    return () => { alive.current = false; unlisten?.(); unswitch(); };
  }, [client]);
  useEffect(() => { ask.current(); }, [client, liveId]);

  const ownShown = useMemo(() => ownIdsOf(shown.at === "list" ? shown.result : null), [shown]);
  const sharedIds = useSharedIds(askShared, ownShown, meeting.subscribePassEnded, again);
  const rows = shown.at === "list" ? shown.result.meetings : [];
  const rowState = useAddedRows(added, rows.filter((m) => m.kind === "upload").map((m) => m.id));
  const where = <p className="text-sm text-muted-foreground">{t("meetings.home.where", { folder: MEETINGS_ROOT })}</p>;

  let body = null;
  if (shown.at === "off") {
    body = (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-foreground">{t("meetings.home.off")}</p>
        {where}
        <Button variant="outline" size="sm" onClick={() => openSettings("meetings")}>{t("meetings.off.open")}</Button>
      </div>
    );
  } else if (shown.at === "unavailable" || shown.at === "failed") {
    body = <p className="text-sm text-muted-foreground">{t(shown.at === "unavailable" ? "meetings.state.unavailable" : "meetings.state.failed")}</p>;
  } else if (shown.at === "list" && shown.result.total === 0) {
    body = <div className="flex flex-col gap-1"><p className="text-sm text-foreground">{t("meetings.home.empty")}</p>{where}</div>;
  } else if (shown.at === "list") {
    body = (
      <>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            const q = text.trim();
            if (q !== "") navigate({ module: "meetings", params: { q } });
          }}
        >
          <input
            type="search"
            aria-label={t("meetings.home.search")}
            placeholder={t("meetings.home.search")}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </form>
        <div className="-mx-3">
          <MeetingList
            meetings={rows} total={rows.length} t={t} locale={locale} liveId={liveId}
            onOpen={(id) => navigate({ module: "meetings", params: { id } })}
            sounds={added !== null} stateOf={rowState} shared={sharedIds}
          />
        </div>
        <button type="button" onClick={() => navigate({ module: "meetings" })} className="text-xs text-muted-foreground hover:underline">
          {t("meetings.home.all")}
        </button>
      </>
    );
  }

  return (
    <section aria-label={t("meetings.home.title")} className="flex flex-col items-stretch gap-3 rounded-xl border border-border/70 bg-card p-5 text-card-foreground shadow-xs [&>button]:self-start">
      <p className="text-xs font-medium text-muted-foreground">{t("meetings.home.title")}</p>
      {body}
    </section>
  );
}
