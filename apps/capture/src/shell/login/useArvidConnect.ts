// Connect to the Arvid account (Settings → Account, Direct mode), webview side. Rust owns the connect
// (src-tauri/src/arvid_connect.rs); this asks for the row while the setup is an account, and relays
// Connect, Cancel and Disconnect. Imported by Shell.tsx only (the panel's import graph never reaches it).
// Every failure is reported with Rust's text as a login_failed diagnostic; the card shows plain words
// (connectError.ts). No key or address is traced.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ShellDiagnostic } from "../services";
import type { LoginView } from "./useLogin";

/** Rust's `ConnectView`. */
export interface ArvidConnectView { site: string | null; connected: boolean; connecting: boolean }
export interface ArvidConnect {
  view: ArvidConnectView | null;
  /** A connect of ours is waiting, or Rust already runs one. */
  connecting: boolean;
  /** Any action of ours is waiting for Rust. */
  pending: boolean;
  error: string | null;
  /** Which action `error` came from; absent reads as a Connect. */
  failed?: "connect" | "disconnect" | null;
  connect(): void;
  cancel(): void;
  disconnect(): void;
  /** Open a web address in the default browser (the Settings window itself never navigates). */
  openUrl(url: string): void;
}

const STATUS = "arvid_connect_status_get";

export function useArvidConnect({ login, report }: { login: LoginView | null; report: (d: ShellDiagnostic) => void }): ArvidConnect {
  const [view, setView] = useState<ArvidConnectView | null>(null);
  const [pending, setPending] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<"connect" | "disconnect" | null>(null);
  const busy = useRef(false); // a ref, so two presses in one tick start one action
  const reportRef = useRef(report);
  reportRef.current = report;
  const active = login?.direct === true && login.setup?.state === "account";

  // Rust emits a new login view on every status change (an import included): ask again on each.
  useEffect(() => {
    if (!active) { setView(null); return; }
    let disposed = false;
    invoke<ArvidConnectView>(STATUS)
      .then((v) => { if (!disposed) setView(v); })
      .catch((e: unknown) => {
        if (disposed) return;
        setView(null);
        reportRef.current({ type: "login_failed", data: { command: STATUS, error: String(e) } });
      });
    return () => { disposed = true; };
  }, [login, active]);

  const act = useCallback((kind: "connect" | "disconnect", command: string) => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    setFailed(null);
    setPending(kind);
    invoke<ArvidConnectView>(command)
      .then((v) => setView(v))
      .catch((e: unknown) => {
        setError(String(e));
        setFailed(kind);
        reportRef.current({ type: "login_failed", data: { command, error: String(e) } });
      })
      .finally(() => { busy.current = false; setPending(null); });
  }, []);
  const connect = useCallback(() => act("connect", "arvid_connect"), [act]);
  const disconnect = useCallback(() => act("disconnect", "arvid_disconnect"), [act]);
  const cancel = useCallback(() => {
    invoke("arvid_connect_cancel").catch((e: unknown) => reportRef.current({ type: "login_failed", data: { command: "arvid_connect_cancel", error: String(e) } }));
  }, []);

  const open = useCallback((url: string) => {
    openUrl(url).catch((e: unknown) => reportRef.current({ type: "login_failed", data: { command: "open_url", error: String(e) } }));
  }, []);

  return { view, connecting: pending === "connect" || view?.connecting === true, pending: pending !== null, error, failed, connect, cancel, disconnect, openUrl: open };
}
