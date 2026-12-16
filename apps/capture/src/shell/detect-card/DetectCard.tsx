// The card's face (MEE-276): props only, so the words and the three actions
// are testable without Tauri. Wording is honest about what v1 knows — a CALL
// for a known meeting app, "is using your microphone" for a browser or any
// other app (the mic signal never says "Meet"). No entrance animation under
// prefers-reduced-motion (styles.css / the class below). The window never
// becomes key, so keyboard focus never lands here — the menu bar (MEE-86) and
// the main window are the keyboard's way to Start.
//
// the second line says what the setup box will have chosen, when main
// has said (`line`); without it the card asks the old question. "Start
// recording" opens the setup box in main.
import { useState } from "react";
import { CalendarIcon, EllipsisIcon, MicIcon } from "lucide-react";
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
}: {
  payload: CardPayload | null;
  line: string | null;
  t: Translate;
  onRecord: () => void;
  onNotNow: () => void;
  onMute: (app: { key: string; name: string }) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  if (payload === null) return null;
  const source: CardSource = payload.source ?? "mic";
  const event = payload.event ?? null;
  // D1: the event's title names the card; "(Meet)" only when the browser and the
  // link agree, else the app the mic reported — honest about what is known.
  const via = event && (payload.kind === "browser" && event.conference === "meet" ? t("shell.detect.viaMeet") : payload.name);
  const title =
    source === "calendar" && event ? t("shell.detect.titleCalendar", { event: event.title })
    : event ? t("shell.detect.titleLinked", { event: event.title, via: via ?? payload.name })
    : payload.kind === "meeting" ? t("shell.detect.titleMeeting", { app: payload.name })
    : t("shell.detect.titleBrowser", { app: payload.name });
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
        </div>
        {source === "mic" && (
        <div className="relative">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={t("shell.detect.more")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <EllipsisIcon className="size-4" aria-hidden="true" />
          </Button>
          {menuOpen && (
            <div role="menu" className="absolute right-0 top-8 z-10 min-w-40 rounded-md border border-border bg-background p-1 shadow-md">
              <button
                type="button"
                role="menuitem"
                className="w-full rounded px-2 py-1.5 text-left text-xs hover:bg-accent"
                onClick={() => { setMenuOpen(false); onMute({ key: payload.key, name: payload.name }); }}
              >
                {t("shell.detect.mute", { app: payload.name })}
              </button>
            </div>
          )}
        </div>
        )}
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onNotNow}>{t("shell.detect.notNow")}</Button>
        <Button size="sm" onClick={onRecord}>{t("shell.detect.start")}</Button>
      </div>
    </div>
  );
}
