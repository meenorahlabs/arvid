// The update line (MEE-238): "Arvid 0.0.72 is available" and an Update button,
// in the sidebar's user slot beside the version chip. Deliberately the
// quietest thing on screen — never a modal, never a new window, never focus.
// Rendered by Shell.tsx through Sidebar's `notice` slot; renders nothing while
// there is nothing to say, so the idle DOM is unchanged.
//
// Shell-owned: props only, no `useShell()` (module-boundaries.test.ts rule
// 1b), copy through `t`. What it shows is `UpdateState` (useUpdateCore.ts); what it
// does is call `onApply`. The one rule it enforces on its own is the busy
// gate: a live capture disables the button and says why — Rust refuses too,
// but the user should not have to find that out by clicking.
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import type { UpdateState } from "./useUpdate";

export function UpdateLine({
  state,
  busy,
  unsaved,
  t,
  onApply,
}: {
  state: UpdateState;
  /** Any module reports busy — the same aggregate that gates ⌘Q. */
  busy: boolean;
  /** Something typed is not saved yet: an update would restart Arvid and lose it. */
  unsaved: boolean;
  t: Translate;
  onApply: () => void;
}) {
  if (state.phase === "none") return null;

  let detail: string | null = null;
  if (state.phase === "applying") {
    const { downloaded, total } = state;
    if (total !== null && total > 0 && downloaded >= total) detail = t("shell.update.installing");
    else if (total !== null && total > 0) detail = t("shell.update.downloading", { percent: Math.floor((downloaded / total) * 100) });
    else detail = t("shell.update.downloadingNoTotal");
  } else if (state.phase === "failed") {
    detail = state.reason === "not_writable" ? t("shell.update.notWritable") : t("shell.update.failed");
  } else if (busy) {
    detail = t("shell.update.busy");
  } else if (unsaved) {
    detail = t("shell.update.unsaved");
  }

  return (
    <div data-slot="update" className="mb-3 flex flex-col gap-1.5">
      <p className="text-[11px] leading-snug text-muted-foreground" title={state.notes ?? undefined}>
        {t("shell.update.available", { version: state.version })}
      </p>
      {state.phase !== "applying" && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="self-start"
          disabled={busy || unsaved}
          title={busy ? t("shell.update.busy") : unsaved ? t("shell.update.unsaved") : undefined}
          onClick={onApply}
        >
          {t("shell.update.action")}
        </Button>
      )}
      {detail && <span className="text-[11px] leading-snug text-muted-foreground/80">{detail}</span>}
    </div>
  );
}
