// The foot line of the Meetings screen: how many meetings the search index holds, or how far it has come while it
// builds, how many meeting folders couldn't be read ("Show why" opens one row per folder under the line, in place,
// with "Open the folder"; the same button closes it), and the button that builds the index again.
import { useState } from "react";
import type { Translate } from "@/shell/services";
import type { IndexStatus, Progress } from "../lib/types";

const BUTTON = "underline underline-offset-2 hover:text-foreground disabled:no-underline disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const sentenceKey = (code: string) =>
  code === "denied" ? "meetings.unreadable.denied" : code === "missing" ? "meetings.unreadable.missing" : code === "newer_format" ? "meetings.unreadable.newerFormat" : "meetings.unreadable.readError";

export function IndexLine({ t, status, progress, disabled, onRebuild, onOpenFolder, mine = false }: { /** The list holds colleagues' meetings too: the count says it is the person's own. */ mine?: boolean; t: Translate; status: IndexStatus | null; progress: Progress | null; disabled: boolean; onRebuild: () => void; onOpenFolder: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  let count: string | null = null;
  if (progress) count = t("meetings.index.indexing", { done: progress.done, total: progress.total });
  else if (status && mine) count = status.meetings === 1 ? t("meetings.whose.countMineOne") : t("meetings.whose.countMine", { n: status.meetings });
  else if (status) count = status.meetings === 1 ? t("meetings.index.countOne") : t("meetings.index.count", { n: status.meetings });
  const bad = status !== null && status.unreadable_meetings > 0 ? status : null;
  if (!bad && open) setOpen(false);
  return (
    <footer className="sticky bottom-0 border-t border-border/70 bg-background px-6 py-2 text-xs text-muted-foreground">
      {count !== null && <><span>{count}</span>{" · "}</>}
      {bad && (
        <>
          <span>{t("meetings.index.unreadable", { n: bad.unreadable_meetings })}</span>{" — "}
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={BUTTON}>
            {t(open ? "meetings.index.hideWhy" : "meetings.index.showWhy")}
          </button>{" · "}
        </>
      )}
      <button type="button" disabled={disabled} onClick={onRebuild} className={BUTTON}>
        {t("meetings.index.rebuild")}
      </button>
      {bad && open && (
        <ul aria-label={t("meetings.unreadable.label")} className="mt-2 max-h-48 overflow-y-auto">
          {bad.unreadable.map((item) => (
            <li key={item.folder}>
              <span className="text-foreground">{item.folder}</span>{" "}
              <span>{t(sentenceKey(item.code))}</span>{" "}
              <button type="button" onClick={() => onOpenFolder(item.folder)} className={BUTTON}>
                {t("meetings.unreadable.open")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </footer>
  );
}
