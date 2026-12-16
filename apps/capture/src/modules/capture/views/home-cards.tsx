// Capture's Hjem cards (spec §7.2), declared in ../index.ts `home.cards`. The
// shell renders each inside Capture's Activity subtree and services provider,
// so they read `useCaptureSession()` like any other Capture view and get their
// copy through `useShell().t`. In-memory state only — nothing here reads the
// disk (§13, decision 3).
import { useSyncExternalStore } from "react";
import { languageLabel } from "@/modules/capture/lib/languages";
import { formatDuration } from "@arvid/core/lib/transcript";
import { Button } from "@/components/ui/button";
import { useShell, type Translate } from "@/shell/services";
import type { AddedState } from "@/shell/contract";
import { isTerminal, type UploadJob } from "@/modules/capture/lib/uploadJobs";
import { useCaptureSession } from "../activity/useCaptureSession";

const cardClass = "space-y-3 rounded-xl border border-border/70 bg-card p-5 text-card-foreground shadow-xs";
const cardTitle = " text-xs font-medium text-muted-foreground";

/** *Pågående møte*: the running meeting's name and its Stop (Cancel while
 *  starting) — the same control the session strip carries, here beside the
 *  meeting it belongs to. The phase, the time and how the sound is doing are
 *  the session strip's alone (one recording line). Hidden while the relay is
 *  down: the post-meeting drain is the strip's to show, and an idle Hjem shows
 *  no meeting at all. Hidden too once the meeting is OVER while the relay is
 *  still reconnecting (an auto-end: the server ended it, the WS has not given
 *  up) — that meeting is LastMeetingCard's, and the strip still has Stop. */
export function CurrentMeetingCard() {
  const { t } = useShell();
  const { state, starting, stopLabel, stop, details, meetingOver } = useCaptureSession();
  if (state === "disconnected" || meetingOver) return null;

  return (
    <section aria-label={t("capture.home.currentMeeting")} className={cardClass}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className={cardTitle}>{t("capture.home.currentMeeting")}</p>
          <p className="truncate font-display text-lg text-foreground">
            {details.name.trim() || t("capture.notes.titlePlaceholder")}
          </p>
        </div>
        {stopLabel && (
          <Button variant={starting ? "outline" : "destructive"} size="sm" onClick={() => stop()}>
            {stopLabel}
          </Button>
        )}
      </div>
    </section>
  );
}

function pad(n: number): string { return n.toString().padStart(2, "0"); }
/** Local wall-clock "HH:MM", the notes page's stamp. */
function clock(at: Date): string { return `${pad(at.getHours())}:${pad(at.getMinutes())}`; }

/** *Siste møte*: the meeting that just ended — the recap's content, kept on
 *  Hjem after the recap modal is dismissed. Rendered from the Activity's
 *  in-memory state while `meetingOver` (a meeting that went live and then
 *  ended: the relay closed after Stop, or event_end landed on an auto-end), so
 *  it lives exactly as long as that state does — until the next Start or
 *  Clear, and not across a relaunch. It takes over from CurrentMeetingCard in
 *  the same render. Shows the meeting's name as it was when it ended
 *  (`endedName`: `details` is reset the instant the meeting is over, MEE-38),
 *  and the folder only for a meeting with no name; a title read from the folder
 *  slug would be a derivation rule this card deliberately does not have. Until
 *  the summary has come (it comes before event_end) it says it is being written. */
export function LastMeetingCard() {
  const { t } = useShell();
  const { meetingOver, folderName, startedAt, durationSeconds, captions, yourLang, syncStatus, openFolder, endedName, transcriptPath } =
    useCaptureSession();
  if (!meetingOver || !folderName) return null;
  // A meeting with speech gets its summary before event_end; one with none gets no summary at all.
  const writing = captions.summaries.length === 0 && captions.phase !== "ended" && transcriptPath !== null;

  // Source-language summary first, then the targets — the recap's order.
  const source = captions.summaries.find((s) => s.lang === yourLang);
  const summaries = source ? [source, ...captions.summaries.filter((s) => s !== source)] : captions.summaries;
  // The footer's words, under the footer's rule: `idle` shows nothing.
  const syncWord =
    syncStatus === "off" ? t("capture.footer.syncOff")
    : syncStatus === "syncing" ? t("capture.footer.syncing")
    : syncStatus === "synced" ? t("capture.footer.synced")
    : syncStatus === "partial" ? t("capture.footer.syncPartial")
    : null;

  return (
    <section aria-label={t("capture.home.lastMeeting")} className={cardClass}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className={cardTitle}>{t("capture.home.lastMeeting")}</p>
          {/* A meeting with no name reads "Untitled meeting", never its folder's name. */}
          <p className="truncate font-display text-lg text-foreground">{endedName || t("capture.notes.titlePlaceholder")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void openFolder()}>
          {t("capture.recap.openFolder")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {startedAt && <span className="tabular-nums">{clock(startedAt)}</span>}
        {/* 0 until event_end has landed — the recap's number, not a guess. */}
        {durationSeconds > 0 && <span className="tabular-nums">{formatDuration(durationSeconds)}</span>}
        {syncWord && (
          <span title={syncStatus === "off" ? t("capture.footer.syncOffTitle") : undefined}>{syncWord}</span>
        )}
      </div>
      {writing && <p className="text-sm text-muted-foreground">{t("capture.recap.summaryWriting")}</p>}
      {summaries.length > 0 && (
        <div className="space-y-4">
          {summaries.map((s) => (
            <article key={s.lang} className="space-y-1">
              <p className={cardTitle}>
                {s.lang === yourLang
                  ? t("capture.recap.summarySource", { language: languageLabel(s.lang, t) })
                  : t("capture.recap.summary", { language: languageLabel(s.lang, t) })}
              </p>
              <p dir="auto" className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{s.text}</p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

/** *Under arbeid*: the upload / from-a-link jobs still being worked on, one row
 *  per folder — the latest attempt at a folder stands for it — with the
 *  server's `progress`/`status` text beside each, passed through as the Upload
 *  rail passes it (nothing client-side constrains that text). Hidden when
 *  nothing is in flight, the rule CurrentMeetingCard follows: Hjem shows what
 *  you are waiting for, not the job log. Terminal jobs are not listed — a
 *  finished one is a meeting, a failed one is the Upload tab's to show and act
 *  on. Listing failures here was considered and rejected: nothing prunes the
 *  list yet, so one old failure would pin this card to Hjem for good, and a
 *  card that never clears is one people learn to ignore. `job.error` is the
 *  vendor's text and is never rendered here, whatever the job's state
 *  (recap-modal.tsx: stage words only, no vendor names). */
export function ProcessingCard() {
  const { t, navigate } = useShell();
  const { uploadJobs, addedFiles } = useCaptureSession();
  // The reducer prepends, so the first job seen per folder is its latest attempt.
  const latest = new Map<string, UploadJob>();
  for (const job of uploadJobs) if (!latest.has(job.folderName)) latest.set(job.folderName, job);
  const rows = [...latest.values()].filter((job) => !isTerminal(job));
  const files = useSyncExternalStore(addedFiles?.subscribe ?? noChange, addedFiles?.list ?? noFiles).filter((f) => f.state.at === "waiting" || f.state.at === "working");
  if (rows.length === 0 && files.length === 0) return null;

  return (
    <section aria-label={t("capture.home.processing")} className={cardClass}>
      <p className={cardTitle}>{t("capture.home.processing")}</p>
      <ul className="space-y-1.5">
        {rows.map((job) => (
          <li key={job.id} className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate font-mono text-xs text-foreground">{job.filename}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{job.progress || job.status}</span>
          </li>
        ))}
        {files.map((f) => (
          <li key={f.folder}>
            <button
              type="button"
              onClick={() => navigate({ module: "meetings", params: { id: f.folder } })}
              className="-mx-2 flex w-[calc(100%+1rem)] items-baseline justify-between gap-3 rounded px-2 py-1 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate font-medium text-foreground">{f.name}</span>
              <span className="shrink-0 text-[12.5px] text-muted-foreground">{inWork(f.state, t)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const none: readonly { folder: string; name: string; state: AddedState }[] = [];
const noFiles = () => none;
const noChange = () => () => {};

/** A file in work in a few words. */
function inWork(state: AddedState, t: Translate): string {
  if (state.at === "waiting") return t("capture.add.waiting");
  return state.at === "working" && state.step === "sending" ? t("capture.add.sending", { p: state.sent }) : t("capture.add.writing");
}
