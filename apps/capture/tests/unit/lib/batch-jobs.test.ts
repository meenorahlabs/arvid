// apps/capture/tests/unit/lib/batch-jobs.test.ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createJob, putToSignedUrl, startJob, getJobStatus, fetchJobResultText } from "@arvid/core/lib/batch-jobs";

// Injected, not vi.mock("@tauri-apps/plugin-http"): under vmForks that mock may
// not reach this file once another file in its context loaded the real plugin.
const fetchM = vi.fn<typeof fetch>();
beforeEach(() => fetchM.mockReset());

describe("batch-jobs client", () => {
  it("createJob posts metadata JSON and returns jobId + uploadUrl", async () => {
    fetchM.mockResolvedValue({ ok: true, json: async () => ({ jobId: "J", uploadUrl: "https://gcs/put" }) } as any);
    const out = await createJob({ baseUrl:"https://x", customerToken:"T",
      filename:"talk.m4a", targetLanguages:["en"], sourceLang:"auto", fetchImpl: fetchM });
    expect(out).toEqual({ jobId:"J", uploadUrl:"https://gcs/put" });
    const [url, init] = fetchM.mock.calls[0];
    expect(url).toBe("https://x/api/jobs/transcribe");
    expect(init.method).toBe("POST");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body)).toEqual({ filename:"talk.m4a", targetLanguages:["en"], sourceLang:"auto" });
  });

  it("putToSignedUrl PUTs the raw file to the signed URL (no auth, no Content-Type)", async () => {
    fetchM.mockResolvedValue({ ok: true } as any);
    const file = new File([new Uint8Array([1,2,3])], "talk.m4a", { type:"audio/mp4" });
    await putToSignedUrl("https://gcs/put", file, fetchM);
    const [url, init] = fetchM.mock.calls[0];
    expect(url).toBe("https://gcs/put");
    expect(init.method).toBe("PUT");
    expect(init.headers.Authorization).toBeUndefined();     // GCS signed URL carries its own auth
    expect(init.headers["Content-Type"]).toBeUndefined();   // server minted WITHOUT content_type → omit here (no V4 header mismatch)
    expect(init.body).toBe(file);
  });

  it("startJob posts to {id}/start with auth", async () => {
    fetchM.mockResolvedValue({ ok: true, json: async () => ({ status:"transcribing" }) } as any);
    const out = await startJob({ baseUrl:"https://x", customerToken:"T", jobId:"J", fetchImpl: fetchM });
    expect(out.status).toBe("transcribing");
    expect(fetchM.mock.calls[0][0]).toBe("https://x/api/jobs/J/start");
    expect(fetchM.mock.calls[0][1].method).toBe("POST");
  });

  it("getJobStatus GETs with auth and returns parsed status", async () => {
    fetchM.mockResolvedValue({ ok: true, json: async () => ({ jobId: "abc", status: "done", progress: "done", detectedLang: "no", targets: ["en"], error: null }) } as any);
    const s = await getJobStatus({ baseUrl: "https://x", customerToken: "T", jobId: "abc", fetchImpl: fetchM });
    expect(s.status).toBe("done");
    expect(s.detectedLang).toBe("no");
    expect(fetchM.mock.calls[0][0]).toBe("https://x/api/jobs/abc");
  });

  it("fetchJobResultText returns text body", async () => {
    fetchM.mockResolvedValue({ ok: true, text: async () => "Hei verden." } as any);
    const t = await fetchJobResultText({ baseUrl: "https://x", customerToken: "T", jobId: "abc", name: "transcript.txt", fetchImpl: fetchM });
    expect(t).toBe("Hei verden.");
    expect(fetchM.mock.calls[0][0]).toBe("https://x/api/jobs/abc/transcript.txt");
  });
});
