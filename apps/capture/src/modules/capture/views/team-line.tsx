// The Team / Private line: who sees the meeting, with the pressed choice and one plain sentence for it. Drawn only
// when there is a choice to show (team meetings connected).
import { cn } from "@arvid/core/lib/utils";
import { useShell } from "@/shell/services";
import type { Visibility } from "@/lib/meeting-metadata";

const CHOICES: readonly Visibility[] = ["team", "private"];

export function TeamLine({ value, onChange }: { value: Visibility | null; onChange: (v: Visibility) => void }) {
  const { t } = useShell();
  if (value === null) return null;
  return (
    <div className="mt-4">
      <div role="group" aria-label={t("capture.team.whoSees")} className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground" aria-hidden="true">{t("capture.team.whoSees")}</span>
        {CHOICES.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={value === c}
            onClick={() => onChange(c)}
            className={cn(
              "rounded-md border px-3 py-1 text-xs transition-colors",
              value === c
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {t(c === "team" ? "capture.team.team" : "capture.team.private")}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {t(value === "team" ? "capture.team.teamHint" : "capture.team.privateHint")}
      </p>
    </div>
  );
}
