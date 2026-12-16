import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
import { invoke } from "@tauri-apps/api/core";
import { removeVoiceFiles, removeVoiceFilesAfter, sweepVoiceFiles } from "@/modules/capture/lib/removeVoiceFiles";

const invokeM = vi.mocked(invoke);
beforeEach(() => { invokeM.mockReset(); invokeM.mockResolvedValue({ removed: 2, failed: 0, kept: null }); });

describe("removeVoiceFiles", () => {
  it("asks Rust for the one folder and tells what became of it", async () => {
    expect(await removeVoiceFiles("talk_2026-12-16_1000")).toEqual({ at: "removed", count: 2, failed: 0 });
    expect(invokeM).toHaveBeenCalledWith("voice_files_remove", { folder: "talk_2026-12-16_1000" });
  });
  it("names why they stayed: keepSound, an empty transcript, a locked file", async () => {
    invokeM.mockResolvedValueOnce({ removed: 0, failed: 0, kept: "keepSound" });
    expect(await removeVoiceFiles("f")).toEqual({ at: "kept", why: "keepSound" });
    invokeM.mockResolvedValueOnce({ removed: 0, failed: 0, kept: "no-transcript" });
    expect(await removeVoiceFiles("f")).toEqual({ at: "kept", why: "no-transcript" });
    invokeM.mockResolvedValueOnce({ removed: 0, failed: 2, kept: null });
    expect(await removeVoiceFiles("f")).toEqual({ at: "kept", why: "locked", failed: 2 });
  });
  it("a failed call is not an error: the files stay, as an error", async () => {
    invokeM.mockRejectedValue(new Error("no"));
    expect(await removeVoiceFiles("f")).toEqual({ at: "kept", why: "error" });
  });
});

describe("sweepVoiceFiles", () => {
  it("gives the count, or null when the call fails", async () => {
    invokeM.mockResolvedValueOnce(4);
    expect(await sweepVoiceFiles()).toBe(4);
    invokeM.mockRejectedValueOnce(new Error("x"));
    expect(await sweepVoiceFiles()).toBeNull();
  });
});

describe("removeVoiceFilesAfter", () => {
  const done = async (): Promise<{ at: "removed"; count: number; failed: number }> => ({ at: "removed", count: 1, failed: 0 });
  it("removes only after every writer has closed", async () => {
    const order: string[] = [];
    let closeSound!: () => void;
    const sound = () => new Promise<void>((r) => { closeSound = () => { order.push("sound closed"); r(); }; });
    const other = async () => { order.push("other closed"); };
    const remove = vi.fn(async (_f: string) => { order.push("removed"); return done(); });
    const p = removeVoiceFilesAfter("f", [other, sound], remove);
    await Promise.resolve();
    expect(remove).not.toHaveBeenCalled();
    closeSound();
    expect(await p).toEqual({ at: "removed", count: 1, failed: 0 });
    expect(order).toEqual(["other closed", "sound closed", "removed"]);
    expect(remove).toHaveBeenCalledWith("f");
  });
  it("leaves the files alone when a writer never closes", async () => {
    const remove = vi.fn(done);
    expect(await removeVoiceFilesAfter("f", [() => new Promise<void>(() => {})], remove, 10)).toEqual({ at: "kept", why: "writers-timeout" });
    expect(remove).not.toHaveBeenCalled();
  });
  it("leaves the files alone when a writer fails", async () => {
    const remove = vi.fn(done);
    expect(await removeVoiceFilesAfter("f", [async () => { throw new Error("x"); }], remove)).toEqual({ at: "kept", why: "writers-timeout" });
    expect(remove).not.toHaveBeenCalled();
  });
});
