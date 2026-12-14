// packages/core/src/lib/batch-jobs.ts
/** HTTP client for the server batch file-transcription pipeline (MEE-23).
 *  Mirrors relay-events.ts: tauriFetch + Bearer auth + /api URL building. */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

function apiUrl(baseUrl: string, path: string): string {
  const u = new URL(baseUrl);
  u.pathname = path;
  u.search = "";
  u.hash = "";
  return u.toString();
}

export async function createJob(opts: { baseUrl: string; customerToken: string;
    filename: string; targetLanguages: string[]; sourceLang: string;
    // Injectable, here and on every export below, as in sync-api.ts: under
    // vmForks a `vi.mock` of the plugin may not reach a file whose context
    // already loaded the real one (AGENTS.md, CI), so tests pass a fake.
    fetchImpl?: typeof fetch }) {
  const fetchImpl = opts.fetchImpl ?? tauriFetch;
  const res = await fetchImpl(apiUrl(opts.baseUrl, "/api/jobs/transcribe"), {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ filename: opts.filename, targetLanguages: opts.targetLanguages, sourceLang: opts.sourceLang }),
  });
  if (!res.ok) throw new Error(`create job failed (${res.status}) ${await res.text().catch(() => "")}`);
  const p = (await res.json()) as { jobId?: string; uploadUrl?: string };
  return { jobId: String(p.jobId), uploadUrl: String(p.uploadUrl) };
}

export async function putToSignedUrl(uploadUrl: string, file: File, fetchImpl: typeof fetch = tauriFetch): Promise<void> {
  // Direct PUT to GCS — bypasses the gateway (no 1MB cap); the signed URL is the auth.
  // No Content-Type: the server mints the signed URL WITHOUT content_type, so a
  // Content-Type header here would NOT be in the V4 signature — omit it to be safe.
  const res = await fetchImpl(uploadUrl, { method: "PUT", headers: {}, body: file });
  if (!res.ok) throw new Error(`upload to GCS failed (${res.status})`);
}

export async function startJob(opts: { baseUrl: string; customerToken: string; jobId: string; fetchImpl?: typeof fetch }) {
  const fetchImpl = opts.fetchImpl ?? tauriFetch;
  const res = await fetchImpl(apiUrl(opts.baseUrl, `/api/jobs/${opts.jobId}/start`), {
    method: "POST", headers: { Authorization: `Bearer ${opts.customerToken}` } });
  if (!res.ok) throw new Error(`start job failed (${res.status})`);
  const p = (await res.json()) as { status?: string };
  return { status: String(p.status) };
}

export interface JobStatus {
  jobId: string; status: string; progress: string;
  detectedLang: string | null; targets: string[]; error: string | null;
}

export async function getJobStatus(
  opts: { baseUrl: string; customerToken: string; jobId: string; fetchImpl?: typeof fetch },
): Promise<JobStatus> {
  const fetchImpl = opts.fetchImpl ?? tauriFetch;
  const res = await fetchImpl(apiUrl(opts.baseUrl, `/api/jobs/${opts.jobId}`), {
    headers: { Authorization: `Bearer ${opts.customerToken}` },
  });
  if (!res.ok) throw new Error(`job status failed (${res.status})`);
  const p = (await res.json()) as Partial<JobStatus>;
  return {
    jobId: String(p.jobId ?? opts.jobId),
    status: String(p.status ?? "failed"),
    progress: String(p.progress ?? ""),
    detectedLang: p.detectedLang ?? null,
    targets: p.targets ?? [],
    error: p.error ?? null,
  };
}

export async function fetchJobResultText(
  opts: { baseUrl: string; customerToken: string; jobId: string; name: string; fetchImpl?: typeof fetch },
): Promise<string> {
  const fetchImpl = opts.fetchImpl ?? tauriFetch;
  const res = await fetchImpl(apiUrl(opts.baseUrl, `/api/jobs/${opts.jobId}/${opts.name}`), {
    headers: { Authorization: `Bearer ${opts.customerToken}` },
  });
  if (!res.ok) throw new Error(`result ${opts.name} failed (${res.status})`);
  return res.text();
}
