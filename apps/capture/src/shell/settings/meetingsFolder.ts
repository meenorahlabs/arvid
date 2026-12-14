// Settings' "Meetings are saved in" line and its Open folder button: the folder
// a module keeps its meetings in (`storage.meetings`, under Documents), shown as
// a path and opened in Finder or Explorer. The shell cannot import a module's
// code (contract rule 1), so these are the same open steps the Upload view
// takes, over the folder the module declares.
import { useCallback, useEffect, useState } from "react";
import { documentDir, homeDir } from "@tauri-apps/api/path";
import { BaseDirectory, mkdir } from "@tauri-apps/plugin-fs";
import { openPath } from "@tauri-apps/plugin-opener";

/** The folder as the line shows it: Documents, then `root`. On a `/` path the
 *  home folder reads `~`; a Windows path stays whole. */
export function meetingsFolderText(documentDir: string, home: string | null, root: string): string {
  const sep = documentDir.includes("\\") ? "\\" : "/";
  const docs = documentDir.endsWith(sep) ? documentDir.slice(0, -1) : documentDir;
  const path = `${docs}${sep}${root}`;
  if (sep === "\\" || home === null) return path;
  const base = home.endsWith("/") ? home.slice(0, -1) : home;
  if (base !== "" && (path === base || path.startsWith(`${base}/`))) return `~${path.slice(base.length)}`;
  return path;
}

export interface MeetingsFolder {
  /** The path to show; null until known, or when no module keeps meetings. */
  text: string | null;
  /** Makes the folder if it is missing, then opens it. */
  open(): void;
}

export function useMeetingsFolder({ storage }: { storage: { root: string; meetings?: string } | null }): MeetingsFolder {
  const root = storage?.meetings ? storage.root : null;
  const meetings = storage?.meetings ?? null;
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    if (root === null) return;
    let live = true;
    void (async () => {
      try {
        const docs = await documentDir();
        const home = await homeDir().catch(() => null);
        if (live) setText(meetingsFolderText(docs, home, root));
      } catch {
        // No path to show: the line stays hidden.
      }
    })();
    return () => { live = false; };
  }, [root]);

  const open = useCallback(() => {
    if (meetings === null) return;
    void (async () => {
      try {
        await mkdir(meetings, { baseDir: BaseDirectory.Document, recursive: true });
        const docs = await documentDir();
        const sep = docs.endsWith("/") ? "" : "/";
        await openPath(`${docs}${sep}${meetings}`);
      } catch (err) {
        console.warn("[meetingsFolder]", err);
      }
    })();
  }, [meetings]);

  return { text: root === null ? null : text, open };
}
