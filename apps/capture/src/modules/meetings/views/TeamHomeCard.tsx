// Home's Team meetings card: the newest colleague meetings from the index, who shared each and when, the time the
// team's meetings were last fetched, and a way to all of them on the Meetings screen's Team choice. It stands apart from
// "Recent meetings". It asks the index only while `shows` is true: when it turns true, when `fetchedAt` changes, when a
// scan ends and when the switch changes; an answer that arrives after `shows` turned false is dropped. It reads the team
// state only from its props, and draws nothing until the index has answered with a list.
import { useEffect, useRef, useState } from "react";
import { UsersRoundIcon } from "lucide-react";
import { useShell } from "@/shell/services";
import type { IndexClient } from "../lib/client";
import type { ListResult } from "../lib/types";
import { formatDate, shownName, updatedTime } from "../lib/format";
import { colleagueOf } from "../lib/whose";

/** How many of the newest colleague meetings the card lists. */
export const TEAM_HOME_LATEST = 3;

/** An answer of the list's shape; anything else draws no card, so a bad answer never breaks Home. */
const isList = (a: unknown): a is ListResult =>
  typeof a === "object" && a !== null && Array.isArray((a as ListResult).meetings) && typeof (a as ListResult).total === "number";

const wordOf = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { message?: unknown }).message : undefined);

export function TeamHomeCard({ client, shows, fetchedAt, now = Date.now }: { client: IndexClient; shows: boolean; fetchedAt: number | null; now?: () => number }) {
  const { t, locale, navigate } = useShell();
  const [result, setResult] = useState<ListResult | null>(null);
  const alive = useRef(false);
  const ask = useRef(() => {});
  ask.current = () => {
    client.list({ limit: TEAM_HOME_LATEST, filters: { whose: "team" } }).then(
      (answer) => { if (alive.current) setResult(isList(answer) ? answer : null); },
      (e) => {
        // A helper that restarts answers again soon; what shows stays until then.
        if (alive.current && wordOf(e) !== "restarting") setResult(null);
      },
    );
  };

  useEffect(() => {
    if (!shows) return;
    alive.current = true;
    let unlisten: (() => void) | null = null;
    client.onProgress((p) => { if (p.done >= p.total) ask.current(); })
      .then((un) => { if (alive.current) unlisten = un; else un(); }, () => {});
    const unswitch = client.onSwitch(() => ask.current());
    return () => { alive.current = false; unlisten?.(); unswitch(); setResult(null); };
  }, [client, shows]);
  useEffect(() => { if (shows) ask.current(); }, [client, shows, fetchedAt]);

  if (!shows || result === null) return null;
  const rows = result.meetings.slice(0, TEAM_HOME_LATEST);

  return (
    <section aria-label={t("meetings.teamHome.title")} className="flex flex-col items-stretch gap-3 rounded-xl border border-border/70 bg-card p-5 text-card-foreground shadow-xs [&>button]:self-start">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><UsersRoundIcon aria-hidden="true" className="size-3.5 shrink-0" />{t("meetings.teamHome.title")}</p>
      {rows.length === 0 ? (
        <p className="text-sm text-foreground">{t("meetings.teamHome.empty")}</p>
      ) : (
        <ul className="-mx-3 flex flex-col">
          {rows.map((row) => {
            const c = colleagueOf(row);
            const date = formatDate(row.date, locale);
            return (
              <li key={row.id}>
                <button
                  type="button"
                  onClick={() => navigate({ module: "meetings", params: { id: row.id } })}
                  className="flex w-full flex-col items-start gap-0.5 rounded-md px-3 py-2 text-left hover:bg-muted"
                >
                  <span className="text-sm font-medium text-foreground">{shownName(row)}</span>
                  <span
                    className="break-all text-xs text-muted-foreground"
                    title={c ? t("meetings.whose.sharedBy", { who: c.name ? `${c.name} · ${c.email}` : c.email }) : undefined}
                  >
                    {c ? `${c.name ?? c.email} · ${date}` : date}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {fetchedAt !== null && <p className="text-xs text-muted-foreground">{t("meetings.teamHome.updated", { time: updatedTime(fetchedAt, now()) })}</p>}
      {rows.length > 0 && (
        <button type="button" onClick={() => navigate({ module: "meetings", params: { whose: "team" } })} className="text-xs text-muted-foreground hover:underline">
          {t("meetings.teamHome.all")}
        </button>
      )}
    </section>
  );
}
