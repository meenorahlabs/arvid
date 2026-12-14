// The sign-in (Settings → Account), webview side. Imported by Shell.tsx and by
// nothing else — NOT by services.tsx (the panel's import graph; panel-imports
// names this folder). Rust owns the sign-in (src-tauri/src/login/); this asks
// once, follows `login:status`, and relays three clicks. A rejected command is
// a diagnostic, never UI: the status event is what the UI shows. The view
// carries a name and an email, never a token.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ShellDiagnostic } from "../services";

/** The release sentinel for this feature (AGENTS.md): ≥ 1 in index-*.js, 0 in the panel's and the card's chunks. */
export const LOGIN_STATUS_COMMAND = "login_status_get";
export const LOGIN_STATUS_EVENT = "login:status";

export type LoginStatus = "unavailable" | "signedOut" | "loading" | "signingIn" | "signedIn" | "needsSignIn";
export type LoginProviderId = "google" | "microsoft";
export interface SetupDestination {
  vendor: "google" | "azure" | "arvid"; host: string | null; region: string | null; project: string | null;
  /** "none" for an Arvid account, which has no sign-in. */
  provider: LoginProviderId | "none"; domain: string | null; tenantId: string | null;
  /** Where meetings are stored (Direct mode, when ai.json names a storage account); null or absent otherwise. */
  storage?: { account: string; container: string } | null;
}
export interface SetupState { state: "none" | "invalid" | "ready" | "account"; reason: string | null; destination: SetupDestination | null }
/** A setup file as the import commands take it: the name and the text, read in the webview. */
export interface SetupFile { name: string; text: string }
export interface SetupPreview { destination: SetupDestination; /** An account setup that names its website: Connect comes next. */ site?: string | null }
export interface LoginView {
  supported: boolean; configured: boolean; status: LoginStatus;
  name: string | null; email: string | null; reason: string | null; lastError: string | null;
  // Direct mode only (open build). Absent or false = today's row; `setup` is null in server mode.
  direct?: boolean; provider?: LoginProviderId | null; setup?: SetupState | null;
  // Server mode only: the Google domain the configured sign-in names, when it is not the build's own. Absent = today's row.
  signInDomain?: string;
}

export function useLogin({ report }: { report: (d: ShellDiagnostic) => void }) {
  const [view, setView] = useState<LoginView | null>(null);
  const reportRef = useRef(report);
  reportRef.current = report;
  const accept = (v: unknown) => {
    setView(v !== null && typeof v === "object" && typeof (v as LoginView).status === "string" ? (v as LoginView) : null);
  };
  const run = useCallback((command: string) => {
    invoke(command).catch((e: unknown) => reportRef.current({ type: "login_failed", data: { command, error: String(e) } }));
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let sawEvent = false; // an event is newer than any get answer still in flight
    void (async () => {
      const un = await listen<LoginView>(LOGIN_STATUS_EVENT, (e) => { sawEvent = true; accept(e.payload); });
      if (disposed) { un(); return; }
      unlisten = un;
      // After the listener exists: a status that changes between the two cannot be missed.
      invoke<LoginView>(LOGIN_STATUS_COMMAND).then((v) => { if (!disposed && !sawEvent) accept(v); })
        .catch((e: unknown) => reportRef.current({ type: "login_failed", data: { command: LOGIN_STATUS_COMMAND, error: String(e) } }));
    })();
    return () => { disposed = true; unlisten?.(); };
  }, []);

  return {
    view,
    signIn: useCallback(() => run("login_sign_in"), [run]),
    cancel: useCallback(() => run("login_cancel"), [run]),
    signOut: useCallback(() => run("login_sign_out"), [run]),
    // The import's two steps. Their rejection is a one-line reason the row shows, so it goes to the caller.
    check: useCallback((files: SetupFile[]) => invoke<SetupPreview>("setup_check", { files }), []),
    save: useCallback((files: SetupFile[]) => invoke<void>("setup_save", { files }), []),
  };
}
