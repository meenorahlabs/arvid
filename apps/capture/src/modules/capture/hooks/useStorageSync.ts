// The open build's meeting sync: the same triggers as the closed one (a launch sweep, the end of the meeting, a
// trailing pass while summaries keep landing), but every upload is Rust's and goes to the company's Blob container
// with the person's own Microsoft sign-in (`meeting_storage/`). No token reaches this file. The hook ignores the
// `enabled`, `baseUrl` and `token` the session passes (the open build has no server URL); whether it runs comes
// from `storage_sync_status`: configured, signed in, and not switched off. It returns the shape the footer chip and
// the quit drain already read. Traces carry a status and Azure's error code, never a URL or a token.
//
// The three types are declared here on purpose: this file must not import the closed sync files.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type SyncStatus = "idle" | "syncing" | "synced" | "partial" | "off";

export interface MeetingSync {
  status: SyncStatus;
  syncLibraryFolder(folderName: string): void;
  syncFolderNow(folderName: string, kind: "meeting" | "library"): void;
}

export interface UseMeetingSyncOpts {
  baseUrl: string;
  token: string;
  rootDir: string;
  appVersion?: string;
  folderName: string | null;
  meetingOver: boolean;
  summariesCount: number;
  assistsCount?: number;
  enabled: boolean;
  onTrace?: (kind: string, data: Record<string, unknown>) => void;
  beforeSync?: () => Promise<void>;
  /** Told each time a storage pass's call has settled, whatever its result. */
  onPassEnded?: () => void;
  /** Told once, when the launch sweep has settled or found sync not ready. */
  afterLaunchSweep?: () => void;
}

interface StorageStatus { configured: boolean; signedIn: boolean; latched: string | null; retry: boolean }
interface FolderResult { status: string; uploaded: number; failed: number; code: string | null }

// App startup is contended; the launch sweep waits a few seconds, as the closed one does.
const SWEEP_DELAY_MS = 3000;

export function useStorageSync(opts: UseMeetingSyncOpts): MeetingSync {
  const { folderName, meetingOver, summariesCount } = opts;
  const [status, setStatus] = useState<SyncStatus>("idle");

  const folderNameRef = useRef(folderName);
  folderNameRef.current = folderName;
  const traceRef = useRef(opts.onTrace);
  traceRef.current = opts.onTrace;
  const beforeSyncRef = useRef(opts.beforeSync);
  beforeSyncRef.current = opts.beforeSync;
  const passEndedRef = useRef(opts.onPassEnded);
  passEndedRef.current = opts.onPassEnded;
  const afterSweepRef = useRef(opts.afterLaunchSweep);
  afterSweepRef.current = opts.afterLaunchSweep;

  // One pass at a time; a trigger that arrives meanwhile queues at most one more.
  const busyRef = useRef(false);
  const pendingRef = useRef(false);

  /** The status when sync may run now, else null. A latched uploader shows the chip as off; anything else not ready says nothing. */
  const ready = async (): Promise<StorageStatus | null> => {
    try {
      const s = await invoke<StorageStatus>("storage_sync_status");
      if (!s.configured || !s.signedIn) return null;
      if (s.latched) { setStatus("off"); return null; }
      return s;
    } catch {
      return null;
    }
  };

  /** The chip's status for a result, after the trace line (a status and a code, nothing else). */
  const settled = (r: FolderResult | null): SyncStatus => {
    traceRef.current?.("storage_sync", { status: r?.status ?? "error", code: r?.code ?? null });
    if (r?.status === "off") return "off";
    return !r || r.status === "partial" ? "partial" : "synced"; // "synced" | "skipped"
  };

  const call = async (cmd: string, args: Record<string, unknown>): Promise<FolderResult | null> => {
    try { return await invoke<FolderResult>(cmd, args); } catch { return null; } finally { passEndedRef.current?.(); }
  };

  /** `whole`: at a meeting's end while the team state holds a refusal, the pass is the whole sweep. */
  const runActiveFolderSync = (whole = false) => {
    const folder = folderNameRef.current;
    if (!folder) return;
    if (busyRef.current) { pendingRef.current = true; return; }
    busyRef.current = true;
    void (async () => {
      try {
        const s = await ready();
        if (!s) return;
        setStatus("syncing");
        // Settle pending writes (notes, photos, meeting.json) before the folder is planned; a failure never blocks.
        try { await beforeSyncRef.current?.(); } catch { /* sync proceeds regardless */ }
        setStatus(settled(await (whole && s.retry ? call("storage_sync_sweep", { exclude: null }) : call("storage_sync_folder", { folder }))));
      } finally {
        busyRef.current = false;
        if (pendingRef.current) {
          pendingRef.current = false;
          runActiveFolderSync();
        }
      }
    })();
  };

  // Launch sweep, once, shortly after mount. The active folder is left to its own pass.
  useEffect(() => {
    const timer = setTimeout(() => {
      void (async () => {
        const on = (await ready()) !== null;
        traceRef.current?.("sync_sweep_start", { enabled: on });
        try {
          if (!on) return;
          if (settled(await call("storage_sync_sweep", { exclude: folderNameRef.current })) === "off") setStatus("off");
        } finally {
          afterSweepRef.current?.();
        }
      })();
    }, SWEEP_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The meeting ended: sync its folder.
  const prevOverRef = useRef(meetingOver);
  useEffect(() => {
    const was = prevOverRef.current;
    prevOverRef.current = meetingOver;
    if (!was && meetingOver) runActiveFolderSync(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingOver]);

  // Trailing pass: a summary that lands after the meeting ended (assist.txt never exists in open folders).
  const prevCountsRef = useRef(summariesCount);
  useEffect(() => {
    const ps = prevCountsRef.current;
    prevCountsRef.current = summariesCount;
    if (meetingOver && ps !== summariesCount) runActiveFolderSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summariesCount, meetingOver]);

  // An import or an Upload-tab job finished: sync that folder now. It never moves the chip to syncing or synced
  // (the chip belongs to the meeting path), only to off. Rust skips a folder that is not an open-build meeting.
  const syncFolderNow = (name: string, _kind: "meeting" | "library") => {
    void (async () => {
      if (!(await ready())) return;
      if (settled(await call("storage_sync_folder", { folder: name })) === "off") setStatus("off");
    })();
  };
  const syncLibraryFolder = (name: string) => syncFolderNow(name, "library");

  return { status, syncLibraryFolder, syncFolderNow };
}
