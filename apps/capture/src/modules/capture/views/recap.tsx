// src/modules/capture/views/recap.tsx
// Renders the per-language retrospective summaries returned by the server
// after a broadcast ends. Source-language block first (with a · source
// suffix), targets after, in arrival order. Pure display — no IO; the
// open-folder action is handed in as a callback from App.tsx.

import type { Summary } from "../activity/context";
import { languageLabel } from "../lib/languages";
import { useShell } from "@/shell/services";

export function RecapView({
  summaries,
  sourceLang,
  folderName,
  onOpenFolder,
}: {
  summaries: Summary[];
  sourceLang: string;
  folderName: string | null;
  onOpenFolder?: () => void;
}) {
  const { t } = useShell();
  const source = summaries.find((s) => s.lang === sourceLang);
  const targets = summaries.filter((s) => s.lang !== sourceLang);
  const ordered = source ? [source, ...targets] : targets;

  const header = folderName ? (
    <div className="flex items-center justify-between gap-4">
      <span className="truncate font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
        {folderName}
      </span>
      {onOpenFolder && (
        <button
          type="button"
          onClick={onOpenFolder}
          className="whitespace-nowrap font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground transition-colors hover:text-foreground"
        >
          Open folder ↗
        </button>
      )}
    </div>
  ) : null;

  if (ordered.length === 0) {
    return (
      <div className="space-y-6">
        {header}
        <p className="text-sm text-muted-foreground">
          Recap will appear here once the server finishes finalizing.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}
      <div className="space-y-8">
        {ordered.map((s) => (
          <article key={s.lang} className="space-y-2">
            <header className="font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
              {languageLabel(s.lang, t)}
              {s.lang === sourceLang ? " · source" : ""}
            </header>
            <p dir="auto" className="max-w-[65ch] whitespace-pre-wrap text-base leading-relaxed text-foreground">
              {s.text}
            </p>
          </article>
        ))}
      </div>
    </div>
  );
}
