/** Write batch-upload results to disk under arvid-capture/events/<folder>/,
 *  matching the live-session layout. Audio is copied at submit; transcript +
 *  summaries are written once the job is done. */
import { mkdir, writeTextFile, writeFile, BaseDirectory } from "@tauri-apps/plugin-fs";
import { EVENTS_DIR } from "@/modules/capture/storage";

export const UPLOAD_ROOT = EVENTS_DIR;
const DOC = { baseDir: BaseDirectory.Document } as const;

function ext(filename: string): string {
  const i = filename.lastIndexOf(".");
  // Lowercase: meeting sync's audio whitelist is lowercase-only, so
  // "memo.MP3" was transcribed but its audio never left the machine.
  return i >= 0 ? filename.slice(i).toLowerCase() : "";
}

export async function saveUploadAudio(folderName: string, file: File): Promise<void> {
  const dir = `${UPLOAD_ROOT}/${folderName}`;
  await mkdir(dir, { ...DOC, recursive: true });
  const bytes = new Uint8Array(await file.arrayBuffer());
  await writeFile(`${dir}/audio_source${ext(file.name)}`, bytes, DOC);
}

export interface UploadResult {
  transcript: string;
  translations: Record<string, string>;
  summaries: Record<string, string>;
}

export async function saveUploadResult(folderName: string, result: UploadResult): Promise<void> {
  const dir = `${UPLOAD_ROOT}/${folderName}`;
  await mkdir(dir, { ...DOC, recursive: true });
  await writeTextFile(`${dir}/transcript.txt`, result.transcript, DOC);
  for (const [lang, text] of Object.entries(result.translations)) {
    if (text) await writeTextFile(`${dir}/translated_${lang}.txt`, text, DOC);
  }
  for (const [lang, text] of Object.entries(result.summaries)) {
    if (text) await writeTextFile(`${dir}/summary_${lang}.txt`, text, DOC);
  }
}
