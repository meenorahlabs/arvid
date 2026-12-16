// The top of Home: the next meeting with a video link in the hours ahead, from the calendar ("Next · 10:30 · Teams",
// its title, "Arvid asks when it starts"). Nothing shows without one, off macOS, or without a connected calendar.
// No attendee is ever shown here: the calendar's rule for attendees is about meeting.json alone.
import type { Locale, MessageKey, Translate } from "../i18n";
import { useNextMeeting, type CallKind, type NextDeps } from "./useNextMeeting";

const KIND_KEY: Record<CallKind, MessageKey> = {
  meet: "shell.home.next.meet",
  zoom: "shell.home.next.zoom",
  teams: "shell.home.next.teams",
  webex: "shell.home.next.webex",
  other: "shell.home.next.other",
};

/** The start as the clock on the wall shows it, 24-hour. */
export function startTime(unixSeconds: number, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale === "nb" ? "nb-NO" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone }).format(unixSeconds * 1000);
}

export function NextMeeting({ t, locale, deps }: { t: Translate; locale: Locale; deps?: NextDeps }) {
  const shown = useNextMeeting(deps);
  if (!shown) return null;
  const { next, asks } = shown;
  const head = t(next.running ? "shell.home.next.now" : "shell.home.next.at", { time: startTime(next.start, locale), kind: t(KIND_KEY[next.kind]) });
  return (
    <section
      aria-label={t("shell.home.next.label")}
      data-slot="next-meeting"
      className="flex items-center justify-between gap-4 rounded-xl border border-warning/50 bg-card px-5 py-3.5 text-card-foreground"
    >
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted-foreground">{head}</p>
        <p dir="auto" className="truncate font-display text-base font-medium text-foreground">{next.title || t("shell.home.next.untitled")}</p>
      </div>
      {asks && !next.running && <p className="shrink-0 text-xs text-muted-foreground">{t("shell.home.next.asks")}</p>}
    </section>
  );
}
