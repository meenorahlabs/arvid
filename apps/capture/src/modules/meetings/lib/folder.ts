// Opening a meeting's own folder: Documents, the meetings root, `events`, the id. Never throws, never logs a path.
import { documentDir } from "@tauri-apps/api/path";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { PLUGIN } from "@/components/blocks/plugin-page";
import { MEETINGS_ROOT } from "./root";

export function meetingFolderPath(documentDirPath: string, id: string): string {
  const sep = documentDirPath.includes("\\") ? "\\" : "/";
  const base = documentDirPath.replace(/[\\/]+$/, "");
  return [base, MEETINGS_ROOT, "events", id].join(sep);
}

export const plainName = (id: string) => id !== "" && id !== "." && id !== ".." && !/[\\/]/.test(id);

export interface FolderDeps {
  documentDir: () => Promise<string>;
  openPath: (path: string) => Promise<void>;
}

export async function openMeetingFolder(
  id: string,
  deps: FolderDeps = { documentDir, openPath: (p) => openPath(p) },
): Promise<void> {
  if (!plainName(id)) return;
  try {
    await deps.openPath(meetingFolderPath(await deps.documentDir(), id));
  } catch {
    console.warn("meetings: open folder failed");
  }
}

/** Opens the build's plugin page in the browser. Never throws, never logs an address. */
export async function openPluginPage(): Promise<void> {
  try {
    await openUrl(PLUGIN.page);
  } catch {
    console.warn("meetings: open plugin page failed");
  }
}
