// apps/capture/src/modules/capture/hooks/useUploadJobs.ts
import { useCallback, useEffect, useReducer, useRef } from "react";
import { eventFolderName } from "@arvid/core/lib/transcript";
import * as realClient from "@/modules/capture/lib/uploadClient";
import { httpStatusOf } from "@/modules/capture/lib/uploadClient";
import * as realSave from "@/modules/capture/lib/saveUploadResult";
import { UPLOAD_ROOT } from "@/modules/capture/lib/saveUploadResult"; // module-level constant, not part of the mockable Deps
import { writeImportManifest, type ImportManifest } from "@/modules/capture/lib/importManifest";
import { readStampSource, stampOf, type StampSource } from "@/lib/meetingStamp";
import { writeUploadMeetingFiles, type UploadMeetingDetails } from "@/modules/capture/lib/uploadMeeting";
import {
  uploadJobsReducer, loadJobs, saveJobs, isTerminal, type UploadJob, type FailReason,
} from "@/modules/capture/lib/uploadJobs";

/** Provenance for a job submitted with a known origin (from-link audio
 *  fallback, upload tab) — carried into both `import.json` and the
 *  dispatched job so the row can show where the transcript came from.
 *  `url`/`videoId` are nullable: uploads have neither. The probe-metadata
 *  fields are optional — re-transcribe only ever has `{id,title}` to work
 *  with, so it (and any caller that omits them) lands nulls in the manifest. */
export interface ImportProvenance {
  source: ImportManifest["source"];
  url: string | null;
  videoId: string | null;
  title: string;
  captionLang: string | null;
  durationS?: number | null;
  channel?: string | null;
  uploadDate?: string | null;
  description?: string | null;
}

export interface UseUploadJobs {
  jobs: UploadJob[];
  /** `meeting` (MEE-146, Upload tab) and `provenance` (from-link imports) are
   *  mutually exclusive; `meeting` wins if both arrive. A meeting submit
   *  writes meeting.json + notes.txt at submit time and the folder syncs on
   *  the MEETING leg; a provenance submit writes import.json (library leg).
   *  Resolves `true` once the recording and its details are ON DISK (the
   *  caller may clear its form), `false` when nothing was written (the
   *  server refused or the local save failed — the form must be kept). Every
   *  failure also lands on the job row, which exists before anything can
   *  fail (MEE-207). Never rejects. */
  submit(
    file: File, targets: string[], sourceLang: string,
    provenance?: ImportProvenance, meeting?: UploadMeetingDetails,
  ): Promise<boolean>;
  retry(jobId: string): void;
  /** Append an already-terminal job (e.g. the from-link captions ladder's
   *  synthetic done-job, MEE-64) straight into state — no server call. */
  appendJob(job: UploadJob): void;
}

interface Deps {
  pollMs?: number;
  now?: () => Date;
  client?: Pick<typeof realClient, "createJob" | "putToSignedUrl" | "startJob" | "getJobStatus" | "fetchJobResultText">;
  save?: Pick<typeof realSave, "saveUploadAudio" | "saveUploadResult">;
  /** Fired from `finishDone`, after a manifest-carrying job's result files
   *  are all on disk, with the job's bare folder name (MEE-67) and the sync
   *  kind its manifest routes to (MEE-146): "meeting" for Upload-tab jobs,
   *  "library" for from-link imports. Jobs without a manifest written at
   *  submit never fire this. */
  onImportComplete?: (folderName: string, kind: "meeting" | "library") => void;
  /** App-trace sink (MEE-207): one `upload` line per step. Receives only
   *  step, jobId, ok, httpStatus, reason — never the URL, token, filename,
   *  folder name or any response text. */
  onTrace?: (type: string, data: Record<string, unknown>) => void;
  /** The app's version, written into an upload's meeting.json. */
  appVersion?: string;
  /** The stamp source, read once per meeting submit (a link import reads none). */
  readStamp?: () => Promise<StampSource>;
}

export function useUploadJobs(baseUrl: string, token: string, deps: Deps = {}): UseUploadJobs {
  const pollMs = deps.pollMs ?? 2000;
  const now = deps.now ?? (() => new Date());
  const client = deps.client ?? realClient;
  const save = deps.save ?? realSave;

  const [jobs, dispatch] = useReducer(uploadJobsReducer, undefined as unknown as UploadJob[], loadJobs);
  // persist on change
  useEffect(() => { saveJobs(jobs); }, [jobs]);

  // keep latest jobs for the polling interval without re-subscribing each tick
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const savingRef = useRef<Set<string>>(new Set());
  // Latest-value ref (not a useCallback dep): App re-creates this callback's
  // identity every render (it comes from useMeetingSync's ungated return), and
  // putting it in finishDone's dependency array would tear down/recreate the
  // poll interval below on every render instead of every pollMs.
  const onImportCompleteRef = useRef(deps.onImportComplete);
  onImportCompleteRef.current = deps.onImportComplete;

  const onTraceRef = useRef(deps.onTrace);
  onTraceRef.current = deps.onTrace;
  const trace = useCallback((data: Record<string, unknown>) => {
    try { onTraceRef.current?.("upload", data); } catch { /* never break the upload path */ }
  }, []);
  /** Jobs whose /start is in flight: the poll must not read the server's
   *  still-"uploading" status as "never started" while our request is on
   *  its way (Task 4). */
  const startingRef = useRef<Set<string>>(new Set());
  const fail = useCallback((id: string, step: string, e: unknown, reason?: FailReason) => {
    const httpStatus = httpStatusOf(e);
    // A 403 on the signed GCS PUT means the signed URL itself expired, not
    // the customer token — never auto-name it "unauthorized".
    const named: FailReason | undefined =
      reason ?? (step !== "put" && (httpStatus === 401 || httpStatus === 403) ? "unauthorized" : undefined);
    // ifLive: this can race a row that already failed through another path
    // (the last render-timing window) — never resurrect or overwrite it.
    dispatch({ type: "update", id, fields: {
      status: "failed", progress: "failed", error: e == null ? null : String(e),
      ...(named ? { reason: named } : {}),
    }, ifLive: true });
    trace({ step, jobId: id, ok: false, httpStatus, reason: named ?? null });
  }, [trace]);

  const submit = useCallback(async (
    file: File, targets: string[], sourceLang: string,
    provenance?: ImportProvenance, meeting?: UploadMeetingDetails,
  ): Promise<boolean> => {
    // Strip the extension before slugifying — slugifySessionName turns "." into
    // "-", so "talk.m4a" would otherwise become "talk-m4a_...". (B1)
    const baseName = file.name.replace(/\.[^.]+$/, "");
    // The stamp is taken at submit (a meeting upload only); awaited just before the files are written.
    const stampRead = meeting ? (deps.readStamp ?? readStampSource)() : null;
    const folderName = eventFolderName(baseName, now());
    // The row exists BEFORE anything can fail (MEE-207): a failure anywhere
    // below lands on it. The id is local until the server names the job —
    // random, never derived from the filename: it reaches the trace, and two
    // submits of one name in one second must not share a row.
    let id = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    dispatch({ type: "add", job: {
      id, filename: file.name, folderName, targets, sourceLang,
      status: "uploading", progress: "creating", detectedLang: null, error: null,
      ...(meeting ? {
        source: "file-upload", syncKind: "meeting" as const,
      } : provenance ? {
        source: provenance.source,
        url: provenance.url ?? undefined,
        videoId: provenance.videoId ?? undefined,
        syncKind: "library" as const,
      } : {}),
    } });
    trace({ step: "submit", jobId: id });

    let uploadUrl: string;
    try {
      const created = await client.createJob({
        baseUrl, customerToken: token, filename: file.name, targetLanguages: targets, sourceLang,
      });
      dispatch({ type: "update", id, fields: { id: created.jobId } });
      id = created.jobId;
      uploadUrl = created.uploadUrl;
      trace({ step: "create", jobId: id, ok: true });
    } catch (e) {
      fail(id, "create", e);
      return false;
    }

    // Written only once the server has accepted the job: a refused create
    // leaves nothing on disk — no orphan folder for the launch sweep to sync
    // as a transcript-less meeting (MEE-207 review, finding 7).
    try {
      await save.saveUploadAudio(folderName, file);
      if (meeting) {
        // MEE-146: an audio upload is the user's own recording — a MEETING (a
        // voice note is a meeting with one participant), never library material.
        // meeting.json is the routing (sync dispatches on which manifest the
        // folder contains), so writing it here, instead of import.json, is the
        // whole classification. Notes are one-shot and must land NOW: the first
        // sync (transcript-done) closes the window, and for a short file that is
        // near-immediate.
        const stamp = stampOf(stampRead ? await stampRead : {}, deps.appVersion, { made: false });
        await writeUploadMeetingFiles(`${UPLOAD_ROOT}/${folderName}`, meeting, baseName, now(), undefined, stamp);
      } else if (provenance) {
        await writeImportManifest(`${UPLOAD_ROOT}/${folderName}`, {
          schemaVersion: 2,
          durationS: null, channel: null, uploadDate: null, description: null,
          ...provenance,
          importedAt: now().toISOString(),
        });
      }
    } catch (e) {
      fail(id, "save", e);
      return false;
    }

    dispatch({ type: "update", id, fields: { progress: "uploading" } });
    try {
      await client.putToSignedUrl(uploadUrl, file);
      trace({ step: "put", jobId: id, ok: true });
    } catch (e) {
      fail(id, "put", e);
      return true; // the recording and its details are on disk
    }

    dispatch({ type: "update", id, fields: { status: "starting", progress: "starting" } });
    startingRef.current.add(id);
    try {
      const started = await client.startJob({ baseUrl, customerToken: token, jobId: id });
      // The server's /start answers 200 {"status":"failed"} with NO reason
      // (MEE-257): leave the row non-terminal, and the next poll reads the
      // server's error text onto it.
      if (started.status !== "failed") {
        dispatch({ type: "update", id, fields: {
          status: started.status as UploadJob["status"], progress: started.status,
        } });
      }
      trace({ step: "start", jobId: id, ok: started.status !== "failed" });
    } catch (e) {
      const httpStatus = httpStatusOf(e);
      if (httpStatus === 401 || httpStatus === 403) fail(id, "start", e);
      else if (httpStatus === 404) fail(id, "start", e, "unknown-job");
      // A timeout, a network error or a 5xx: the request may still have
      // started the job — /start does all its work inside the request. The
      // row stays "starting" and the poll reads what the server did.
      else trace({ step: "start", jobId: id, ok: false, httpStatus, pending: true });
    } finally {
      startingRef.current.delete(id);
    }
    return true;
  }, [baseUrl, token, client, save, now, trace, fail]);

  const finishDone = useCallback(async (job: UploadJob) => {
    if (savingRef.current.has(job.id)) return;
    savingRef.current.add(job.id);
    try {
      let transcript: string;
      try {
        transcript = await client.fetchJobResultText({
          baseUrl, customerToken: token, jobId: job.id, name: "transcript.txt" });
      } catch (e) {
        // The server said done, so a 404 means the result is gone for good.
        // Anything else (timeout, network, 5xx) stays "saving" and the next
        // tick fetches again — never "done" with no transcript on disk.
        if (httpStatusOf(e) === 404) fail(job.id, "fetch", e, "result-missing");
        else trace({ step: "fetch", jobId: job.id, ok: false, httpStatus: httpStatusOf(e), pending: true });
        return;
      }
      const translations: Record<string, string> = {};
      const summaries: Record<string, string> = {};
      for (const lang of job.targets) {
        try {
          translations[lang] = await client.fetchJobResultText({
            baseUrl, customerToken: token, jobId: job.id, name: `translated_${lang}.txt` });
        } catch { /* a missing translation is non-fatal */ }
        try {
          summaries[lang] = await client.fetchJobResultText({
            baseUrl, customerToken: token, jobId: job.id, name: `summary_${lang}.txt` });
        } catch { /* a missing summary is non-fatal */ }
      }
      try {
        const kept = await save.saveUploadResult(job.folderName, { transcript, translations, summaries });
        if (kept) trace({ step: "voice_files", jobId: job.id, ...kept });
      } catch (e) {
        fail(job.id, "save-result", e);   // a local write error: retrying every 2 s would not help
        return;
      }
      // `done` only now: before MEE-207 it was set before the fetch, so a
      // failed fetch — or a quit in that window — left a "done" row with no
      // transcript that nothing ever retried. `ifLive`: a row that failed
      // (through any path) while this save was in flight must stay failed.
      dispatch({ type: "update", id: job.id, fields: { status: "done", progress: "done" }, ifLive: true });
      trace({ step: "done", jobId: job.id, ok: true });
      // Manifest gate: `job.source` is only set when submit() was called with
      // meeting details or an ImportProvenance (which wrote meeting.json /
      // import.json at submit time) — a legacy/plain re-transcribe job carries
      // neither and must not trigger a sync. The kind must match the manifest
      // on disk: jobs persisted before `syncKind` existed were all
      // provenance/import.json jobs, so the fallback is "library".
      // Guarded: a throw here would otherwise reject tick() — an async
      // setInterval callback — as an unhandled rejection (none is handled).
      try {
        if (job.source) onImportCompleteRef.current?.(job.folderName, job.syncKind ?? "library");
      } catch {
        trace({ step: "sync", jobId: job.id, ok: false });
      }
    } finally {
      savingRef.current.delete(job.id);
    }
  }, [baseUrl, token, client, save, fail, trace]);

  // poll every job the SERVER can advance
  const tickingRef = useRef(false);
  useEffect(() => {
    if (!baseUrl || !token) return;
    const tick = async () => {
      // A slow request (up to its timeout) must not let ticks pile up behind it.
      if (tickingRef.current) return;
      tickingRef.current = true;
      try {
        for (const job of jobsRef.current) {
          // jobsRef can lag a dispatch that landed after this tick captured
          // its snapshot (another job's fail() in the same array, say); look
          // the row up fresh rather than trusting the snapshot's copy.
          const live = jobsRef.current.find(j => j.id === job.id) ?? job;
          // "uploading" is the client's own phase (create → write → PUT) and
          // its id may still be local; a job whose /start is in flight would
          // read as never-started.
          if (isTerminal(live) || live.status === "uploading" || startingRef.current.has(live.id)) continue;
          let s: Awaited<ReturnType<typeof client.getJobStatus>>;
          try {
            s = await client.getJobStatus({ baseUrl, customerToken: token, jobId: job.id });
          } catch (e) {
            // A request sent before the row failed through another path (a
            // PUT failing while this call was in flight, say) can resolve
            // after that failure. Re-read the row before acting on a stale
            // error too — never overwrite a row that finished meanwhile.
            const current = jobsRef.current.find(j => j.id === job.id);
            if (!current || isTerminal(current)) continue;
            const httpStatus = httpStatusOf(e);
            if (httpStatus === 401 || httpStatus === 403) fail(job.id, "status", e, "unauthorized");
            else if (httpStatus === 404) fail(job.id, "status", e, "unknown-job");
            // a timeout, a network error or a 5xx: transient, next tick
            continue;
          }
          // The row may have reached a terminal state — or disappeared —
          // while this request was in flight; re-read it before dispatching
          // anything, so a stale response can't resurrect a failed row. This
          // is belt-and-braces with the reducer's `ifLive` below: `jobsRef`
          // only refreshes on render, so it can itself be stale relative to
          // a dispatch that already landed — `ifLive` is what makes the
          // dispatches beyond this point safe regardless of render timing.
          const current = jobsRef.current.find(j => j.id === job.id);
          if (!current || isTerminal(current)) continue;
          if (s.status === "uploading") {
            // Our /start is not in flight and the server never received one:
            // it never times such a job out (MEE-257), so without this the
            // row would poll — and wake the meeting server — forever.
            fail(job.id, "status", null, "not-started");
            continue;
          }
          if (s.status === "done") {
            if (current.status !== "saving") {
              dispatch({ type: "update", id: job.id, fields: {
                status: "saving", progress: "saving", detectedLang: s.detectedLang }, ifLive: true });
            }
            await finishDone({ ...current, detectedLang: s.detectedLang });
            continue;
          }
          dispatch({ type: "update", id: job.id, fields: {
            status: s.status as UploadJob["status"], progress: s.progress,
            detectedLang: s.detectedLang, error: s.error }, ifLive: true });
          if (s.status === "failed") trace({ step: "status", jobId: job.id, ok: false });
        }
      } finally {
        tickingRef.current = false;
      }
    };
    const h = setInterval(tick, pollMs);
    return () => clearInterval(h);
  }, [baseUrl, token, pollMs, client, finishDone, fail, trace]);

  const retry = useCallback((_jobId: string) => {
    // v1: retry is driven from the screen (re-pick + submit). Stub kept for
    // the interface; wire to a real re-submit when the screen grows a Retry.
  }, []);

  const appendJob = useCallback((job: UploadJob) => {
    dispatch({ type: "add", job });
  }, []);

  return { jobs, submit, retry, appendJob };
}
