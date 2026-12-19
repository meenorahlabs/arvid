// The card's face (MEE-276): props only, so the words and the three actions
// are testable without Tauri. It says "{app} is using your microphone" for
// every app (the mic signal never says "Meet"), asks "Start a meeting in
// Arvid?", and on a microphone card draws "Don't ask for {app}" as a line of
// its own; a calendar card has its event's title and no such line. No entrance
// animation under prefers-reduced-motion (styles.css / the class below). The
// window never becomes key, so keyboard focus never lands here — the menu bar
// (MEE-86) and the main window are the keyboard's way to Start.
//
// the second line says what the setup box will have chosen, when main
// has said (`line`); without it the card asks the question. "Start meeting"
// opens the setup box in main.
import { CalendarIcon, MicIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Translate } from "@/shell/services";
import type { CardPayload, CardSource } from "./useDetectCard";

export function DetectCard({
  payload,
  line,
  t,
  onRecord,
  onNotNow,
  onMute,
  team,
  onTeam,
}: {
  payload: CardPayload | null;
  line: string | null;
  /** Who sees the meeting, from main's answer; the pair is drawn only when this and `onTeam` are given. */
  team?: "team" | "private" | null;
  onTeam?: (v: "team" | "private") => void;
  t: Translate;
  onRecord: () => void;
  onNotNow: () => void;
  onMute: (app: { key: string; name: string }) => void;
}) {
  if (payload === null) return null;
  const source: CardSource = payload.source ?? "mic";
  const event = payload.event ?? null;
  // D1: the event's title names the card; "(Meet)" only when the browser and the
  // link agree, else the app the mic reported — honest about what is known.
  const via = event && (payload.kind === "browser" && event.conference === "meet" ? t("shell.detect.viaMeet") : payload.name);
  const title =
    source === "calendar" && event ? t("shell.detect.titleCalendar", { event: event.title })
    : event ? t("shell.detect.titleLinked", { event: event.title, via: via ?? payload.name })
    : t("shell.detect.titleMic", { app: payload.name });
  const Icon = source === "calendar" ? CalendarIcon : MicIcon;
  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      aria-label={title}
      className="flex h-screen select-none flex-col justify-between border border-border bg-background p-3 text-foreground motion-safe:animate-in motion-safe:fade-in"
    >
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{title}</p>
          <p className="truncate text-xs text-muted-foreground" title={line ?? undefined}>{line ?? t("shell.detect.subtitle")}</p>
          {source === "mic" && (
            <button
              type="button"
              className="block max-w-full truncate text-left text-xs text-muted-foreground underline-offset-2 outline-none underline decoration-muted-foreground/50 hover:text-foreground hover:decoration-current focus-visible:text-foreground focus-visible:decoration-current"
              onClick={() => onMute({ key: payload.key, name: payload.name })}
            >
              {t("shell.detect.mute", { app: payload.name })}
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        {team != null && onTeam && (
          <div role="group" aria-label={t("shell.detect.whoSees")} className="mr-auto flex gap-1">
            {(["team", "private"] as const).map((c) => (
              <Button key={c} variant={team === c ? "default" : "outline"} size="sm" aria-pressed={team === c} onClick={() => onTeam(c)}>
                {t(c === "team" ? "shell.detect.team" : "shell.detect.private")}
              </Button>
            ))}
          </div>
        )}
        <Button variant="outline" size="sm" onClick={onNotNow}>{t("shell.detect.notNow")}</Button>
        <Button size="sm" onClick={onRecord}>{t("shell.detect.start")}</Button>
      </div>
    </div>
  );
}
