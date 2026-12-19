// The team part of Settings, data side. Imported by Shell.tsx and by nothing else (the panel's import graph;
// panel-imports names this folder). Rust owns the team connection (src-tauri/src/team/): this asks once each time
// Settings opens, follows `team:status`, and sends each action to its command. A refused action rejects with
// Rust's one sentence; the part shows it.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { copyText } from "@/lib/copyText";

export const TEAM_STATUS_COMMAND = "team_status_get";
export const TEAM_STATUS_EVENT = "team:status";

export interface TeamView {
  state: "off" | "notConnected" | "connected" | "lost";
  action: "connect" | "signIn" | "signingIn" | null;
  account: string | null;
  storage: string | null;
  line: "signInAgain" | "notLetIn" | "cannotReach" | "accessEnded" | null;
  problem: string | null;
  newMeetings: "team" | "private" | null;
  canDisconnect: boolean;
}
export const TEAM_LINK_EVENT = "team:link";
export const TEAM_AREA_COMMAND = "team_area_get";
export const TEAM_AREA_EVENT = "team:area";

export interface TeamArea { fetchedAt: number | null; full: boolean; indexOff: boolean }
export interface TeamPreview { storage: string; newMeetings: "team" | "private"; otherDirectory: boolean }

export interface Team {
  /** null before Rust has answered. */
  view: TeamView | null;
  /** null before Rust has answered about the team's meetings on this computer. */
  area: TeamArea | null;
  check(text: string): Promise<TeamPreview>;
  checkLink(link: string): Promise<{ text: string; preview: TeamPreview }>;
  save(text: string): Promise<void>;
  /** Puts the link for the saved team file on the clipboard; false when the clipboard did not take it. */
  copyLink(): Promise<boolean>;
  /** A team link a click handed to Arvid, waiting to be read; null when none. */
  arrived: string | null;
  clearArrived(): void;
  signIn(): Promise<void>;
  cancel(): void;
  disconnect(anyway: boolean): Promise<{ waiting: number | null; done: boolean }>;
}

const isView = (v: unknown): v is TeamView => v !== null && typeof v === "object" && typeof (v as TeamView).state === "string";
const isArea = (v: unknown): v is TeamArea => {
  if (v === null || typeof v !== "object") return false;
  const a = v as TeamArea;
  return (a.fetchedAt === null || typeof a.fetchedAt === "number") && typeof a.full === "boolean" && typeof a.indexOff === "boolean";
};
const STORAGE_REFUSALS = ["notLetIn", "cannotReach", "accessEnded"];

export function useTeam(open: boolean): Team {
  const [view, setView] = useState<TeamView | null>(null);
  const [area, setArea] = useState<TeamArea | null>(null);
  const [arrived, setArrived] = useState<string | null>(null);
  const retried = useRef(false);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let unlistenArea: (() => void) | null = null;
    let unlistenLink: (() => void) | null = null;
    // Asks Rust for the link that waits; anything but a non-empty text changes nothing.
    const take = () => {
      invoke<string | null>("team_link_take")
        .then((link) => { if (!disposed && typeof link === "string" && link !== "") setArrived(link); })
        .catch(() => {});
    };
    void (async () => {
      const unL = await listen(TEAM_LINK_EVENT, take);
      if (disposed) unL();
      else unlistenLink = unL;
      take();
      const un = await listen<TeamView>(TEAM_STATUS_EVENT, (e) => { if (isView(e.payload)) setView(e.payload); });
      if (disposed) un();
      else unlisten = un;
      const unA = await listen<TeamArea>(TEAM_AREA_EVENT, (e) => { if (isArea(e.payload)) setArea(e.payload); });
      if (disposed) unA();
      else unlistenArea = unA;
    })();
    return () => { disposed = true; unlisten?.(); unlistenArea?.(); unlistenLink?.(); };
  }, []);

  useEffect(() => {
    if (!open) {
      retried.current = false;
      return;
    }
    let live = true;
    invoke<TeamView>(TEAM_STATUS_COMMAND).then((v) => {
      if (!live || !isView(v)) return;
      setView(v);
      // Arvid asks the storage again at the moment the person looks; the part redraws from `team:status`.
      if (v.state === "lost" && v.line !== null && STORAGE_REFUSALS.includes(v.line) && !retried.current) {
        retried.current = true;
        invoke("storage_sync_retry").catch(() => {});
      }
    }).catch(() => {});
    invoke<TeamArea>(TEAM_AREA_COMMAND).then((a) => { if (live && isArea(a)) setArea(a); }).catch(() => {});
    return () => { live = false; };
  }, [open]);

  return {
    view,
    area,
    check: useCallback((text: string) => invoke<TeamPreview>("team_check", { text }), []),
    checkLink: useCallback((link: string) => invoke<{ text: string; preview: TeamPreview }>("team_link_check", { link }), []),
    save: useCallback((text: string) => invoke<void>("team_save", { text }), []),
    copyLink: useCallback(async () => copyText(await invoke<string>("team_link_get")), []),
    arrived,
    clearArrived: useCallback(() => setArrived(null), []),
    signIn: useCallback(() => invoke<void>("team_sign_in"), []),
    cancel: useCallback(() => { invoke("team_cancel").catch(() => {}); }, []),
    disconnect: useCallback((anyway: boolean) => invoke<{ waiting: number | null; done: boolean }>("team_disconnect", { anyway }), []),
  };
}
