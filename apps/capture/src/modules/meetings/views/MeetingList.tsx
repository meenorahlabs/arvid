// The list of meetings: one button per row, the title and then the facts in words.
import type { Locale, Translate } from "@/shell/services";
import type { AddedState } from "@/shell/contract";
import { shortWords } from "../lib/addedWords";
import { formatDate, formatLength, kindKey, shownName } from "../lib/format";
import type { MeetingRow } from "../lib/types";
import { colleagueOf, fromColleague } from "../lib/whose";
import { TeamMark, type TeamMarkWho } from "./TeamMark";

/** The pill that starts a row's or hit group's date line: the colleague's, or Shared on the person's own named by Rust. */
export function markOf(row: MeetingRow, shared: ReadonlySet<string> | undefined): TeamMarkWho | null {
  const c = colleagueOf(row);
  if (c !== null) return { kind: "colleague", ...c };
  return !fromColleague(row) && shared?.has(row.id) ? { kind: "shared" } : null;
}

type Part = { text: string; tone?: "kind" | "live" | "state" };

function facts(m: MeetingRow, t: Translate, locale: Locale, liveId: string | null, sounds: boolean, state: AddedState | null): Part[] {
  const parts: Part[] = [
    { text: formatDate(m.date, locale) },
    { text: formatLength(m.length_s, t) },
  ];
  if (m.people.length > 0) parts.push({ text: m.people.join(", ") });
  if (m.photos > 0) parts.push({ text: t(m.photos === 1 ? "meetings.row.photo" : "meetings.row.photos", { n: m.photos }) });
  if (m.screenshots > 0) parts.push({ text: t(m.screenshots === 1 ? "meetings.row.screenshot" : "meetings.row.screenshots", { n: m.screenshots }) });
  if (m.kind !== "live") parts.push({ text: t(kindKey(m.kind, sounds)), tone: "kind" });
  const word = sounds && m.kind === "upload" && state ? shortWords(state, t) : null;
  if (word) parts.push({ text: word, tone: "state" });
  if (m.id === liveId && !m.ended) parts.push({ text: t("meetings.row.inProgress"), tone: "live" });
  return parts;
}

export function MeetingList({ meetings, total, t, locale, onOpen, liveId, sounds = false, stateOf, shared }: {
  meetings: MeetingRow[]; total: number; t: Translate; locale: Locale; onOpen: (id: string) => void; liveId: string | null;
  /** Recordings can be added here: an uploaded one has its own name, and says how far it is. */
  sounds?: boolean; stateOf?: (id: string) => AddedState | null;
  /** The person's own meetings Rust names as shared with the team. */
  shared?: ReadonlySet<string>;
}) {
  return (
    <>
      <ul aria-label={t("meetings.list.label")} className="flex flex-col gap-0.5">
        {meetings.map((m) => {
          const who = markOf(m, shared);
          return (
          <li key={m.id}>
            <button type="button" onClick={() => onOpen(m.id)} className="flex w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="line-clamp-3 text-sm font-medium text-foreground [overflow-wrap:anywhere]">{shownName(m)}</span>
              <span className="text-xs text-muted-foreground">
                {who && <TeamMark who={who} t={t} />}
                {facts(m, t, locale, liveId, sounds, stateOf?.(m.id) ?? null).map((p, i) => (
                  <span key={i}>
                    {i > 0 ? " · " : ""}
                    <span className={p.tone === "kind" ? "text-foreground" : p.tone === "live" || p.tone === "state" ? "text-warning" : undefined}>{p.text}</span>
                  </span>
                ))}
              </span>
            </button>
          </li>
          );
        })}
      </ul>
      {total > meetings.length && (
        <p className="px-3 pt-3 text-xs text-muted-foreground">
          {t("meetings.list.capped", { shown: meetings.length, total })}
        </p>
      )}
    </>
  );
}
