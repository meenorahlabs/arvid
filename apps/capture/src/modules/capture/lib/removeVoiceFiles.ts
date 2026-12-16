/** Asks Rust to remove a finished meeting's own voice files (`voice_files_remove`): it keeps them when the setup
 *  document says `keepSound: true` or the transcript on disk is missing or empty, or the meeting ended for lost transcription. A failure is never an error here;
 *  the files then simply stay, and the launch sweep (`voice_files_sweep`) tries again at the next start. What
 *  happened is told as an `Outcome`: names and counts only, never a path or a text. */
import { invoke } from "@tauri-apps/api/core";

/** How long the sound writer may take to close its file before the files are left alone. */
export const WRITERS_MAX_MS = 15_000;

interface Report { removed: number; failed: number; kept: string | null }

export type Outcome =
  | { at: "removed"; count: number; failed: number }
  | { at: "kept"; why: "keepSound" | "no-transcript" | "transcript-lost" | "writers-timeout" | "locked" | "error"; failed?: number };

function outcomeOf(r: Report): Outcome {
  if (r.kept === "keepSound" || r.kept === "no-transcript" || r.kept === "transcript-lost") return { at: "kept", why: r.kept };
  if (r.removed === 0 && r.failed > 0) return { at: "kept", why: "locked", failed: r.failed };
  return { at: "removed", count: r.removed, failed: r.failed };
}

export async function removeVoiceFiles(folder: string): Promise<Outcome> {
  try { return outcomeOf(await invoke<Report>("voice_files_remove", { folder })); } catch { return { at: "kept", why: "error" }; }
}

/** The launch sweep: the number of voice files removed from meetings that ended after this code first ran on the computer; null on a failure. */
export async function sweepVoiceFiles(): Promise<number | null> {
  try { return await invoke<number>("voice_files_sweep"); } catch { return null; }
}

/** Waits for every writer to settle, then removes the voice files. Nothing is removed when a writer does not settle
 *  within `maxMs` or fails. */
export async function removeVoiceFilesAfter(
  folder: string,
  writers: Array<() => Promise<void>>,
  remove: (folder: string) => Promise<Outcome> = removeVoiceFiles,
  maxMs: number = WRITERS_MAX_MS,
): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), maxMs); });
  const settled = Promise.all(writers.map((w) => w())).then(() => true as const, () => false as const);
  const ok = await Promise.race([settled, late]);
  clearTimeout(timer);
  return ok ? remove(folder) : { at: "kept", why: "writers-timeout" };
}
