// apps/capture/src/modules/capture/lib/importManifest.ts
// Shared `import.json` shape + writer (MEE-65). One manifest type for every
// import writer (from-link captions, from-link audio-fallback via
// useUploadJobs' provenance path, and the upload tab) so schema drift between
// them can't happen again — closes the MEE-64 review nit. v1 files
// (schemaVersion 1) already on disk stay valid; nothing reads manifests yet,
// so there's no reader to keep in sync.
import { writeTextFile, BaseDirectory } from "@tauri-apps/plugin-fs";

const DOC = { baseDir: BaseDirectory.Document } as const;

export interface ImportManifest {
  schemaVersion: 2;
  source: "youtube-captions" | "youtube-auto-captions" | "arvid-batch" | "file-upload";
  /** Uploads have neither a source URL nor a video id. */
  url: string | null;
  videoId: string | null;
  title: string;
  captionLang: string | null;
  durationS: number | null;
  channel: string | null;
  uploadDate: string | null;
  description: string | null;
  importedAt: string;
}

/** Write `<folderRel>/import.json`. `writeTextFileAt` defaults to the real
 *  plugin-fs write scoped to BaseDirectory.Document, matching every existing
 *  writer's pattern; tests inject a fake. */
export async function writeImportManifest(
  folderRel: string,
  manifest: ImportManifest,
  writeTextFileAt: (path: string, content: string) => Promise<void> =
    (path, content) => writeTextFile(path, content, DOC),
): Promise<void> {
  await writeTextFileAt(`${folderRel}/import.json`, JSON.stringify(manifest, null, 2));
}
