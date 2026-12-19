// One meeting's page: its title and facts, then each file's text in words-named sections, read through the index. A
// target (from a hit) marks its lines and scrolls to the first; a file changed since the search says so instead.
// The text of a file is drawn as text, never markup. The sticky header carries Copy summary, a ⋯ with Rename and Open
// folder, and a row of jumps to the parts; the short parts the person wrote (notes, images) come before the transcript.
// A colleague's meeting is read-only: nothing on its page writes or opens anything, and its photos come only through the team reader.
import { useEffect, useMemo, useRef, useState } from "react";
import { useShell } from "@/shell/services";
import { copyText } from "@/lib/copyText";
import { OpenInMenu } from "@/components/blocks/open-in-menu";
import { afterMessage } from "@/lib/assistantLink";
import type { OpenInCommands } from "@/lib/openInCommands";
import { useOpenInPage } from "../hooks/useOpenInPage";
import { SpeakerMark } from "@/components/blocks/speaker-mark";
import type { Locale, Translate } from "@/shell/services";
import type { IndexClient } from "../lib/client";
import type { AddedState } from "@/shell/contract";
import { formatDate, formatLength, sectionLabel, shownName } from "../lib/format";
import { isHead, spokenLine, timedLine, withoutTime } from "../lib/timedLine";
import { useAddedMeeting } from "../hooks/useAdded";
import { AddedBox } from "./AddedBox";
import { TimedRow } from "./AddedSound";
import { ImageBlocks, type PictureDeps } from "./ImageBlocks";
import { RenameTitle } from "./RenameTitle";
import { PageActions } from "./PageActions";
import { JumpRow, PARTS } from "./JumpRow";
import type { Renamer } from "../lib/rename";
import type { Sharing } from "../lib/sharing";
import { TeamPageLine } from "./TeamPageLine";
import { colleagueOf, fromColleague } from "../lib/whose";
import { TeamMark } from "./TeamMark";
import type { Lines, MeetingFile, MeetingPage as MeetingData } from "../lib/types";

export interface PageTarget { file: string; line_start: number; line_end: number; fp: string | null }

type FileState = { status: "loading" } | { status: "ok"; lines: Lines } | { status: "gone" } | { status: "failed" };

// Notes, assistant notes and images before the transcript: they are short and the person's own, and a long transcript would push them far down.
const ORDER: Record<MeetingFile["source"], number> = { summary: 0, notes: 1, assistant: 2, visual: 3, transcript: 4, translation: 5 };
/** The first line of an assistant note: the time (with the day when the meeting was not running), a dot, then the assistant. */
const ENTRY_HEAD = /^(\d{4}-\d{2}-\d{2} )?\d{2}:\d{2} · \S/;
/** "YOU: " or "THEM: " at the end of a line's head: drawn as the speaker mark the live text uses. */
const SPEAKER = /(YOU|THEM): $/;
const notFound = (e: unknown) => typeof e === "object" && e !== null && (e as { message?: unknown }).message === "not_found";
const GHOST =
  "rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const MUTED = "text-sm text-muted-foreground";

/** What the page of an added recording does with its files: the transcript is timed lines, and photos not yet described say so. */
interface Added { describing: string }

function FileBody({ id, file, state, target, t, pictures, added, colleague }: { id: string; file: MeetingFile; state: FileState; target: PageTarget | null; t: Translate; pictures?: PictureDeps; added?: Added; colleague?: boolean }) {
  if (state.status === "loading") return null;
  if (state.status === "gone") return <p className={MUTED}>{t("meetings.page.fileGone")}</p>;
  if (state.status === "failed") return <p className={MUTED}>{t("meetings.state.failed")}</p>;
  const { lines } = state;
  const mine = target !== null && target.file === file.name;
  const changed = mine && lines.fp !== target.fp;
  const hit = mine && !changed;
  return (
    <>
      {changed && <p role="status" className="mb-2 text-sm text-warning">{t("meetings.page.changed")}</p>}
      {file.source === "visual" ? (
        <ImageBlocks id={id} lines={lines} hit={hit ? { from: target.line_start, to: target.line_end } : null} t={t} pictures={pictures} pending={added?.describing} />
      ) : (
        lines.lines.map((text, i) => {
          const n = lines.from + i;
          const on = hit && n >= target.line_start && n <= target.line_end;
          const timed = added && file.source === "transcript" ? timedLine(text) : null;
          if (file.source === "assistant") {
            // An entry starts at the file's first line or right after a line with no characters at all (not trimmed: the index cuts by Rust's rule).
            const first = (i === 0 || lines.lines[i - 1] === "") && ENTRY_HEAD.test(text);
            const plain = <span dir="auto">{text}</span>;
            return (
              <p key={n} data-line={n} className={`min-h-[1.5em] py-px text-sm leading-6 text-foreground ${first ? "font-medium" : ""} ${on ? "border-l-2 border-primary bg-primary/10 pl-2" : ""}`}>
                {on ? <mark className="bg-transparent text-inherit">{plain}</mark> : plain}
              </p>
            );
          }
          if (added && file.source === "transcript" && isHead(lines.lines, i)) return null;
          if (timed) return <TimedRow key={n} n={n} time={timed.time} text={timed.text} on={on} />;
          const shown = added && file.source === "notes" ? withoutTime(text) : text;
          const { head, words } = spokenLine(shown);
          const who = SPEAKER.exec(head);
          const mark = who ? <SpeakerMark speaker={who[1] === "YOU" ? "you" : "them"} label={t(who[1] === "YOU" ? "meetings.page.you" : "meetings.page.them")} className="mr-1.5" /> : null;
          const body = <>{who ? head.slice(0, who.index) : head}{mark}<span dir="auto">{words}</span></>;
          return (
            <p key={n} data-line={n} className={`min-h-[1.5em] py-px text-sm leading-6 text-foreground ${on ? "border-l-2 border-primary bg-primary/10 pl-2" : ""}`}>
              {on ? <mark className="bg-transparent text-inherit">{body}</mark> : body}
            </p>
          );
        })
      )}
      {lines.truncated && <p className="mt-2 text-xs italic text-muted-foreground">{t(colleague ? "meetings.whose.truncated" : "meetings.page.truncated")}</p>}
    </>
  );
}

function Section({ id, file, state, target, t, locale, pictures, added, colleague }: {
  file: MeetingFile; state: FileState; target: PageTarget | null; t: Translate; locale: Locale; id: string; pictures?: PictureDeps; added?: Added; colleague?: boolean;
}) {
  // An added recording has one summary, in the sound file's own language: it is just "Summary".
  const label = added && file.source === "summary" ? t("meetings.file.summary") : sectionLabel(file, t, locale);
  const body = (
    <section aria-label={label} className="border-t border-border/70 py-3">
      {file.source !== "translation" && <h3 className="mb-2 text-xs font-medium text-muted-foreground">{label}</h3>}
      <FileBody id={id} file={file} state={state} target={target} t={t} pictures={pictures} added={added} colleague={colleague} />
    </section>
  );
  if (file.source !== "translation") return body;
  const holds = target !== null && target.file === file.name;
  return (
    <details open={holds} className="border-t border-border/70">
      <summary className="cursor-pointer py-3 text-xs font-medium text-muted-foreground">{label}</summary>
      {body}
    </details>
  );
}

/** What of an added file's state makes the page read the meeting again: each described photo, and the end. */
function followKey(state: AddedState): string {
  switch (state.at) {
    case "working": return `working ${state.photos.done}`;
    case "stopped": return `stopped ${state.why}`;
    default: return state.at;
  }
}

export function MeetingPage({ client, id, target, onBack, openFolder, pictures, teamPictures, rename, onRenamed, team, openIn, liveId, onHowTo }: {
  client: IndexClient; id: string; target: PageTarget | null; onBack: () => void; openFolder: (id: string) => void; pictures?: PictureDeps;
  /** A colleague's meeting reads its photos through this reader, never through `pictures`. */
  teamPictures?: PictureDeps;
  /** Renaming is offered when given; `onRenamed` resolves when the index has been scanned after a rename (and after a change of an added file). */
  rename?: Renamer; onRenamed?: () => Promise<void>;
  /** Who sees the meeting is shown, with its one action, when given. */
  team?: Sharing;
  /** "Open in…" on a finished meeting's page: the commands, the meeting being recorded now, and the plugin page. */
  openIn?: OpenInCommands; liveId?: string | null; onHowTo?: () => void;
}) {
  const { t, locale } = useShell();
  const [meeting, setMeeting] = useState<MeetingData | null>(null);
  // A name just saved shows at once; the meeting is read again after the scan.
  const [saved, setSaved] = useState<string | null>(null);
  // The message is built at the click, from what the page shows then.
  const messageRef = useRef<() => string>(() => "");
  // The id alone decides until the meeting is read; then the row's own word counts too.
  const colleague = fromColleague({ id, mine: meeting?.meeting.mine });
  const openInPage = useOpenInPage({ id, commands: colleague ? undefined : openIn, message: () => messageRef.current() });
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  const lastRename = useRef(0);
  const renamed = (name: string) => {
    setSaved(name === "" ? null : name);
    const mine = ++lastRename.current;
    void (onRenamed?.() ?? Promise.resolve()).then(() => {
      if (!open.current || mine !== lastRename.current) return;
      client.meeting(id).then((m) => {
        if (!open.current || mine !== lastRename.current) return;
        setMeeting(m);
        // Once the index has the name, its own answer is the one shown.
        if (name !== "" && m.meeting.title === name) setSaved(null);
      }, () => {});
    });
  };
  const [failure, setFailure] = useState<"gone" | "failed" | null>(null);
  const [states, setStates] = useState<Record<string, FileState>>({});
  const root = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const startRename = useRef<(() => void) | null>(null);
  const [copied, setCopied] = useState(false);
  const scrolled = useRef(false);
  // What each file's lines were read at, and which read is the latest: a meeting read again keeps its place, and an older answer never replaces a newer one.
  const read = useRef<Record<string, string>>({});
  const latest = useRef(0);

  const readFiles = (m: MeetingData, current: () => boolean) => {
    for (const f of m.files) {
      if (read.current[f.name] === f.fp) continue;
      client.lines({ id, file: f.name }).then(
        (lines) => {
          if (!current()) return;
          read.current[f.name] = f.fp;
          setStates((s) => ({ ...s, [f.name]: { status: "ok", lines } }));
        },
        (e: unknown) => current() && setStates((s) => ({ ...s, [f.name]: { status: notFound(e) ? "gone" : "failed" } })),
      );
    }
  };

  useEffect(() => {
    const mine = ++latest.current;
    const current = () => open.current && mine === latest.current;
    client.meeting(id).then((m) => {
      if (!current()) return;
      setMeeting(m);
      readFiles(m, current);
    }, (e: unknown) => current() && setFailure(notFound(e) ? "gone" : "failed"));
    return () => { latest.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, id]);

  // An added recording: its box and the meeting read again as the file's text comes.
  const added = useAddedMeeting(id);
  const isAdded = added !== null && (added.sound !== null || added.state !== null);
  const follow = added?.state ? followKey(added.state) : null;
  const followed = useRef<string | null>(null);
  useEffect(() => {
    const was = followed.current;
    followed.current = follow;
    if (was === null || follow === null || follow === was) return;
    const mine = ++latest.current;
    const current = () => open.current && mine === latest.current;
    void (onRenamed?.() ?? Promise.resolve()).then(() => (current() ? client.meeting(id) : null)).then((m) => {
      if (!m || !current()) return;
      setMeeting(m);
      readFiles(m, current);
    }, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow]);

  const files = useMemo(() => (meeting ? meeting.files.filter((f) => !(colleague && f.source === "assistant")).sort((a, b) => ORDER[a.source] - ORDER[b.source] || a.name.localeCompare(b.name)) : []), [meeting, colleague]);

  const settled = target !== null && states[target.file] !== undefined;
  useEffect(() => {
    if (!settled || scrolled.current || target === null || root.current === null) return;
    scrolled.current = true;
    const wrap = Array.from(root.current.querySelectorAll("[data-file]")).find((e) => e.getAttribute("data-file") === target.file);
    const els = wrap ? wrap.querySelectorAll("[data-line]") : [];
    const first = Array.from(els).find((e) => e.getAttribute("data-line") === String(target.line_start)) ?? els[els.length - 1];
    first?.scrollIntoView({ block: "center" });
  }, [settled, target]);

  const back = <button type="button" onClick={onBack} className={GHOST}>{t("meetings.page.back")}</button>;
  if (failure) {
    return (
      <div className="flex flex-col gap-3 p-6">
        <div>{back}</div>
        <p className={MUTED}>{t(failure === "gone" ? "meetings.page.gone" : "meetings.state.failed")}</p>
      </div>
    );
  }
  if (!meeting) return <div className="p-6">{back}</div>;
  const m = meeting.meeting;
  const shown = saved ?? shownName(m);
  messageRef.current = () => afterMessage({ t, locale }, saved ?? shownName(m), new Date(m.date), new Date());
  const working = added?.state?.at === "working" || added?.state?.at === "waiting";
  const page: Added | undefined = isAdded ? { describing: working ? t("meetings.added.describing") : "" } : undefined;
  const state = added?.state ?? null;
  // The first summary read, for Copy summary; the parts the meeting has, for the jump row.
  const summary = files.map((f) => (f.source === "summary" ? states[f.name] : undefined)).find((st) => st?.status === "ok");
  const summaryText = summary?.status === "ok" ? summary.lines.lines.join("\n").trim() : "";
  const parts = PARTS.filter((p) => files.some((f) => f.source === p));
  const shownPictures = colleague ? teamPictures : pictures;
  const c = colleague ? colleagueOf(m) : null;
  const visual = files.find((f) => f.source === "visual");
  const visualState = visual ? states[visual.name] : undefined;
  const images = visualState?.status === "ok" ? visualState.lines.lines.filter((l) => l.trim() !== "").length : null;
  return (
    <article ref={root} aria-label={shown} className="flex flex-col px-6 pb-6">
      <header ref={header} className="sticky top-0 z-10 flex flex-col gap-1 bg-background pb-3 pt-6">
        <div><button type="button" onClick={onBack} className={GHOST}>{t("meetings.page.back")}</button></div>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <RenameTitle id={id} shown={shown} renamer={colleague ? undefined : rename} onRenamed={renamed} openRef={startRename} focusBack={() => more.current?.focus()} />
            <p className="break-words text-xs text-muted-foreground">
              {c && <TeamMark who={{ kind: "colleague", ...c }} t={t} />}{[formatDate(m.date, locale), formatLength(m.length_s, t), ...(m.people.length > 0 ? [m.people.join(", ")] : []), ...(isAdded && added.sound ? [added.sound] : [])].join(" · ")}
            </p>
            {team && !colleague && <TeamPageLine id={id} sharing={team} />}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {summaryText && (
              <button type="button" onClick={() => void copyText(summaryText).then(setCopied)} className="rounded-md border border-input px-3 py-1.5 text-sm text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {copied ? t("meetings.page.copied") : t("meetings.page.copySummary")}
              </button>
            )}
            {openInPage.assistants.length > 0 && m.ended && m.id !== liveId && (
              <OpenInMenu t={t} placement="down" assistants={openInPage.assistants} chosen={openInPage.chosen} onOpen={openInPage.open} onHowTo={onHowTo} />
            )}
            <PageActions trigger={more} onOpenFolder={colleague ? undefined : () => openFolder(m.id)} onRename={rename && !colleague ? () => startRename.current?.() : undefined} />
          </div>
        </div>
        <JumpRow parts={parts} images={images} root={root} header={header} />
      </header>
      {added !== null && state !== null && state.at !== "done" && (
        <AddedBox
          state={state}
          before={added.before}
          onTopUp={added.service.topUp}
          onAgain={() => added.service.tryAgain(id)}
          onOwn={() => added.service.tryAgain(id, { ownCredits: true })}
        />
      )}
      {files.map((f) => (
        <div key={f.name} data-file={f.name} data-source={f.source}>
          <Section id={id} file={f} state={states[f.name] ?? { status: "loading" }} target={target} t={t} locale={locale} pictures={shownPictures} added={page} colleague={colleague} />
        </div>
      ))}
    </article>
  );
}
