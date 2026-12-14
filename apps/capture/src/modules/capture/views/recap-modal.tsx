// src/modules/capture/views/recap-modal.tsx
// One-time "Meeting saved" confirmation that pops when a meeting ends. Tells
// the presenter what was written and where, and offers to open the folder.
// Pure display — the open-folder action and dismissal are handed in from
// App.tsx; the recap summaries remain visible behind it. The card is never taller
// than the window: the heading and the buttons stay, the file rows scroll between them.

import { useEffect } from "react";
import { languageLabel } from "@/modules/capture/lib/languages";
import { formatDuration, summaryFileName } from "@arvid/core/lib/transcript";
import { isTerminal, type AssistFrame } from "@/modules/capture/lib/assistFrame";
import { formatCredits } from "@/modules/capture/lib/credits";
import { Button } from "@/components/ui/button";
import { useShell, type MessageKey } from "@/shell/services";
import type { Summary } from "../activity/context";

interface SavedFile {
  name: string;
  label: string;
}

/** Human-readable notice for an automatic (non-operator) end. Stage words only,
 *  no vendor names. null reasons / a normal operator stop show no notice. */
const END_REASON_NOTICE: Record<string, MessageKey> = {
  stt_lost: "capture.recap.endedSttLost",
};

export function RecapModal({
  folderName,
  durationSeconds,
  summaries,
  sourceLang,
  endReason,
  creditsStop,
  transcriptSaved = true,
  assists,
  onOpenFolder,
  onOpenAssist,
  onClose,
}: {
  folderName: string;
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

  // The transcript is created on the first final line, so a meeting with no
  // speech has none. Listed first when there is one, then one summary file per
  // language.
  const files: SavedFile[] = [
    ...(transcriptSaved ? [{ name: "transcript.txt", label: t("capture.recap.sourceTranscript") }] : []),
    ...orderedSummaries.map((s) => ({
      name: summaryFileName(s.lang),
      label:
        s.lang === sourceLang
          ? t("capture.recap.summarySource", { language: languageLabel(s.lang, t) })
          : t("capture.recap.summary", { language: languageLabel(s.lang, t) }),
    })),
  ];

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
            {t("capture.recap.heading")}
          </h2>
          <p className="truncate font-mono text-[11px] tracking-wide text-muted-foreground">
            {folderName}
          </p>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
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

        {(files.length > 0 || assistCount > 0) && (
          <div data-testid="recap-scroll" className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 pb-5">
            {files.length > 0 && (
              <ul className="space-y-1.5">
                {files.map((f) => (
                  <li
                    key={f.name}
                    className="flex items-baseline justify-between gap-3 text-sm"
                  >
                    <span className="font-mono text-[13px] text-foreground">
                      {f.name}
                    </span>
                    <span className="truncate text-right text-xs text-muted-foreground">
                      {f.label}
                    </span>
                  </li>
                ))}
              </ul>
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

        <div className="flex shrink-0 justify-end gap-2 px-6 pt-1 pb-6">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("capture.recap.close")}
          </Button>
          {onOpenFolder && (
            <Button variant="outline" size="sm" onClick={onOpenFolder}>
              {t("capture.recap.openFolder")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
