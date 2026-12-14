import { describe, it, expect, vi } from "vitest";
import { writeImportManifest, type ImportManifest } from "@/modules/capture/lib/importManifest";

function mkManifest(over: Partial<ImportManifest> = {}): ImportManifest {
  return {
    schemaVersion: 2,
    source: "arvid-batch",
    url: "https://youtu.be/vid1",
    videoId: "vid1",
    title: "My Talk",
    captionLang: null,
    durationS: 600,
    channel: "Some Channel",
    uploadDate: "20240115",
    description: "A short description.",
    importedAt: "2026-06-25T10:10:00.000Z",
    ...over,
  };
}

describe("writeImportManifest", () => {
  it("writes JSON to <folderRel>/import.json via the injected writer", async () => {
    const writeTextFileAt = vi.fn(async () => {});
    const manifest = mkManifest();

    await writeImportManifest("arvid-capture/uploads/my-talk_2026-06-25_1010", manifest, writeTextFileAt);

    expect(writeTextFileAt).toHaveBeenCalledTimes(1);
    const [path, content] = writeTextFileAt.mock.calls[0];
    expect(path).toBe("arvid-capture/uploads/my-talk_2026-06-25_1010/import.json");
    expect(JSON.parse(content as string)).toEqual(manifest);
  });

  it("defaults to plugin-fs writeTextFile with BaseDirectory.Document when no writer is injected", async () => {
    vi.resetModules();
    const writeTextFile = vi.fn(async () => {});
    vi.doMock("@tauri-apps/plugin-fs", () => ({
      writeTextFile,
      BaseDirectory: { Document: 1 },
    }));

    const { writeImportManifest: write } = await import("@/modules/capture/lib/importManifest");
    const manifest = mkManifest();

    await write("arvid-capture/uploads/my-talk_2026-06-25_1010", manifest);

    expect(writeTextFile).toHaveBeenCalledTimes(1);
    const [path, content, opts] = writeTextFile.mock.calls[0];
    expect(path).toBe("arvid-capture/uploads/my-talk_2026-06-25_1010/import.json");
    expect(JSON.parse(content as string)).toEqual(manifest);
    expect(opts).toMatchObject({ baseDir: 1 });

    vi.doUnmock("@tauri-apps/plugin-fs");
    vi.resetModules();
  });
});
