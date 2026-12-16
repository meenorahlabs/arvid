// src/modules/capture/views/recap-modal.tsx
// One-time "Meeting saved" card that pops when a meeting ends: the meeting's name, the summary itself (short, with
// Show more) and the way on: Open meeting (the meeting's page in Meetings) as the main button, Copy summary, and the
// folder as a quiet link. With "Index my meetings" off Meetings cannot open the meeting, so the caller gives no
// `onOpenMeeting` and the folder is the main button. Pure display — the actions and dismissal are handed in by the
// Activity. The card is never taller than the window: the heading and the buttons stay, the summaries scroll between.

import { useEffect, useState } from "react";
import { languageLabel } from "@/modules/capture/lib/languages";
import { formatDuration } from "@arvid/core/lib/transcript";
import { isTerminal, type AssistFrame } from "@/modules/capture/lib/assistFrame";
import { formatCredits } from "@/modules/capture/lib/credits";
import { Button } from "@/components/ui/button";
import { useShell, type MessageKey } from "@/shell/services";
import type { Summary } from "../activity/context";

/** A summary longer than this (characters or lines) is shown cut, with Show more. */
const SHORT_CHARS = 280;
const SHORT_LINES = 4;
const isLong = (text: string) => text.length > SHORT_CHARS || text.split("\n").length > SHORT_LINES;

/** Human-readable notice for an automatic (non-operator) end. Stage words only,
 *  no vendor names. null reasons / a normal operator stop show no notice. */
const END_REASON_NOTICE: Record<string, MessageKey> = {
  stt_lost: "capture.recap.endedSttLost",
};

export function RecapModal({
  name = "",
  durationSeconds,
  summaries,
  sourceLang,
  endReason,
  creditsStop,
  transcriptSaved = true,
  assists,
  onOpenFolder,
  onOpenMeeting,
  onCopySummary,
  onOpenAssist,
  onClose,
}: {
  /** The meeting's name as it was when it ended; "" for none, and the card then says "Meeting saved" alone. */
  name?: string;
  durationSeconds: number;
  summaries: Summary[];
  sourceLang: string;
  endReason?: string | null;
  /** Set when the meeting server ended a credits meeting at its minus limit: the end notice says so. */
  creditsStop?: { limit: number; minute: number; payer?: string } | null;
  /** Whether the meeting saved a transcript.txt; a card that is not told lists it. */
  transcriptSaved?: boolean;
  /** The meeting's Arvid Help asks (MEE-236); the terminal ones are counted. */
  assists: AssistFrame[];
  onOpenFolder?: () => void;
  /** Opens the meeting's page in Meetings; absent where Meetings cannot open it ("Index my meetings" off). */
  onOpenMeeting?: () => void;
  /** Puts a text on the clipboard; resolves true when it took it. */
  onCopySummary?: (text: string) => Promise<boolean>;
  /** The Activity's navigate to the assist module, where the answers are read. */
  onOpenAssist: () => void;
  onClose: () => void;
}) {
  const { t, locale } = useShell();
  const assistCount = assists.filter(isTerminal).length;
  const endNoticeKey = endReason ? END_REASON_NOTICE[endReason] ?? null : null;
  const endNotice = creditsStop
    ? creditsStop.payer !== undefined
      ? t("capture.recap.endedCreditsPayer", { name: creditsStop.payer })
      : creditsStop.limit >= 1
      ? t("capture.recap.endedCreditsLimit", { credits: formatCredits(-creditsStop.limit, locale) })
      : t("capture.recap.endedCreditsUsed")
    : endNoticeKey ? t(endNoticeKey) : null;
  // Dismiss on Escape. The modal only mounts while open, so the listener's
  // lifetime matches its visibility.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const source = summaries.find((s) => s.lang === sourceLang);
  const targets = summaries.filter((s) => s.lang !== sourceLang);
  const orderedSummaries = source ? [source, ...targets] : targets;

  // The source-language summary first, then the others; each cut to a few lines until Show more.
  const [more, setMore] = useState(false);
  const [copied, setCopied] = useState(false);
  const first = orderedSummaries[0];
  const copy = first && onCopySummary
    ? () => { void onCopySummary(first.text).then((ok) => setCopied(ok)); }
    : undefined;
  const labelOf = (lang: string) => lang === sourceLang
    ? t("capture.recap.summarySource", { language: languageLabel(lang, t) })
    : t("capture.recap.summary", { language: languageLabel(lang, t) });
  const canMore = !more && orderedSummaries.some((s) => isLong(s.text));

  const langCount = orderedSummaries.length;
  const meta = langCount === 0
    ? formatDuration(durationSeconds)
    : t(langCount === 1 ? "capture.recap.metaOne" : "capture.recap.metaMany", {
        duration: formatDuration(durationSeconds),
        count: langCount,
      });
  const noSpeech = !transcriptSaved && endReason !== "stt_lost";

  return (
    <div
      role="presentation"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("capture.recap.title")}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-full w-full max-w-md flex-col rounded-xl border border-border/70 bg-background shadow-xl"
      >
        <div className="shrink-0 space-y-1 px-6 pt-6 pb-5">
          <h2 className="text-base font-medium text-foreground">
            {name ? t("capture.recap.headingNamed", { name }) : t("capture.recap.heading")}
          </h2>
          {/* A meeting with no name reads "Untitled meeting", never its folder's name. */}
          {!name && (
            <p className="truncate text-xs text-muted-foreground">
              {t("capture.notes.titlePlaceholder")}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {meta}
          </p>
          {endNotice && (
            <p className="mt-1 text-xs text-yellow-600 dark:text-yellow-400">
              {endNotice}
            </p>
          )}
          {noSpeech && (
            <p className="text-xs text-muted-foreground">
              {t("capture.recap.noSpeech")}
            </p>
          )}
        </div>

        {(orderedSummaries.length > 0 || assistCount > 0) && (
          <div data-testid="recap-scroll" className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 pb-5">
            {orderedSummaries.map((s) => (
              <article key={s.lang} className="space-y-1">
                <h3 className="text-xs font-medium text-muted-foreground">{labelOf(s.lang)}</h3>
                <p dir="auto" className={!more ? "line-clamp-4 whitespace-pre-wrap text-sm leading-relaxed text-foreground" : "whitespace-pre-wrap text-sm leading-relaxed text-foreground"}>
                  {s.text}
                </p>
              </article>
            ))}
            {canMore && (
              <button type="button" onClick={() => setMore(true)} className="text-xs font-medium text-foreground hover:underline">
                {t("capture.recap.showMore")}
              </button>
            )}

            {assistCount > 0 && (
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-xs text-muted-foreground">
                  {t(assistCount === 1 ? "capture.recap.assistsOne" : "capture.recap.assistsMany", { count: assistCount })}
                </span>
                <Button variant="outline" size="sm" onClick={onOpenAssist}>
                  {t("capture.recap.openAssist")}
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-6 pt-1 pb-6">
          {/* With a page to open, the folder is a quiet link at the left; without one it is the main way on. */}
          {onOpenMeeting && onOpenFolder && (
            <button type="button" onClick={onOpenFolder} className="mr-auto text-xs text-muted-foreground hover:text-foreground hover:underline">
              {t("capture.recap.openFolder")}
            </button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("capture.recap.close")}
          </Button>
          {copy && (
            <Button variant="outline" size="sm" onClick={copy}>
              {copied ? t("capture.recap.copied") : t("capture.recap.copySummary")}
            </Button>
          )}
          {onOpenMeeting ? (
            <Button size="sm" onClick={onOpenMeeting}>
              {t("capture.recap.openMeeting")}
            </Button>
          ) : onOpenFolder && (
            <Button size="sm" onClick={onOpenFolder}>
              {t("capture.recap.openFolder")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
