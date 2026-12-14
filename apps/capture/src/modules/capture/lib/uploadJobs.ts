// apps/capture/src/modules/capture/lib/uploadJobs.ts
/** Client-side upload-job list: a mirror of server batch jobs, persisted to
 *  localStorage so it survives app restart. Pure reducer + storage helpers. */
export type JobStatusName =
  | "uploading" | "starting"
  | "received" | "transcoding" | "staging" | "transcribing"
  | "translating" | "summarizing"
  /** Client-only (MEE-207): the server said done and the transcript is being
   *  fetched and written. NOT terminal — a failed fetch retries next tick, and
   *  a restart resumes it; `done` is set only once transcript.txt is on disk. */
  | "saving"
  | "done" | "failed";

/** Why a job failed when the reason is ours to name (MEE-207). Absent when
 *  the failure is the server's own (its `error` text is shown instead). */
export type FailReason = "interrupted" | "not-started" | "unauthorized" | "unknown-job" | "result-missing";

export interface UploadJob {
  id: string;
  filename: string;
  folderName: string;
  targets: string[];
  sourceLang: string;
  status: JobStatusName;
  progress: string;
  detectedLang: string | null;
  error: string | null;
  /** Set when the client names the failure (see FailReason); the row shows
   *  its copy instead of `error`. */
  reason?: FailReason;
  // Provenance for jobs created via the from-link ladder (MEE-64). Absent on
  // plain Upload-tab jobs and on jobs persisted before this field existed —
  // loadJobs casts, no migration.
  source?: string;
  url?: string;
  videoId?: string;
  captionLang?: string | null;
  /** Which sync leg this folder belongs to once the job completes (MEE-146):
   *  "meeting" for Upload-tab jobs (meeting.json written at submit), "library"
   *  for from-link imports (import.json). Absent on jobs persisted before this
   *  field existed — finishDone falls back to `source` ⇒ library, matching the
   *  manifest those jobs actually have on disk. */
  syncKind?: "meeting" | "library";
}

export type JobAction =
  | { type: "add"; job: UploadJob }
  /** `ifLive`: apply `fields` only to a row that is NOT already terminal
   *  (Task 4 fix round 1). `jobsRef` in useUploadJobs only refreshes on
   *  render, so a poll's re-check against it can still read a stale row; the
   *  reducer is the one place that always sees the actual current state, so
   *  this is what makes a late/stale dispatch safe regardless of render
   *  timing. Absent (the default) behaves exactly as a plain update. */
  | { type: "update"; id: string; fields: Partial<UploadJob>; ifLive?: true }
  | { type: "load"; jobs: UploadJob[] };

export function isTerminal(j: UploadJob): boolean {
  return j.status === "done" || j.status === "failed";
}

export function uploadJobsReducer(state: UploadJob[], action: JobAction): UploadJob[] {
  switch (action.type) {
    case "add":
      return [action.job, ...state];
    case "update":
      return state.map(j =>
        (j.id === action.id && !(action.ifLive && isTerminal(j)) ? { ...j, ...action.fields } : j));
    case "load":
      return action.jobs;
    default:
      return state;
  }
}

export const UPLOAD_JOBS_LS_KEY = "arvid-capture.uploadJobs";

export function loadJobs(): UploadJob[] {
  try {
    const raw = localStorage.getItem(UPLOAD_JOBS_LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // A job still "uploading" was persisted while THIS client held the File
    // (create → write → PUT → start). The File is gone after a restart, so
    // nothing can ever advance it: fail it with a reason instead of leaving a
    // row that says "uploading" forever (MEE-207).
    return (parsed as UploadJob[]).map(j => j.status === "uploading"
      ? { ...j, status: "failed" as const, progress: "failed", reason: "interrupted" as const }
      : j);
  } catch {
    return [];
  }
}

export function saveJobs(jobs: UploadJob[]): void {
  try {
    localStorage.setItem(UPLOAD_JOBS_LS_KEY, JSON.stringify(jobs));
  } catch {
    /* quota / disabled storage — non-fatal */
  }
}
