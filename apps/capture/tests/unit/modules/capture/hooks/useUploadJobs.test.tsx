// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));
import { writeTextFile, rename } from "@tauri-apps/plugin-fs";
import { useUploadJobs } from "@/modules/capture/hooks/useUploadJobs";
import type { ImportProvenance } from "@/modules/capture/hooks/useUploadJobs";
import type { UploadMeetingDetails } from "@/modules/capture/lib/uploadMeeting";
import type { UploadJob } from "@/modules/capture/lib/uploadJobs";
import { EVENTS_DIR } from "@/modules/capture/storage";

const writeTextFileM = vi.mocked(writeTextFile);
const renameM = vi.mocked(rename);
const flush = () => new Promise(r => setTimeout(r, 0));
beforeEach(() => { localStorage.clear(); writeTextFileM.mockClear(); renameM.mockClear(); });

function fakeDeps(statusScript: string[]) {
  let i = 0;
  return {
    pollMs: 5,
    now: () => new Date(2026, 5, 25, 10, 10),
    client: {
      createJob: vi.fn(async () => ({ jobId: "J", uploadUrl: "https://gcs/put" })),
      putToSignedUrl: vi.fn(async () => {}),
      startJob: vi.fn(async () => ({ status: "transcribing" })),
      getJobStatus: vi.fn(async () => ({
        jobId: "J", status: statusScript[Math.min(i++, statusScript.length - 1)],
        progress: "", detectedLang: "no", targets: ["en"], error: null,
      })),
      fetchJobResultText: vi.fn(async (o: any) =>
        o.name === "transcript.txt" ? "Hei verden."
          : o.name.startsWith("translated_") ? "Hello world."
            : "Hello summary."),
    },
    save: { saveUploadAudio: vi.fn(async () => {}), saveUploadResult: vi.fn(async () => {}) },
  };
}

const meeting: UploadMeetingDetails = {
  title: "Talk", participants: "", topic: "", startedAt: new Date(2026, 5, 25, 10, 0).toISOString(), notes: "n",
};

describe("useUploadJobs", () => {
  it("submit creates, uploads, starts, and adds a job", async () => {
    const deps = {
      pollMs: 5, now: () => new Date(2026, 5, 25, 10, 10),
      client: {
        createJob: vi.fn(async () => ({ jobId: "J", uploadUrl: "https://gcs/put" })),
        putToSignedUrl: vi.fn(async () => {}),
        startJob: vi.fn(async () => ({ status: "transcribing" })),
        getJobStatus: vi.fn(async () => ({ jobId: "J", status: "transcribing", progress: "", detectedLang: null, targets: ["en"], error: null })),
        fetchJobResultText: vi.fn(async () => "x"),
      },
      save: { saveUploadAudio: vi.fn(async () => {}), saveUploadResult: vi.fn(async () => {}) },
    };
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    await act(async () => { await result.current.submit(file, ["en"], "auto"); });
    expect(deps.save.saveUploadAudio).toHaveBeenCalledWith("talk_2026-06-25_101000", file);
    expect(deps.client.createJob).toHaveBeenCalledOnce();
    expect(deps.client.putToSignedUrl).toHaveBeenCalledWith("https://gcs/put", file);
    expect(deps.client.startJob).toHaveBeenCalledWith({ baseUrl: "https://x", customerToken: "T", jobId: "J" });
    expect(result.current.jobs[0]).toMatchObject({ id: "J", filename: "talk.m4a", folderName: "talk_2026-06-25_101000" });
  });

  it("polls to done, then saves the result", async () => {
    const deps = fakeDeps(["transcribing", "done"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    await act(async () => { await result.current.submit(file, ["en"], "auto"); });
    await waitFor(() => expect(result.current.jobs[0].status).toBe("done"), { timeout: 1000 });
    expect(deps.save.saveUploadResult).toHaveBeenCalledWith(
      "talk_2026-06-25_101000",
      { transcript: "Hei verden.", translations: { en: "Hello world." }, summaries: { en: "Hello summary." } });
  });

  it("loads persisted jobs on mount", async () => {
    localStorage.setItem("arvid-capture.uploadJobs", JSON.stringify([{ id: "old", filename: "x.m4a", folderName: "f", targets: ["en"], sourceLang: "auto", status: "done", progress: "", detectedLang: "no", error: null }]));
    const deps = fakeDeps(["done"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await flush();
    expect(result.current.jobs.map(j => j.id)).toContain("old");
  });

  it("submit WITH provenance writes import.json into the job folder and stamps the job", async () => {
    const deps = fakeDeps(["transcribing"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    const provenance: ImportProvenance = {
      source: "arvid-batch", url: "https://youtu.be/x", videoId: "abc123",
      title: "My Talk", captionLang: null,
    };
    await act(async () => { await result.current.submit(file, ["en"], "auto", provenance); });

    expect(writeTextFileM).toHaveBeenCalledTimes(1);
    const [path, content, opts] = writeTextFileM.mock.calls[0];
    expect(path).toBe(`${EVENTS_DIR}/talk_2026-06-25_101000/import.json`);
    expect(opts).toMatchObject({ baseDir: 1 });
    const written = JSON.parse(content as string);
    expect(written).toMatchObject({
      schemaVersion: 2, source: "arvid-batch", url: "https://youtu.be/x",
      videoId: "abc123", title: "My Talk", captionLang: null,
      durationS: null, channel: null, uploadDate: null, description: null,
    });
    expect(typeof written.importedAt).toBe("string");

    expect(result.current.jobs[0]).toMatchObject({
      source: "arvid-batch", url: "https://youtu.be/x", videoId: "abc123",
    });
  });

  it("submit WITH provenance carrying probe metadata writes it straight through", async () => {
    const deps = fakeDeps(["transcribing"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    const provenance: ImportProvenance = {
      source: "arvid-batch", url: "https://youtu.be/x", videoId: "abc123",
      title: "My Talk", captionLang: null,
      durationS: 600, channel: "Some Channel", uploadDate: "20240115",
      description: "A short description.",
    };
    await act(async () => { await result.current.submit(file, ["en"], "auto", provenance); });

    const written = JSON.parse(writeTextFileM.mock.calls[0][1] as string);
    expect(written).toMatchObject({
      durationS: 600, channel: "Some Channel", uploadDate: "20240115",
      description: "A short description.",
    });
  });

  it("submit WITH file-upload provenance writes null url/videoId", async () => {
    const deps = fakeDeps(["transcribing"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    const provenance: ImportProvenance = {
      source: "file-upload", url: null, videoId: null, title: "talk", captionLang: null,
    };
    await act(async () => { await result.current.submit(file, ["en"], "auto", provenance); });

    const written = JSON.parse(writeTextFileM.mock.calls[0][1] as string);
    expect(written).toMatchObject({
      schemaVersion: 2, source: "file-upload", url: null, videoId: null, title: "talk",
    });
  });

  it("submit WITHOUT provenance writes no import.json", async () => {
    const deps = fakeDeps(["transcribing"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    await act(async () => { await result.current.submit(file, ["en"], "auto"); });

    expect(writeTextFileM).not.toHaveBeenCalled();
    expect(result.current.jobs[0].source).toBeUndefined();
    expect(result.current.jobs[0].url).toBeUndefined();
  });

  // ── MEE-146: Upload-tab submits carry meeting details and file as MEETINGS ──

  const meetingDetails: UploadMeetingDetails = {
    title: "Sales sync with Globex", participants: "Kari Nordmann", topic: "IPN",
    startedAt: "2026-08-17T13:38:00.000Z",
    notes: "Acme spelled correctly.",
  };

  it("submit WITH meeting details writes meeting.json — and no import.json — into the job folder", async () => {
    const deps = fakeDeps(["transcribing"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    await act(async () => { await result.current.submit(file, ["en"], "auto", undefined, meetingDetails); });

    const paths = writeTextFileM.mock.calls.map(c => c[0] as string);
    expect(paths).toContain(`${EVENTS_DIR}/talk_2026-06-25_101000/meeting.json`);
    expect(paths.some(p => p.endsWith("import.json"))).toBe(false);

    const call = writeTextFileM.mock.calls.find(c => (c[0] as string).endsWith("meeting.json"))!;
    expect(call[2]).toMatchObject({ baseDir: 1 });
    expect(JSON.parse(call[1] as string)).toMatchObject({
      schemaVersion: 2, name: "Sales sync with Globex", participants: "Kari Nordmann",
      topic: "IPN", startedAt: "2026-08-17T13:38:00.000Z", source: "file-upload",
    });
    expect(result.current.jobs[0]).toMatchObject({ source: "file-upload", syncKind: "meeting" });
  });

  it("submit WITH meeting details writes notes.txt at submit, tmp-then-rename, in serializeNotes format", async () => {
    const deps = fakeDeps(["transcribing"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    await act(async () => { await result.current.submit(file, ["en"], "auto", undefined, meetingDetails); });

    const notesCall = writeTextFileM.mock.calls.find(c =>
      (c[0] as string) === `${EVENTS_DIR}/talk_2026-06-25_101000/notes.txt.tmp`)!;
    expect(notesCall).toBeDefined();
    expect(notesCall[1]).toBe("[10:10:00] Acme spelled correctly.\n"); // stamped with deps.now
    expect(renameM).toHaveBeenCalledWith(
      `${EVENTS_DIR}/talk_2026-06-25_101000/notes.txt.tmp`,
      `${EVENTS_DIR}/talk_2026-06-25_101000/notes.txt`,
      { oldPathBaseDir: 1, newPathBaseDir: 1 },
    );
    // Written only AFTER the server accepted the job (MEE-207): a refused
    // create leaves nothing on disk. Still at submit — long before the first sync.
    const notesIdx = writeTextFileM.mock.calls.findIndex(c => (c[0] as string).endsWith("notes.txt.tmp"));
    expect(writeTextFileM.mock.invocationCallOrder[notesIdx])
      .toBeGreaterThan(deps.client.createJob.mock.invocationCallOrder[0]);
  });

  it("never-empty guard: blank notes write meeting.json only — no notes.txt, no rename", async () => {
    const deps = fakeDeps(["transcribing"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    await act(async () => {
      await result.current.submit(file, ["en"], "auto", undefined, { ...meetingDetails, notes: "  \n " });
    });
    expect(writeTextFileM.mock.calls.map(c => c[0])).toEqual(
      [`${EVENTS_DIR}/talk_2026-06-25_101000/meeting.json`]);
    expect(renameM).not.toHaveBeenCalled();
  });

  it("a blank typed title falls back to the filename in meeting.json; a typed one wins", async () => {
    const deps = fakeDeps(["transcribing"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "recording_042.mp3");
    await act(async () => {
      await result.current.submit(file, [], "auto", undefined, { ...meetingDetails, title: "  " });
    });
    const first = writeTextFileM.mock.calls.find(c => (c[0] as string).endsWith("meeting.json"))!;
    expect(JSON.parse(first[1] as string).name).toBe("recording_042");

    writeTextFileM.mockClear();
    await act(async () => {
      await result.current.submit(file, [], "auto", undefined, { ...meetingDetails, title: "Real title" });
    });
    const second = writeTextFileM.mock.calls.find(c => (c[0] as string).endsWith("meeting.json"))!;
    expect(JSON.parse(second[1] as string).name).toBe("Real title");
  });

  it("finishDone fires onImportComplete with kind \"meeting\" for a meeting-details job", async () => {
    const deps = fakeDeps(["transcribing", "done"]);
    const onImportComplete = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onImportComplete }));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    await act(async () => { await result.current.submit(file, ["en"], "auto", undefined, meetingDetails); });
    await waitFor(() => expect(result.current.jobs[0].status).toBe("done"), { timeout: 1000 });

    expect(onImportComplete).toHaveBeenCalledTimes(1);
    expect(onImportComplete).toHaveBeenCalledWith("talk_2026-06-25_101000", "meeting");
  });

  it("finishDone falls back to kind \"library\" for a legacy persisted job with source but no syncKind", async () => {
    // Jobs persisted before syncKind existed all wrote import.json — the
    // completion sync must match the manifest actually on disk.
    localStorage.setItem("arvid-capture.uploadJobs", JSON.stringify([{
      id: "J", filename: "x.m4a", folderName: "f", targets: [], sourceLang: "auto",
      status: "transcribing", progress: "", detectedLang: null, error: null,
      source: "file-upload",
    }]));
    const deps = fakeDeps(["done"]);
    const onImportComplete = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onImportComplete }));
    await waitFor(() => expect(result.current.jobs[0].status).toBe("done"), { timeout: 1000 });
    expect(onImportComplete).toHaveBeenCalledWith("f", "library");
  });

  it("finishDone fires onImportComplete with the bare folder name for a provenance-carrying job, after writes", async () => {
    const deps = fakeDeps(["transcribing", "done"]);
    const onImportComplete = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onImportComplete }));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    const provenance: ImportProvenance = {
      source: "arvid-batch", url: "https://youtu.be/x", videoId: "abc123",
      title: "My Talk", captionLang: null,
    };
    await act(async () => { await result.current.submit(file, ["en"], "auto", provenance); });
    await waitFor(() => expect(result.current.jobs[0].status).toBe("done"), { timeout: 1000 });

    expect(onImportComplete).toHaveBeenCalledTimes(1);
    expect(onImportComplete).toHaveBeenCalledWith("talk_2026-06-25_101000", "library");
    // Fired after the writes, not before.
    const saveOrder = deps.save.saveUploadResult.mock.invocationCallOrder[0];
    const fireOrder = onImportComplete.mock.invocationCallOrder[0];
    expect(fireOrder).toBeGreaterThan(saveOrder);
  });

  it("finishDone does NOT fire onImportComplete for a job without provenance", async () => {
    const deps = fakeDeps(["transcribing", "done"]);
    const onImportComplete = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onImportComplete }));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    await act(async () => { await result.current.submit(file, ["en"], "auto"); }); // no provenance
    await waitFor(() => expect(result.current.jobs[0].status).toBe("done"), { timeout: 1000 });

    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it("finishDone does NOT fire onImportComplete when saving the result fails", async () => {
    const deps = fakeDeps(["transcribing", "done"]);
    deps.save.saveUploadResult = vi.fn(async () => { throw new Error("disk full"); });
    const onImportComplete = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onImportComplete }));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    const provenance: ImportProvenance = {
      source: "arvid-batch", url: "https://youtu.be/x", videoId: "abc123",
      title: "My Talk", captionLang: null,
    };
    await act(async () => { await result.current.submit(file, ["en"], "auto", provenance); });
    await waitFor(() => expect(result.current.jobs[0].error).toBe("Error: disk full"), { timeout: 1000 });

    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it("appendJob adds a synthetic (born-terminal) job straight into state, without calling the client", async () => {
    const deps = fakeDeps(["done"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const job: UploadJob = {
      id: "import-vid1-123", filename: "My Talk", folderName: "my-talk_2026-06-25_1010",
      targets: [], sourceLang: "auto", status: "done", progress: "done",
      detectedLang: "en", error: null,
      source: "youtube-captions", url: "https://youtu.be/vid1", videoId: "vid1", captionLang: "en",
    };
    act(() => { result.current.appendJob(job); });

    expect(result.current.jobs[0]).toEqual(job);
    expect(deps.client.createJob).not.toHaveBeenCalled();
    expect(deps.save.saveUploadAudio).not.toHaveBeenCalled();
  });

  it("a failed create shows a failed row and writes NOTHING to disk (MEE-207)", async () => {
    const deps = fakeDeps(["transcribing"]);
    deps.client.createJob = vi.fn(async () => { throw new Error("create job failed (503) down"); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    const file = new File([new Uint8Array([1])], "talk.m4a");
    let saved: boolean | undefined;
    await act(async () => { saved = await result.current.submit(file, [], "auto", undefined, meeting); });
    expect(saved).toBe(false);
    expect(result.current.jobs).toHaveLength(1);
    expect(result.current.jobs[0]).toMatchObject({ status: "failed", folderName: "talk_2026-06-25_101000" });
    expect(result.current.jobs[0].error).toContain("503");
    expect(deps.save.saveUploadAudio).not.toHaveBeenCalled();
    expect(writeTextFileM).not.toHaveBeenCalled();
  });

  it("a create refused for the token is reason=unauthorized", async () => {
    const deps = fakeDeps(["transcribing"]);
    deps.client.createJob = vi.fn(async () => { throw new Error("create job failed (401) no"); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    expect(result.current.jobs[0]).toMatchObject({ status: "failed", reason: "unauthorized" });
  });

  it("a failed PUT fails the row but reports the details saved (true)", async () => {
    const deps = fakeDeps(["transcribing"]);
    deps.client.putToSignedUrl = vi.fn(async () => { throw new Error("upload to GCS failed (500)"); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    let saved: boolean | undefined;
    await act(async () => { saved = await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto", undefined, meeting); });
    expect(saved).toBe(true);
    expect(result.current.jobs[0]).toMatchObject({ id: "J", status: "failed" });
    expect(deps.client.startJob).not.toHaveBeenCalled();
  });

  it("a PUT refused 403 is NOT named unauthorized — a signed URL expiring is not a token problem", async () => {
    const deps = fakeDeps(["transcribing"]);
    deps.client.putToSignedUrl = vi.fn(async () => { throw new Error("upload to GCS failed (403)"); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto", undefined, meeting); });
    expect(result.current.jobs[0]).toMatchObject({ status: "failed" });
    expect(result.current.jobs[0].reason).toBeUndefined();
  });

  it("a /start answering 'failed' leaves the row non-terminal so the poll can fetch the server's reason", async () => {
    const deps = fakeDeps(["failed"]);
    deps.client.startJob = vi.fn(async () => ({ status: "failed" }));
    deps.client.getJobStatus = vi.fn(async () => ({
      jobId: "J", status: "failed", progress: "", detectedLang: null, targets: [], error: "ffmpeg failed: Invalid data",
    }));
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ status: "failed", error: "ffmpeg failed: Invalid data" }), { timeout: 1000 });
  });

  it("a /start that times out does not fail the row — the poll decides", async () => {
    const deps = fakeDeps(["transcribing"]);
    deps.client.startJob = vi.fn(async () => { throw new Error("aborted"); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    expect(result.current.jobs[0].status).not.toBe("failed");
    await waitFor(() => expect(result.current.jobs[0].status).toBe("transcribing"), { timeout: 1000 });
  });

  it("a /start refused 404 fails the row reason=unknown-job", async () => {
    // getJobStatus also answers "failed" so a poll tick racing the assertion
    // (real 5ms timers) can't overwrite the row with a non-terminal status.
    const deps = fakeDeps(["failed"]);
    deps.client.startJob = vi.fn(async () => { throw new Error("start job failed (404)"); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    expect(result.current.jobs[0]).toMatchObject({ status: "failed", reason: "unknown-job" });
  });

  it.each([401, 403])("a /start refused %i fails the row reason=unauthorized", async (code) => {
    const deps = fakeDeps(["failed"]);
    deps.client.startJob = vi.fn(async () => { throw new Error(`start job failed (${code})`); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    expect(result.current.jobs[0]).toMatchObject({ status: "failed", reason: "unauthorized" });
  });

  it("a failed local save fails the row and resolves false; PUT is never attempted", async () => {
    const deps = fakeDeps(["transcribing"]);
    deps.save.saveUploadAudio = vi.fn(async () => { throw new Error("disk full"); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    let saved: boolean | undefined;
    await act(async () => { saved = await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    expect(saved).toBe(false);
    expect(result.current.jobs[0]).toMatchObject({ status: "failed" });
    expect(deps.client.putToSignedUrl).not.toHaveBeenCalled();
  });

  it("traces each step with the job id and never the filename, folder or URL", async () => {
    const deps = fakeDeps(["transcribing"]);
    const onTrace = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onTrace }));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "secret-name.m4a"), [], "auto"); });
    const steps = onTrace.mock.calls.map(c => (c[1] as { step: string }).step);
    expect(steps).toEqual(expect.arrayContaining(["submit", "create", "put", "start"]));
    const dump = JSON.stringify(onTrace.mock.calls);
    expect(dump).not.toContain("secret-name");
    expect(dump).not.toContain("https://");
    expect(dump).not.toContain('"T"');
  });

  it("traces what became of the audio copy once the result is saved (a reason or a count, no names)", async () => {
    const deps = fakeDeps(["transcribing", "done"]);
    deps.save.saveUploadResult = vi.fn(async () => ({ at: "kept", why: "no-transcript" })) as never;
    const onTrace = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onTrace }));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "m.m4a"), [], "auto"); });
    await waitFor(() => expect(result.current.jobs[0].status).toBe("done"), { timeout: 1000 });
    const line = onTrace.mock.calls.map(c => c[1] as Record<string, unknown>).find(d => d.step === "voice_files");
    expect(line).toMatchObject({ at: "kept", why: "no-transcript" });
  });

  it("a failure trace never carries the error's own text, even when it leaks a body", async () => {
    const deps = fakeDeps(["transcribing"]);
    deps.client.createJob = vi.fn(async () => { throw new Error("create job failed (503) secret-body"); });
    const onTrace = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onTrace }));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    const dump = JSON.stringify(onTrace.mock.calls);
    expect(dump).not.toContain("secret-body");
    expect(dump).toContain('"httpStatus":503');
  });

  // ── Task 4: poll — final vs transient errors, done only after save, no stacked ticks ──

  it("a transcript fetch that fails is retried — the row reaches done only once the transcript is saved", async () => {
    const deps = fakeDeps(["transcribing", "done"]);
    let calls = 0;
    deps.client.fetchJobResultText = vi.fn(async (o: any) => {
      if (o.name === "transcript.txt" && calls++ === 0) throw new Error("aborted");
      return "Hei verden.";
    });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    await waitFor(() => expect(result.current.jobs[0].status).toBe("done"), { timeout: 1000 });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(deps.save.saveUploadResult).toHaveBeenCalledOnce();
  });

  it("a job the server calls done but whose transcript is gone fails with reason=result-missing", async () => {
    const deps = fakeDeps(["done"]);
    deps.client.fetchJobResultText = vi.fn(async () => { throw new Error("result transcript.txt failed (404)"); });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ status: "failed", reason: "result-missing" }), { timeout: 1000 });
  });

  it("a status 401 ends the job (unauthorized); a 404 ends it (unknown-job) — neither polls forever", async () => {
    for (const [code, reason] of [[401, "unauthorized"], [404, "unknown-job"]] as const) {
      localStorage.clear();
      const deps = fakeDeps(["transcribing"]);
      deps.client.getJobStatus = vi.fn(async () => { throw new Error(`job status failed (${code})`); });
      const { result, unmount } = renderHook(() => useUploadJobs("https://x", "T", deps));
      await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
      await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ status: "failed", reason }), { timeout: 1000 });
      const n = (deps.client.getJobStatus as ReturnType<typeof vi.fn>).mock.calls.length;
      await new Promise(r => setTimeout(r, 30));
      expect((deps.client.getJobStatus as ReturnType<typeof vi.fn>).mock.calls.length).toBe(n);
      unmount();
    }
  });

  it("a status timeout or 5xx is transient — the job keeps polling and recovers", async () => {
    const deps = fakeDeps(["transcribing"]);
    // start answers "received", so "transcribing" can ONLY come from a poll
    // that got past the two errors
    deps.client.startJob = vi.fn(async () => ({ status: "received" }));
    let n = 0;
    deps.client.getJobStatus = vi.fn(async () => {
      if (n++ < 2) throw new Error(n === 1 ? "aborted" : "job status failed (502)");
      return { jobId: "J", status: "transcribing", progress: "transcribing", detectedLang: null, targets: [], error: null };
    });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    await waitFor(() => expect(n).toBeGreaterThanOrEqual(3), { timeout: 1000 });
    expect(result.current.jobs[0].status).toBe("transcribing");
  });

  it("a job still uploading is never polled — the PUT is the client's own phase", async () => {
    const deps = fakeDeps(["uploading"]);
    let releasePut!: () => void;
    deps.client.putToSignedUrl = vi.fn(() => new Promise<void>(r => { releasePut = r; }));
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    let p!: Promise<boolean>;
    act(() => { p = result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ id: "J", status: "uploading" }));
    await new Promise(r => setTimeout(r, 30));
    expect(deps.client.getJobStatus).not.toHaveBeenCalled();
    expect(result.current.jobs[0].status).toBe("uploading");
    await act(async () => { releasePut(); await p; });
  });

  it("a restored 'starting' job the server still calls 'uploading' fails with reason=not-started", async () => {
    localStorage.setItem("arvid-capture.uploadJobs", JSON.stringify([{
      id: "J", filename: "talk.m4a", folderName: "f", targets: [], sourceLang: "auto",
      status: "starting", progress: "starting", detectedLang: null, error: null,
    }]));
    const deps = fakeDeps(["uploading"]);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ status: "failed", reason: "not-started" }), { timeout: 1000 });
  });

  it("a slow status call does not stack ticks", async () => {
    const deps = fakeDeps(["transcribing"]);
    let inFlight = 0, maxInFlight = 0;
    deps.client.getJobStatus = vi.fn(async () => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 40));   // 8× pollMs
      inFlight--;
      return { jobId: "J", status: "transcribing", progress: "", detectedLang: null, targets: [], error: null };
    });
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), [], "auto"); });
    await new Promise(r => setTimeout(r, 150));
    expect(maxInFlight).toBe(1);
  });

  // Exercises the post-await re-check through a synthetic duplicate id; the reducer's ifLive is the real backstop.
  it("the re-check reads the row after the await (synthetic duplicate id)", async () => {
    localStorage.setItem("arvid-capture.uploadJobs", JSON.stringify([{
      id: "J", filename: "talk.m4a", folderName: "f", targets: [], sourceLang: "auto",
      status: "starting", progress: "starting", detectedLang: null, error: null,
    }]));
    const deps = fakeDeps(["transcribing"]);
    let releaseStatus!: () => void;
    deps.client.getJobStatus = vi.fn(() => new Promise(resolve => {
      releaseStatus = () => resolve({
        jobId: "J", status: "transcribing", progress: "transcribing",
        detectedLang: null, targets: [], error: null,
      });
    }));
    const { result } = renderHook(() => useUploadJobs("https://x", "T", deps));
    // let the poll pick the restored row up — its getJobStatus call is now
    // in flight and will not resolve until releaseStatus() is called
    await waitFor(() => expect(deps.client.getJobStatus).toHaveBeenCalled());

    // fail the SAME job id through a path independent of that in-flight call
    // (appendJob is a synchronous state write, not a network round trip) —
    // this is the "row failed while a status call was already in flight" race
    act(() => { result.current.appendJob({
      id: "J", filename: "talk.m4a", folderName: "f", targets: [], sourceLang: "auto",
      status: "failed", progress: "failed", detectedLang: null, error: "boom", reason: "unknown-job",
    }); });
    expect(result.current.jobs[0]).toMatchObject({ status: "failed" });

    // now the stale response arrives
    await act(async () => { releaseStatus(); await flush(); });
    expect(result.current.jobs[0]).toMatchObject({ status: "failed" });
  });

  it("a getJobStatus rejection that resolves after the row already failed does not overwrite it (catch-branch race guard)", async () => {
    localStorage.setItem("arvid-capture.uploadJobs", JSON.stringify([{
      id: "J", filename: "talk.m4a", folderName: "f", targets: [], sourceLang: "auto",
      status: "starting", progress: "starting", detectedLang: null, error: null,
    }]));
    const deps = fakeDeps(["transcribing"]);
    let rejectStatus!: (e: unknown) => void;
    deps.client.getJobStatus = vi.fn(() => new Promise((_resolve, reject) => { rejectStatus = reject; }));
    const onTrace = vi.fn();
    const { result } = renderHook(() => useUploadJobs("https://x", "T", { ...deps, onTrace }));
    // let the poll pick the restored row up — its getJobStatus call is now
    // in flight and will not settle until rejectStatus() is called
    await waitFor(() => expect(deps.client.getJobStatus).toHaveBeenCalled());

    // fail the SAME job id — with a client-named reason/error — through a
    // path independent of that in-flight call, before it rejects
    act(() => { result.current.appendJob({
      id: "J", filename: "talk.m4a", folderName: "f", targets: [], sourceLang: "auto",
      status: "failed", progress: "failed", detectedLang: null, error: "boom", reason: "interrupted",
    }); });
    expect(result.current.jobs[0]).toMatchObject({ status: "failed", reason: "interrupted", error: "boom" });

    // the stale request now rejects — a real 404, which unguarded would
    // call fail(..., "unknown-job") and stomp the row above
    await act(async () => { rejectStatus(new Error("job status failed (404)")); await flush(); });
    expect(result.current.jobs[0]).toMatchObject({ status: "failed", reason: "interrupted", error: "boom" });
    const steps = onTrace.mock.calls.map(c => (c[1] as { step: string }).step);
    expect(steps).not.toContain("status");
  });
});
