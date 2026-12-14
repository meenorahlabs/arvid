// @vitest-environment jsdom
// An uploaded recording's meeting.json carries the stamp read when it was submitted: this computer, the signed-in
// owner, private and the app's version. It names no service: the transcript comes from the meeting server named in
// Settings. A link import (library material) reads and writes no stamp.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));

import { writeTextFile } from "@tauri-apps/plugin-fs";
import { useUploadJobs } from "@/modules/capture/hooks/useUploadJobs";
import type { UploadMeetingDetails } from "@/modules/capture/lib/uploadMeeting";
import type { StampSource } from "@/lib/meetingStamp";

const writeTextFileM = vi.mocked(writeTextFile);
const DEVICE = "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a";
const OLA: StampSource = {
  deviceId: DEVICE,
  owner: { kind: "google", id: "google:1047", email: "ola@fjordlys.example", company: "fjordlys.example" },
  madeWith: { transcript: { service: "google-vertex", model: "gemini-3.5-transcribe-live" } },
};
const details: UploadMeetingDetails = { title: "Kundemøte Fjordlys", participants: "", topic: "", startedAt: "2026-12-05T09:00:00.000Z", notes: "" };

function deps(readStamp: () => Promise<StampSource>) {
  return {
    pollMs: 5,
    now: () => new Date(2026, 11, 5, 10, 10),
    appVersion: "0.1.7",
    readStamp: vi.fn(readStamp),
    client: {
      createJob: vi.fn(async () => ({ jobId: "J", uploadUrl: "https://gcs/put" })),
      putToSignedUrl: vi.fn(async () => {}),
      startJob: vi.fn(async () => ({ status: "transcribing" })),
      getJobStatus: vi.fn(async () => ({ jobId: "J", status: "transcribing", progress: "", detectedLang: null, targets: ["en"], error: null })),
      fetchJobResultText: vi.fn(async () => "x"),
    },
    save: { saveUploadAudio: vi.fn(async () => {}), saveUploadResult: vi.fn(async () => {}) },
  };
}

const meetingJson = () => {
  const call = writeTextFileM.mock.calls.find((c) => String(c[0]).endsWith("meeting.json"));
  return call ? JSON.parse(String(call[1])) : null;
};

beforeEach(() => { writeTextFileM.mockClear(); });

describe("an upload's stamp", () => {
  it("is read once at submit and written with the meeting, with no service named", async () => {
    const d = deps(async () => OLA);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", d));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), ["en"], "auto", undefined, details); });
    expect(d.readStamp).toHaveBeenCalledTimes(1);
    expect(meetingJson()).toMatchObject({
      schemaVersion: 2, source: "file-upload", appVersion: "0.1.7",
      owner: OLA.owner, deviceId: DEVICE, visibility: "private",
    });
    expect("madeWith" in meetingJson()).toBe(false);
  });

  it("signed out or refused: still private, with what is known", async () => {
    const d = deps(async () => ({}));
    const { result } = renderHook(() => useUploadJobs("https://x", "T", d));
    await act(async () => { await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), ["en"], "auto", undefined, details); });
    const meta = meetingJson();
    expect([meta.visibility, meta.appVersion, "owner" in meta, "deviceId" in meta]).toEqual(["private", "0.1.7", false, false]);
  });

  it("a link import reads no stamp", async () => {
    const d = deps(async () => OLA);
    const { result } = renderHook(() => useUploadJobs("https://x", "T", d));
    await act(async () => {
      await result.current.submit(new File([new Uint8Array([1])], "talk.m4a"), ["en"], "auto", { source: "youtube", url: "https://video.example/v", videoId: "v" } as never);
    });
    expect(d.readStamp).not.toHaveBeenCalled();
    expect(meetingJson()).toBeNull();
  });
});
