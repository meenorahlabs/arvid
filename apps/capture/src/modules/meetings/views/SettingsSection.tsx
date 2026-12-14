// The Meetings module's part of Settings: the switch "Index my meetings", where the index is kept, how big it is and
// when it was last updated, Open folder and Rebuild index. It reads the index's settings once, when Settings opens,
// and shows nothing until they are read. The switch is drawn here in the look of the dialog's other switches: the
// module cannot reach theirs.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { PathText } from "@/components/blocks/path-text";
import { useShell } from "@/shell/services";
import type { IndexClient } from "../lib/client";
import { formatBytes, indexTime } from "../lib/format";
import type { IndexError, IndexSettings } from "../lib/types";

type Note = { kind: "saveFailed" } | { kind: "deleteFailed"; file: string } | { kind: "rebuildFailed" } | { kind: "rebuilding" } | null;

const isView = (v: unknown): v is IndexSettings => typeof v === "object" && v !== null && typeof (v as IndexSettings).enabled === "boolean";
const MUTED = "text-xs text-muted-foreground";

export function SettingsSection({ client }: { client: IndexClient }) {
  const { t, locale } = useShell();
  const [view, setView] = useState<IndexSettings | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [changing, setChanging] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    client.settings().then((v) => { if (alive.current && isView(v)) setView(v); }, () => {});
    return () => { alive.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (view === null) return null;

  const change = (enabled: boolean) => {
    setChanging(true);
    setNote(null);
    client.setEnabled(enabled).then(
      (v) => { if (alive.current) { if (isView(v)) setView(v); setChanging(false); } },
      (e: IndexError) => {
        if (!alive.current) return;
        setChanging(false);
        if (e.message === "delete_failed") {
          setView({ ...view, enabled: false, bytes: null, last_read_at: null });
          setNote({ kind: "deleteFailed", file: e.file ?? "" });
        } else {
          setNote({ kind: "saveFailed" });
        }
      },
    );
  };
  const rebuild = () => {
    setRebuilding(true);
    setNote(null);
    client.rebuild().then(
      () => { if (alive.current) { setRebuilding(false); setNote({ kind: "rebuilding" }); } },
      () => { if (alive.current) { setRebuilding(false); setNote({ kind: "rebuildFailed" }); } },
    );
  };
  const openFolder = () => { client.openIndexFolder().catch(() => {}); };

  const on = view.enabled;
  return (
    <div role="group" aria-labelledby="meetings-index-title" className="space-y-2 border-t border-border/70 pt-4">
      <p id="meetings-index-title" className="font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
        {t("meetings.settings.title")}
      </p>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={t("meetings.settings.enabled")}
        disabled={changing}
        onClick={() => change(!on)}
        className="flex w-full items-center justify-between gap-3 rounded-lg text-left text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
      >
        <span>{t("meetings.settings.enabled")}</span>
        <span aria-hidden="true" className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-foreground" : "bg-muted"}`}>
          <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-background transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
        </span>
      </button>
      <p className={MUTED}>{t("meetings.settings.about")}</p>
      <p className={`${MUTED} [overflow-wrap:anywhere]`}><PathText text={t("meetings.settings.folder", { path: view.folder })} /></p>
      {on && view.last_read_at !== null && <p className={MUTED}>{t("meetings.settings.updated", { time: indexTime(view.last_read_at) })}</p>}
      <div className="flex items-center justify-between gap-3">
        <p className={MUTED}>{t("meetings.settings.size", { size: view.bytes === null ? "—" : formatBytes(view.bytes, locale) })}</p>
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" size="sm" onClick={openFolder}>{t("meetings.page.openFolder")}</Button>
          <Button variant="outline" size="sm" disabled={!on || changing || rebuilding} onClick={rebuild}>{t("meetings.index.rebuild")}</Button>
        </div>
      </div>
      {note?.kind === "rebuilding" && <p className={MUTED}>{t("meetings.settings.rebuilding")}</p>}
      {note?.kind === "rebuildFailed" && <p className="text-xs text-destructive">{t("meetings.settings.rebuildFailed")}</p>}
      {note?.kind === "saveFailed" && <p className="text-xs text-destructive">{t("meetings.settings.saveFailed")}</p>}
      {note?.kind === "deleteFailed" && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-xs text-destructive">{t("meetings.settings.deleteFailed", { file: note.file })}</p>
          <Button variant="outline" size="sm" className="whitespace-nowrap" disabled={changing} onClick={() => change(false)}>{t("meetings.settings.tryAgain")}</Button>
        </div>
      )}
    </div>
  );
}
