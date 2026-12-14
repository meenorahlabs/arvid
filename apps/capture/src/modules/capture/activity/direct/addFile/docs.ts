// The Documents folder as the added-file save sees it: the few operations it needs, paths relative to Documents.
// Tests swap in a copy in memory.
import { BaseDirectory, mkdir, readDir, readFile, remove, rename, writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { CAPTURE_ROOT } from "@/modules/capture/storage";

export interface Docs {
  /** Makes the folder and its parents. */
  mkdir(path: string): Promise<void>;
  /** The names in a folder; rejects when the folder is not there. */
  names(path: string): Promise<string[]>;
  read(path: string): Promise<Uint8Array>;
  writeText(path: string, text: string): Promise<void>;
  /** `first` makes the file new and refuses one that is already there; the others add to its end. */
  writePart(path: string, bytes: Uint8Array, first: boolean): Promise<void>;
  /** A file or a folder. */
  rename(from: string, to: string): Promise<void>;
  /** A whole folder, and only one directly under `adding/`. */
  remove(path: string): Promise<void>;
}

const DOC = { baseDir: BaseDirectory.Document } as const;

export const tauriDocs: Docs = {
  mkdir: (path) => mkdir(path, { ...DOC, recursive: true }),
  names: async (path) => (await readDir(path, DOC)).map((e) => e.name),
  read: (path) => readFile(path, DOC),
  writeText: (path, text) => writeTextFile(path, text, DOC),
  writePart: (path, bytes, first) => writeFile(path, bytes, first ? { ...DOC, createNew: true } : { ...DOC, append: true }),
  rename: (from, to) => rename(from, to, { oldPathBaseDir: BaseDirectory.Document, newPathBaseDir: BaseDirectory.Document }),
  remove: async (path) => {
    const segments = path.split("/");
    if (segments.length !== 3 || segments[0] !== CAPTURE_ROOT || segments[1] !== "adding" || segments[2] === "" || segments[2] === "..") {
      throw new Error("only a folder under adding/ may be removed");
    }
    await remove(path, { ...DOC, recursive: true });
  },
};
