// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import {
  uploadJobsReducer, isTerminal, loadJobs, saveJobs,
  UPLOAD_JOBS_LS_KEY, type UploadJob,
} from "@/modules/capture/lib/uploadJobs";

const mk = (over: Partial<UploadJob> = {}): UploadJob => ({
  id: "j1", filename: "a.m4a", folderName: "a_2026-06-25_1010",
  targets: ["en"], sourceLang: "auto", status: "received",
  progress: "", detectedLang: null, error: null, ...over,
});

describe("uploadJobsReducer", () => {
  it("add prepends a job", () => {
    const s = uploadJobsReducer([], { type: "add", job: mk() });
    expect(s).toHaveLength(1);
    expect(s[0].id).toBe("j1");
  });
  it("update merges fields by id", () => {
    const s0 = [mk()];
    const s1 = uploadJobsReducer(s0, { type: "update", id: "j1", fields: { status: "done", detectedLang: "no" } });
    expect(s1[0].status).toBe("done");
    expect(s1[0].detectedLang).toBe("no");
    expect(s0[0].status).toBe("received");  // no mutation
  });
  it("update ignores unknown id", () => {
    const s = uploadJobsReducer([mk()], { type: "update", id: "nope", fields: { status: "done" } });
    expect(s[0].status).toBe("received");
  });
  it("an ifLive update does not change an already-terminal (failed) row", () => {
    const s0 = [mk({ id: "j1", status: "failed", reason: "interrupted", error: "boom" })];
    const s1 = uploadJobsReducer(s0, {
      type: "update", id: "j1", ifLive: true,
      fields: { status: "transcribing", error: null, reason: undefined },
    });
    expect(s1[0]).toMatchObject({ status: "failed", reason: "interrupted", error: "boom" });
  });
  it("an ifLive update DOES change a non-terminal (transcribing) row", () => {
    const s0 = [mk({ id: "j1", status: "transcribing" })];
    const s1 = uploadJobsReducer(s0, {
      type: "update", id: "j1", ifLive: true, fields: { status: "saving" },
    });
    expect(s1[0].status).toBe("saving");
  });
  it("a plain (non-ifLive) update still changes a failed row", () => {
    const s0 = [mk({ id: "j1", status: "failed" })];
    const s1 = uploadJobsReducer(s0, { type: "update", id: "j1", fields: { status: "transcribing" } });
    expect(s1[0].status).toBe("transcribing");
  });
  it("load replaces state", () => {
    const s = uploadJobsReducer([mk()], { type: "load", jobs: [mk({ id: "x" })] });
    expect(s.map(j => j.id)).toEqual(["x"]);
  });
});

describe("isTerminal", () => {
  it("done and failed are terminal", () => {
    expect(isTerminal(mk({ status: "done" }))).toBe(true);
    expect(isTerminal(mk({ status: "failed" }))).toBe(true);
    expect(isTerminal(mk({ status: "transcribing" }))).toBe(false);
  });
  it("isTerminal stays done|failed; uploading/starting are non-terminal", () => {
    expect(isTerminal(mk({ status:"uploading" }))).toBe(false);
    expect(isTerminal(mk({ status:"starting" }))).toBe(false);
    expect(isTerminal(mk({ status:"done" }))).toBe(true);
  });
});

describe("persistence", () => {
  beforeEach(() => localStorage.clear());
  it("saveJobs then loadJobs round-trips", () => {
    saveJobs([mk({ id: "p" })]);
    expect(localStorage.getItem(UPLOAD_JOBS_LS_KEY)).toContain("p");
    expect(loadJobs().map(j => j.id)).toEqual(["p"]);
  });
  it("loadJobs returns [] when empty or corrupt", () => {
    expect(loadJobs()).toEqual([]);
    localStorage.setItem(UPLOAD_JOBS_LS_KEY, "not json");
    expect(loadJobs()).toEqual([]);
  });
});

describe("loadJobs — interrupted uploads (MEE-207)", () => {
  beforeEach(() => localStorage.clear());
  it("marks a job persisted mid-upload as failed/interrupted: the File is gone, nothing can resume it", () => {
    localStorage.setItem(UPLOAD_JOBS_LS_KEY, JSON.stringify([
      mk({ id: "a", status: "uploading", progress: "uploading" }),
      mk({ id: "b", status: "transcribing", progress: "transcribing" }),
      mk({ id: "c", status: "done", progress: "done" }),
    ]));
    const jobs = loadJobs();
    expect(jobs.find(j => j.id === "a")).toMatchObject({ status: "failed", progress: "failed", reason: "interrupted" });
    expect(jobs.find(j => j.id === "b")?.status).toBe("transcribing");
    expect(jobs.find(j => j.id === "c")?.status).toBe("done");
  });
});
