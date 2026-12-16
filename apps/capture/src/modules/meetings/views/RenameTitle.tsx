// A meeting page's heading with its "Rename" button. Pressing it asks for the file's own name; a refusal is one plain
// sentence and no field, else one labelled field (the own name, or empty when there is none or it is exactly
// "capture"; the name shown now is the placeholder) with Save and Cancel. Enter saves, Escape cancels (not while
// composing), and the focus goes back to the button. Unchanged text closes without a call; a refusal after Save keeps the
// field and the typed text. After a save a status line says so and `onRenamed` is told the new name ("" = cleared).
// A page that offers Rename elsewhere (its ⋯ menu) passes `openRef`: the heading then has no button of its own, the
// menu calls `openRef.current()`, and the focus goes back through `focusBack` instead.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MutableRefObject } from "react";
import { useShell } from "@/shell/services";
import type { MessageKey } from "@/shell/services";
import type { Reason, Renamer } from "../lib/rename";

export const MAX_NAME_CHARS = 300;

const SENTENCE: Record<Reason, MessageKey> = {
  running: "meetings.rename.running",
  no_details: "meetings.rename.noDetails",
  damaged: "meetings.rename.damaged",
  newer: "meetings.rename.newer",
  bad_name: "meetings.rename.badName",
  failed: "meetings.rename.failed",
};
const BUTTON =
  "shrink-0 rounded-md border border-input px-3 py-1.5 text-sm text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

type Mode = "idle" | "asking" | "editing" | "saving";

export function RenameTitle({ id, shown, renamer, onRenamed, openRef, focusBack }: {
  id: string; shown: string; renamer?: Renamer; onRenamed?: (name: string) => void;
  /** Set to this heading's "start renaming" when Rename lives elsewhere; the heading then draws no button. */
  openRef?: MutableRefObject<(() => void) | null>;
  /** Where the focus goes back to when there is no button of its own. */
  focusBack?: () => void;
}) {
  const { t } = useShell();
  const [mode, setMode] = useState<Mode>("idle");
  const [value, setValue] = useState("");
  const [refusal, setRefusal] = useState<Reason | null>(null);
  const [saved, setSaved] = useState(false);
  const initial = useRef("");
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);
  const giveBack = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // The field takes the focus and its text when it opens; the button gets the focus back when it closes.
  const before = useRef<Mode>("idle");
  useEffect(() => {
    if (mode === "editing" && (before.current === "asking" || before.current === "saving")) {
      input.current?.focus();
      if (before.current === "asking") input.current?.select();
    }
    if (mode === "idle" && giveBack.current) {
      giveBack.current = false;
      if (button.current) button.current.focus();
      else focusBack?.();
    }
    before.current = mode;
  }, [mode]);

  const close = () => {
    giveBack.current = true;
    setMode("idle");
  };

  const press = async () => {
    if (!renamer || mode !== "idle") return;
    setRefusal(null);
    setSaved(false);
    setMode("asking");
    const a = await renamer.ownName(id);
    if (!alive.current) return;
    if (!a.ok) {
      setRefusal(a.reason);
      giveBack.current = true;   // the button was disabled while it asked
      setMode("idle");
      return;
    }
    initial.current = a.name === null || a.name === "capture" ? "" : a.name;
    setValue(initial.current);
    setMode("editing");
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!renamer || mode !== "editing") return;
    if (value.trim() === initial.current) {
      close();
      return;
    }
    setRefusal(null);
    setMode("saving");
    const a = await renamer.rename(id, value);
    if (!alive.current) return;
    if (!a.ok) {
      setRefusal(a.reason);
      setMode("editing");
      return;
    }
    setSaved(true);
    close();
    onRenamed?.(value.trim());
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && !e.nativeEvent.isComposing && mode === "editing") {
      e.preventDefault();
      close();
    }
  };

  if (openRef) openRef.current = renamer ? () => void press() : null;
  const busy = mode === "saving";
  return (
    <div className="min-w-0">
      <div className="flex items-start gap-3">
        <h2 title={shown} className="line-clamp-3 min-w-0 font-display text-2xl font-medium tracking-tight [overflow-wrap:anywhere]">{shown}</h2>
        {renamer && !openRef && (
          <button ref={button} type="button" aria-label={t("meetings.rename.buttonLabel")} disabled={mode !== "idle"} onClick={() => void press()} className={BUTTON}>
            {t("meetings.rename.button")}
          </button>
        )}
      </div>
      {(mode === "editing" || mode === "saving") && (
        <form onSubmit={(e) => void save(e)} className="my-2 flex flex-wrap items-center gap-2">
          <input
            ref={input}
            type="text"
            aria-label={t("meetings.rename.field")}
            placeholder={shown}
            maxLength={MAX_NAME_CHARS}
            value={value}
            readOnly={busy}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onKey}
            className="h-9 min-w-[16rem] flex-1 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <button type="submit" disabled={busy} className={BUTTON}>{t("meetings.rename.save")}</button>
          <button type="button" disabled={busy} onClick={close} className={BUTTON}>{t("meetings.rename.cancel")}</button>
        </form>
      )}
      {refusal && <p role="alert" className="mt-1 text-sm text-warning">{t(SENTENCE[refusal])}</p>}
      <p role="status" className="sr-only">{saved ? t("meetings.rename.saved") : ""}</p>
    </div>
  );
}
