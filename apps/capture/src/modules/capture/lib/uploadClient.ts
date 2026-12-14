/** The upload tab's batch-jobs client: core's client (MEE-23) with a timeout
 *  on every request (MEE-207 slice A). core's calls set none, so a wedged
 *  request left a job row on "uploading" or a poll hanging forever — the same
 *  fault MEE-216 fixed in sync-api.ts. Wrapped HERE, not changed in core:
 *  a core change releases Arvid Live too, and Live is frozen (2026-09-25).
 *  An explicitly passed `fetchImpl` still wins (tests pass fakes). */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import * as core from "@arvid/core/lib/batch-jobs";
import { putTimeoutMs } from "./putTimeout";

/** A small JSON round trip: create, status, a result file. */
export const JSON_TIMEOUT_MS = 30_000;
/** /start runs the server's download + transcode + split INSIDE the request
 *  (MEE-257 finding 4). A timeout here is not a failure: the row goes on
 *  polling and the server's status decides. */
export const START_TIMEOUT_MS = 120_000;

/** Aborts the request after `ms`, the body read included: under plugin-http
 *  the body comes after the headers over IPC, and sync-api.ts learned that a
 *  timer cleared on fetch() resolving leaves the body unguarded. So the body
 *  is read inside the budget and handed back as a buffered Response. */
export function withTimeout(fetchImpl: typeof fetch, ms: number): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const res = await fetchImpl(input, { ...init, signal: controller.signal });
      // Read the body HERE, under the budget, then clear the timer. Leaving
      // the timer to fire after completion is NOT a no-op under plugin-http:
      // its abort calls fetch_cancel / fetch_cancel_body on a finished
      // request → unhandled rejections. Bodies here are small JSON/text, and
      // the PUT's response is empty.
      const body = await res.arrayBuffer();
      return new Response(body.byteLength ? body : null, {
        status: res.status, statusText: res.statusText, headers: res.headers,
      });
    } finally {
      clearTimeout(timer);
    }
  }) as typeof fetch;
}

/** The HTTP status in a core batch-jobs error ("… failed (404)"), or null
 *  for a network error or a timeout. core throws plain Errors whose message
 *  carries the status; reading it here keeps core untouched. */
export function httpStatusOf(e: unknown): number | null {
  const m = /failed \((\d{3})\)/.exec(String(e));
  return m ? Number(m[1]) : null;
}

const timed = (ms: number) => withTimeout(tauriFetch, ms);

export function createJob(opts: Parameters<typeof core.createJob>[0]) {
  return core.createJob({ ...opts, fetchImpl: opts.fetchImpl ?? timed(JSON_TIMEOUT_MS) });
}

export function putToSignedUrl(uploadUrl: string, file: File, fetchImpl?: typeof fetch) {
  return core.putToSignedUrl(uploadUrl, file, fetchImpl ?? timed(putTimeoutMs(file.size)));
}

export function startJob(opts: Parameters<typeof core.startJob>[0]) {
  return core.startJob({ ...opts, fetchImpl: opts.fetchImpl ?? timed(START_TIMEOUT_MS) });
}

export function getJobStatus(opts: Parameters<typeof core.getJobStatus>[0]) {
  return core.getJobStatus({ ...opts, fetchImpl: opts.fetchImpl ?? timed(JSON_TIMEOUT_MS) });
}

export function fetchJobResultText(opts: Parameters<typeof core.fetchJobResultText>[0]) {
  return core.fetchJobResultText({ ...opts, fetchImpl: opts.fetchImpl ?? timed(JSON_TIMEOUT_MS) });
}
