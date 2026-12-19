// The answer to a search: the hits grouped by meeting (at most HITS_SHOWN passages of each), a line when more meetings
// have hits than are shown, and the Near matches under their own heading. The helper's snippets are drawn as text and
// <mark>, never as markup.
import type { Locale, Translate } from "@/shell/services";
import { formatDate, formatLength, hitLabel, shownName } from "../lib/format";
import { splitMarks } from "../lib/snippet";
import type { Hit, SearchResult } from "../lib/types";
import type { PageTarget } from "./MeetingPage";
import { markOf } from "./MeetingList";
import { TeamMark } from "./TeamMark";

export const HITS_SHOWN = 3;

// A title hit has no file: it opens the page at the top.
const targetOf = (h: Hit): PageTarget | null => (h.file === "" ? null : { file: h.file, line_start: h.line_start, line_end: h.line_end, fp: h.fp });

const BUTTON =
  "block w-full rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function Snippet({ text }: { text: string }) {
  return (
    <span dir="auto" className="block text-[13.5px] leading-[1.45] text-foreground">
      {splitMarks(text).map((s, i) => (s.mark ? <mark key={i} className="rounded-sm bg-primary/30 px-px text-inherit">{s.text}</mark> : <span key={i}>{s.text}</span>))}
    </span>
  );
}

function Passage({ hit, t, locale }: { hit: Hit; t: Translate; locale: Locale }) {
  return (
    <>
      <span className="block text-xs font-medium text-muted-foreground">{hitLabel(hit, t, locale)}</span>
      <Snippet text={hit.snippet} />
    </>
  );
}

export function Hits({ result, t, locale, onOpen, shared }: {
  result: SearchResult; t: Translate; locale: Locale; onOpen: (id: string, target: PageTarget | null) => void;
  /** The person's own meetings Rust names as shared with the team. */
  shared?: ReadonlySet<string>;
}) {
  const { hits, near } = result;
  if (hits.length === 0 && near.length === 0) return <p className="px-1 text-sm text-muted-foreground">{t("meetings.hits.none")}</p>;
  return (
    <div className="flex flex-col gap-4">
      {hits.length > 0 && (
        <ul aria-label={t("meetings.hits.label")} className="flex flex-col gap-3.5">
          {hits.map((g) => {
            const more = g.more + Math.max(0, g.passages.length - HITS_SHOWN);
            const who = markOf(g.meeting, shared);
            return (
              <li key={g.meeting.id} className="rounded-[10px] border border-border/70 bg-card p-1.5">
                <button type="button" onClick={() => onOpen(g.meeting.id, null)} className={`${BUTTON} flex flex-col gap-0.5`}>
                  <span className="line-clamp-3 text-sm font-medium text-foreground [overflow-wrap:anywhere]">{shownName(g.meeting)}</span>
                  <span className="text-xs text-muted-foreground">{who && <TeamMark who={who} t={t} />}{formatDate(g.meeting.date, locale)} · {formatLength(g.meeting.length_s, t)}</span>
                </button>
                <ul className="mt-0.5 flex flex-col">
                  {g.passages.slice(0, HITS_SHOWN).map((p) => (
                    <li key={p.passage}>
                      <button type="button" onClick={() => onOpen(g.meeting.id, targetOf(p))} className={BUTTON}><Passage hit={p} t={t} locale={locale} /></button>
                    </li>
                  ))}
                </ul>
                {more > 0 && <p className="px-2 pb-1 pt-0.5 text-xs text-muted-foreground">{t("meetings.hits.more", { n: more })}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {result.meeting_count > hits.length && (
        <p className="px-1 text-xs text-muted-foreground">{t("meetings.hits.capped", { shown: hits.length, total: result.meeting_count })}</p>
      )}
      {near.length > 0 && (
        <section aria-label={t("meetings.near.title")}>
          <h2 className="mb-1.5 mt-1 px-1 text-xs font-medium text-muted-foreground">{t("meetings.near.title")}</h2>
          <ul className="flex flex-col">
            {near.map((n) => (
              <li key={`${n.meeting.id}-${n.passage.passage}`}>
                <button type="button" onClick={() => onOpen(n.meeting.id, targetOf(n.passage))} className={BUTTON}>
                  <span className="line-clamp-3 text-[13.5px] font-medium text-foreground [overflow-wrap:anywhere]">{shownName(n.meeting)}</span>
                  <Passage hit={n.passage} t={t} locale={locale} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
