// src/shell/quit/QuitModal.tsx
// ⌘Q while a module is busy (MEE-212). Rust does not terminate in that case —
// it emits `menu:quit` and lets the webview ask. Pure display; Shell.tsx owns
// the decision and what follows it (every busy module's stop, then `quit_app`).
// The copy is generic: it names whichever modules are busy, so module #2 needs
// no change here.
//
// Two states. Asking: "X is still running. End it and quit?" with Cancel and
// the confirm. Ending (after confirm): the same dialog stays up naming what is
// still finishing, each with its own status label, until the shell invokes
// quit_app — a quit takes seconds (Capture's summary and folder sync run after
// the relay closes), and on 2026-09-07 that wait was silent and read as a hang.
// The one button left keeps the app open, which is all Cancel can still mean.

import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";

export interface RunningModule {
  id: string;
  /** The module's sidebar label. */
  title: string;
  /** Its `ModuleStatus.label`, when it reports one ("live", "finalizing"). */
  label?: string;
}

export function QuitModal({
  open,
  ending,
  error = null,
  running,
  unsaved = null,
  t,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  /** Confirm has been pressed; the stops are running. */
  ending: boolean;
  /** `quit_app` was invoked and rejected: say so rather than closing on a
   *  quit that did not happen — the silence this dialog exists to end. */
  error?: string | null;
  /** The modules reporting busy, in registry order. May be empty: a module can
   *  go idle while the prompt is up, and the prompt stays — the user asked to
   *  quit, and confirming still quits. */
  running: readonly RunningModule[];
  /** The whole sentence about what is typed and not saved yet, or null. */
  unsaved?: string | null;
  t: Translate;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;

  const titles = running.map((r) => r.title);
  // One literal key per call, so i18n.test.ts's static scan sees every key.
  const body = error !== null
    ? t("shell.quit.failed")
    : ending
    ? t("shell.quit.ending", { modules: listOf(titles, t) })
    : running.length === 0
      ? t("shell.quit.runningNone")
      : running.length === 1
        ? t("shell.quit.runningOne", { modules: listOf(titles, t) })
        : t("shell.quit.runningMany", { modules: listOf(titles, t) });

  // Only something not saved: the question is that sentence, with Quit and Keep Arvid open.
  const onlyUnsaved = unsaved !== null && running.length === 0 && !ending && error === null;

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("shell.quit.title")}
        className="mx-4 w-full max-w-md space-y-5 rounded-xl border border-border/70 bg-background p-6 shadow-xl"
      >
        {!onlyUnsaved && <p className="text-sm text-foreground">{body}</p>}
        {unsaved !== null && !ending && error === null && <p className="text-sm text-foreground">{unsaved}</p>}
        {ending && error === null && running.length > 0 && (
          <ul className="space-y-1 font-mono text-xs text-muted-foreground">
            {running.map((r) => (
              <li key={r.id}>{r.label ? `${r.title} · ${r.label}` : r.title}</li>
            ))}
          </ul>
        )}

        <div className="flex justify-end gap-2 pt-1">
          {onlyUnsaved ? (
            <>
              <Button variant="destructive" size="sm" onClick={onConfirm}>
                {t("shell.quit.quit")}
              </Button>
              <Button variant="outline" size="sm" autoFocus onClick={onCancel}>
                {t("shell.quit.keepOpen")}
              </Button>
            </>
          ) : ending || error !== null ? (
            <Button variant="outline" size="sm" autoFocus onClick={onCancel}>
              {t("shell.quit.keepOpen")}
            </Button>
          ) : (
            <>
              {/* Cancel is the safe default, so it takes focus. */}
              <Button variant="ghost" size="sm" autoFocus onClick={onCancel}>
                {t("shell.quit.cancel")}
              </Button>
              <Button variant="destructive" size="sm" onClick={onConfirm}>
                {t("shell.quit.confirm")}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** "Capture" · "Capture and Research" · "Capture, Research and Agent" — folded
 *  through two locale keys rather than `Intl.ListFormat`, which the ES2020 lib
 *  the app compiles against does not type. */
function listOf(names: readonly string[], t: Translate): string {
  if (names.length <= 1) return names[0] ?? "";
  const head = names.slice(0, -1).reduce((acc, name) => t("shell.quit.listJoin", { a: acc, b: name }));
  return t("shell.quit.listLast", { a: head, b: names[names.length - 1] });
}
