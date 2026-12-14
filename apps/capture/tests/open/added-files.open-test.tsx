// @vitest-environment jsdom
// Added files in the open build's own wiring: Capture's Activity holds the module, the real disk calls, the Rust
// command's name and arguments, the index told twice and the company storage once, and a session that stays idle. The
// Tauri plugins are the fakes of openTauri. Run only by vitest.open.config.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { renderInShell, stubShell } from "../helpers/renderInShell";
import { noMicrophone, tauri } from "../helpers/openTauri";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("../helpers/openTauri")).fs);
vi.mock("@tauri-apps/api/path", async () => (await import("../helpers/openTauri")).path);
vi.mock("@tauri-apps/plugin-opener", async () => (await import("../helpers/openTauri")).opener);
vi.mock("@tauri-apps/plugin-http", async () => (await import("../helpers/openTauri")).http);
vi.mock("@tauri-apps/api/event", async () => (await import("../helpers/openTauri")).event);
vi.mock("@tauri-apps/api/core", async () => (await import("../helpers/openTauri")).core);

import { CaptureSession } from "@/modules/capture/activity/CaptureSession";
import { useCaptureSession } from "@/modules/capture/activity/useCaptureSession";
import { useAddedFiles } from "@/modules/capture/activity/pipelineSeam";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  noMicrophone();
  tauri.reset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); });

describe("added files in Capture's Activity (open build)", () => {
  it("a file goes the whole way through the real calls, and the session stays idle", async () => {
    const complete: string[] = [];
    const busy: boolean[] = [];
    const shell = stubShell({ appVersion: "0.2.0", reportStatus: (s) => { busy.push(s.busy); } });
    shell.meeting.subscribeFolderComplete((f) => complete.push(f));
    let session: ReturnType<typeof useCaptureSession> | null = null;
    const Probe = () => { session = useCaptureSession(); return null; };
    renderInShell(<CaptureSession><Probe /></CaptureSession>, { shell });
    const files = session!.addedFiles!;
    let folder = "";
    await act(async () => {
      void files.add({
        sound: new File([new Uint8Array([5, 6, 7, 8])], "Memo.m4a"), name: "Kickoff", startedAt: new Date(2026, 10, 12, 13, 5, 0), seconds: 60,
        participants: "", topic: "", references: "", language: "no", notes: "", photos: [],
      }).then((r) => { if (r.ok) folder = r.folder; });
      for (let i = 0; i < 400 && files.state(folder)?.at !== "done"; i += 1) await vi.advanceTimersByTimeAsync(100);
    });
    expect(files.state(folder)).toEqual({ at: "done", summary: true });
    expect(folder).toBe("kickoff_2026-11-12_130500");
    expect(tauri.docs.text(folder, "transcript.txt")).toContain("[13:05:00] Vi begynner med budsjettet.\n");
    expect(tauri.docs.json(folder)).toMatchObject({ recordedBy: "arvid-open", appVersion: "0.2.0" });
    expect([tauri.bad, tauri.platform.refused]).toEqual([[], []]);
    const put = tauri.calls("added_sound_put");
    expect(put.map((a) => Object.keys(a as object).sort())).toEqual([["bytes", "folder", "headers", "limitS", "onSent", "url"]]);
    expect(put[0]).toMatchObject({ folder, bytes: 4, limitS: 3000 });
    expect(tauri.calls("added_sounds_clear")).toEqual([undefined, undefined]);
    expect(tauri.docs.inMeeting(folder)).not.toContain("audio_source.m4a");
    expect(complete).toEqual([folder, folder]);
    expect(tauri.calls("storage_sync_folder")).toEqual([{ folder }]);
    expect(busy.every((b) => b === false)).toBe(true);
    expect(session!.state).toBe("disconnected");
  });

  it("a live meeting that starts or ends is told to everyone who follows the added files", () => {
    const args = { appVersion: "0.2.0", onTrace: () => {}, changed: () => {} };
    const { result, rerender } = renderHook(({ recording }) => useAddedFiles({ ...args, recording }), { initialProps: { recording: false } });
    const heard: boolean[] = [];
    result.current!.subscribe(() => heard.push(result.current!.recording()));
    rerender({ recording: true });
    rerender({ recording: false });
    expect(heard).toEqual([true, false]);
  });
});
