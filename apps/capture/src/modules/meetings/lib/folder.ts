// Opening the meetings folder (Documents, the meetings root, `events`) or one meeting's own folder in it. Never throws,
// never logs a path.
import { documentDir } from "@tauri-apps/api/path";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { PLUGIN } from "@/components/blocks/plugin-page";
import { MEETINGS_ROOT } from "./root";

export function meetingsFolderPath(documentDirPath: string): string {
  const sep = documentDirPath.includes("\\") ? "\\" : "/";
  const base = documentDirPath.replace(/[\\/]+$/, "");
  return [base, MEETINGS_ROOT, "events"].join(sep);
}

export function meetingFolderPath(documentDirPath: string, id: string): string {
  const sep = documentDirPath.includes("\\") ? "\\" : "/";
  return `${meetingsFolderPath(documentDirPath)}${sep}${id}`;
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

/** Opens the folder every meeting is saved in. It is not made here: the screen that offers it lists meetings from it. */
export async function openMeetingsFolder(deps: FolderDeps = { documentDir, openPath: (p) => openPath(p) }): Promise<void> {
  try {
    await deps.openPath(meetingsFolderPath(await deps.documentDir()));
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
