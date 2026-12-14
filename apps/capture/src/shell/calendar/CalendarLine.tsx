// One line in the sidebar's notice slot (beside the update line) per provider
// whose connection needs reconnecting — the place a person looks, so a dead
// connection is never silent (MEE-274, MEE-84). Nothing in any other state.
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import type { CalendarView } from "./useCalendar";

export function CalendarLine({ view, t, onOpenSettings }: { view: CalendarView | null; t: Translate; onOpenSettings: () => void }) {
  const dead = view?.providers.filter((p) => p.status === "needsReconnect") ?? [];
  if (dead.length === 0) return null;
  return (
    <>
      {dead.map((p) => (
        <Button key={p.provider} variant="ghost" size="sm" className="h-auto w-full justify-start whitespace-normal px-2 py-1 text-left text-xs text-amber-700" onClick={onOpenSettings}>
          {t("shell.calendar.needsReconnect", { provider: p.label })}
        </Button>
      ))}
    </>
  );
}
