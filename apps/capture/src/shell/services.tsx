// The runtime API a module reaches through one hook, `useShell()` (spec §2.3).
// With `contract.ts`, the only shell file a module may import (rule 3).
// Shell.tsx provides one value per module, so `reportStatus` already knows
// which module is reporting.
//
// Nothing else belongs here. A module needing something not on this list adds
// it to `ShellServices` — visibly, in this one file — rather than reaching
// into the shell.
import { createContext, useContext, type ReactNode } from "react";
import type { AccountConnectService, MeetingService, ModuleStatus, Navigate, SettingsSectionId } from "./contract";
import type { Locale, Translate } from "./i18n";

// The pure half of the locale service, for module code that has no React
// context to read `useShell()` from — a secondary window's webview (the panel,
// P3b). Re-exported here so rule 3 stays exactly "contract and services", and
// so a module can name the types. Nothing under src/shell/i18n imports Tauri;
// i18n.test.ts pins that, because the panel's bundle must never reach it.
export { makeT, resolveInitialLocale, type Locale, type MessageKey, type Translate } from "./i18n";
export { everyText } from "./i18n/everyText";

export interface ShellSettings {
  serverUrl: string;
  token: string;
  setServerUrl: (value: string) => void;
  setToken: (value: string) => void;
}

/** A shell-side event worth a line in a module's own diagnostics — Capture
 *  writes them to its session trace as `shell_<type>`. Failures (`*_failed`)
 *  also go to console.error; the quit flow's two decisions are recorded so a
 *  trace can say whether the shell ever asked Rust to exit (the 2026-09-07
 *  14:18 trace could not). The two update kinds (MEE-238) are the ONLY place a
 *  failed check or install is reported — the update line shows nothing for a
 *  failed check and two words for a failed install. Closed set: a new kind is
 *  added here, visibly, so a typo cannot reach the trace. */
export interface ShellDiagnostic {
  type:
    | "set_busy_failed"
    | "set_unsaved_failed"
    | "quit_app_failed"
    | "quit_pending"
    | "quit_app"
    | "check_update_failed"
    | "apply_update_failed"
    | "detect_settings_failed"
    | "calendar_failed"
    | "login_failed"
    | "tray_set_failed";
  data?: Record<string, unknown>;
}

export interface ShellServices {
  /** Gateway URL and token. Their localStorage keys keep the legacy names
   *  (§5.2); modules read them HERE, never the keys. */
  settings: ShellSettings;
  navigate: Navigate;
  /** Called from an effect inside the module's Activity whenever its status
   *  changes; feeds the sidebar badge, the session strip, the quit flow and
   *  the settings lock. */
  reportStatus: (status: ModuleStatus) => void;
  /** The DMG version (tauri.conf.json via getVersion()); undefined until read. */
  appVersion: string | undefined;
  /** Opens Settings on that section. No section, or a value that is not a section (a click event), opens the one shown last. */
  openSettings: (section?: SettingsSectionId) => void;
  locale: Locale;
  setLocale: (locale: Locale) => void;
  /** Shell copy, typed on the keys of `i18n/en.ts`. */
  t: Translate;
  /** Subscribe to the shell's own events — a `set_busy` invoke that rejected,
   *  the quit being armed, `quit_app` about to be invoked — so a module can
   *  record them where its diagnostics go. This exists because the console is
   *  not what a user sends in when the app misbehaves, the session trace is. A
   *  handler may return the promise of its write: before `quit_app` the shell
   *  waits (briefly) for those, so the line lands before the process exits.
   *  Returns the unsubscribe. */
  onDiagnostic: (handler: (diagnostic: ShellDiagnostic) => void | Promise<void>) => () => void;
  /** The running meeting, as a bus (MEE-236). Rule 2 forbids a module
   *  importing another, so the module that runs the meeting (Capture)
   *  publishes here — the current meeting, and the frames off its caption
   *  stream — and the module that asks about it (Arvid Help) subscribes. One
   *  object for the app's lifetime, the SAME on every module's services value;
   *  `setCurrent`, `publish` and `registerSyncer` are the meeting module's
   *  side, the rest is anyone's. */
  meeting: MeetingService;
  /** Whether this computer is connected to the Arvid account, and the connect itself, so a module's "not connected"
   *  line can carry its own Connect button. */
  account: AccountConnectService;
}

const ShellServicesContext = createContext<ShellServices | null>(null);

/** Mounted by Shell.tsx around each Activity and around the routed View. */
export function ShellServicesProvider({
  value,
  children,
}: {
  value: ShellServices;
  children: ReactNode;
}) {
  return <ShellServicesContext.Provider value={value}>{children}</ShellServicesContext.Provider>;
}

export function useShell(): ShellServices {
  const services = useContext(ShellServicesContext);
  if (services === null) {
    throw new Error(
      "useShell() called outside <Shell>: modules are mounted by the shell, never rendered on their own",
    );
  }
  return services;
}
