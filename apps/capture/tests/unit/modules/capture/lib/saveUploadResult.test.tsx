// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
import { invoke } from "@tauri-apps/api/core";
import { mkdir, writeTextFile, writeFile } from "@tauri-apps/plugin-fs";
import { saveUploadAudio, saveUploadResult } from "@/modules/capture/lib/saveUploadResult";
import { EVENTS_DIR } from "@/modules/capture/storage";

const mkdirM = vi.mocked(mkdir);
const wTextM = vi.mocked(writeTextFile);
const wFileM = vi.mocked(writeFile);
beforeEach(() => { vi.mocked(invoke).mockClear(); mkdirM.mockClear(); wTextM.mockClear(); wFileM.mockClear(); });

describe("saveUploadAudio", () => {
  it("mkdirs the folder and writes audio_source.<ext>", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "talk.m4a");
    await saveUploadAudio("talk_2026-06-25_1010", file);
    expect(mkdirM).toHaveBeenCalledTimes(1);
    expect(wFileM).toHaveBeenCalledTimes(1);
    const [path, bytes, opts] = wFileM.mock.calls[0];
    expect(path).toBe(`${EVENTS_DIR}/talk_2026-06-25_1010/audio_source.m4a`);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(opts).toMatchObject({ baseDir: 1 });
  });

  it("lowercases the audio extension — the sync whitelist is lowercase-only (MEE-207 review)", async () => {
    await saveUploadAudio("talk_2026-06-25_1010", new File([new Uint8Array([1])], "Voice Memo.MP3"));
    const [path] = wFileM.mock.calls[0];
    expect(path).toBe(`${EVENTS_DIR}/talk_2026-06-25_1010/audio_source.mp3`);
  });
});

describe("saveUploadResult", () => {
  it("writes transcript.txt, translated_<lang>.txt and summary_<lang>.txt per target", async () => {
    await saveUploadResult("talk_2026-06-25_1010", {
      transcript: "Hei verden.",
      translations: { en: "Hello world." },
      summaries: { en: "Hello world summary.", no: "Hei oppsummering." },
    });
    const paths = wTextM.mock.calls.map(c => c[0]);
    expect(paths).toContain(`${EVENTS_DIR}/talk_2026-06-25_1010/transcript.txt`);
    expect(paths).toContain(`${EVENTS_DIR}/talk_2026-06-25_1010/translated_en.txt`);
    expect(paths).toContain(`${EVENTS_DIR}/talk_2026-06-25_1010/summary_en.txt`);
    expect(paths).toContain(`${EVENTS_DIR}/talk_2026-06-25_1010/summary_no.txt`);
  });

  it("transcript-only when no targets: no translated_/summary_ files", async () => {
    await saveUploadResult("talk_2026-06-25_1010", {
      transcript: "Hei verden.", translations: {}, summaries: {},
    });
    const paths = wTextM.mock.calls.map(c => c[0]);
    expect(paths).toEqual([`${EVENTS_DIR}/talk_2026-06-25_1010/transcript.txt`]);
  });
});

describe("saveUploadResult and the voice files", () => {
  it("asks for the audio copy to be removed once the transcript and the texts are written, for that folder only", async () => {
    const order: string[] = [];
    wTextM.mockImplementation(async (p) => { order.push(String(p).split("/").pop() as string); });
    vi.mocked(invoke).mockImplementation(async (cmd, args) => { order.push(`${cmd}:${(args as { folder: string }).folder}`); });
    await saveUploadResult("talk_2026-06-25_1010", { transcript: "Hei", translations: {}, summaries: { en: "s" } });
    expect(order).toEqual(["transcript.txt", "summary_en.txt", "voice_files_remove:talk_2026-06-25_1010"]);
    wTextM.mockImplementation(async () => {});
  });
  it("a failed removal does not fail the save", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("x"));
    await expect(saveUploadResult("f", { transcript: "Hei", translations: {}, summaries: {} })).resolves.toEqual({ at: "kept", why: "error" });
  });
});
