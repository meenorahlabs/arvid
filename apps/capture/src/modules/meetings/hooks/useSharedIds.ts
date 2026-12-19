// Which of the person's own meetings in a list or search answer are shared: Rust's one answer, asked once per answer and
// again when a storage pass ends or `again` changes. The last answer stays drawn until the new one lands; an answer for an
// older ask is dropped, and a failed or odd one names nothing.
import { useEffect, useRef, useState } from "react";
import { fromColleague } from "../lib/whose";
import type { ListResult, SearchResult } from "../lib/types";

/** Rust's `team_meetings_shared_get`, handed in. */
export type AskShared = (ids: string[]) => Promise<unknown>;

const NONE: ReadonlySet<string> = new Set();

/** The ids of the person's own meetings the answer shows, in order; null for no answer. Near matches are not asked about. */
export function ownIdsOf(answer: ListResult | SearchResult | null): string[] | null {
  if (answer === null) return null;
  const rows = "hits" in answer ? answer.hits.map((g) => g.meeting) : answer.meetings;
  return rows.filter((m) => !fromColleague(m)).map((m) => m.id);
}

export function useSharedIds(
  ask: AskShared | undefined,
  ids: readonly string[] | null,
  subscribePassEnded: (handler: () => void) => () => void,
  again?: unknown,
): ReadonlySet<string> {
  const [shared, setShared] = useState<ReadonlySet<string>>(NONE);
  const latest = useRef(0);
  const run = useRef<() => void>(() => {});
  run.current = () => {
    if (!ask || ids === null || ids.length === 0) return;
    const asked = [...ids];
    const mine = (latest.current += 1);
    const land = (names: ReadonlySet<string>) => { if (latest.current === mine) setShared(names); };
    ask(asked).then(
      (answer) => land(Array.isArray(answer) ? new Set(answer.filter((s): s is string => typeof s === "string" && asked.includes(s))) : NONE),
      () => land(NONE),
    );
  };
  const live = ask !== undefined && ids !== null && ids.length > 0;

  useEffect(() => {
    if (!live) {
      latest.current += 1;
      setShared(NONE);
      return;
    }
    run.current();
  }, [ask, ids, again, live]);
  useEffect(() => {
    const un = subscribePassEnded(() => run.current());
    return () => { un(); latest.current += 1; };
  }, [subscribePassEnded]);
  return shared;
}
