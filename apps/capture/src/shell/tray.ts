// The menu bar icon's menu (Mac) and the tray icon's menu (Windows), the shell's side: the state and the words Rust
// draws. Pure; the shell sends the result with `tray_set` (Shell.tsx). Nothing of a module's own words reaches it.
import type { ModuleDefinition, ModuleId, ModuleStatus } from "./contract";
import type { Translate } from "./i18n";

export type TrayState = "idle" | "starting" | "recording" | "finishing";

/** Rust's `tray::Menu`, field for field. `open` and `quit` keep `{app}` for Rust to fill with the app's own name. */
export interface TrayMenu {
  state: TrayState;
  start: string | null;
  stop: string;
  open: string;
  settings: string;
  quit: string;
  line: string;
}

const two = (n: number) => String(n).padStart(2, "0");

export function trayMenu(args: {
  modules: readonly ModuleDefinition[];
  statuses: ReadonlyMap<ModuleId, ModuleStatus>;
  t: Translate;
}): TrayMenu {
  const { modules, statuses, t } = args;
  const busy = modules.map((m) => statuses.get(m.id)).filter((s): s is ModuleStatus => s !== undefined && s.busy);
  const action = modules.find((m) => m.home?.primaryAction !== undefined)?.home?.primaryAction;
  const words = {
    start: action ? t(action.label) : null,
    stop: t("shell.tray.stop"),
    open: t("shell.tray.open"),
    settings: t("shell.tray.settings"),
    quit: t("shell.tray.quit"),
  };
  if (busy.length === 0) return { state: "idle", ...words, line: "" };
  if (busy.some((s) => s.pending)) return { state: "starting", ...words, line: t("shell.tray.starting") };
  const since = busy.find((s) => s.startedAt !== undefined)?.startedAt;
  if (since !== undefined) {
    const d = new Date(since);
    const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
    return { state: "recording", ...words, line: t("shell.tray.recordingSince", { time }) };
  }
  return { state: "finishing", ...words, line: t("shell.tray.finishing") };
}

/** The menu's Stop meeting: the stop of every busy module that offers one, as the session strip's button does. */
export function stopFromMenu(
  modules: readonly ModuleDefinition[],
  statuses: ReadonlyMap<ModuleId, ModuleStatus>,
): void {
  for (const m of modules) {
    const status = statuses.get(m.id);
    if (status?.busy && status.stopLabel) status.stop?.();
  }
}
