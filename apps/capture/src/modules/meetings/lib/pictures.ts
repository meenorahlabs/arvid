// The module's one reader of the disk: a meeting's picture, `<meetings folder>/events/<id>/<name>` under Documents. Only
// a meeting id that is one plain folder name and a name `photo_<n>.jpg` or `.png` (lower case, as Arvid names them)
// reach the file system (a preview reads the helper's saved smaller copy `.thumbnails/<name>.jpg` first); a failed read answers null and logs one fixed line, never the error, a path, a name or an id.
import { BaseDirectory, readFile } from "@tauri-apps/plugin-fs";
import { plainName } from "./folder";
import { MEETINGS_ROOT } from "./root";

export const PICTURE_NAME = /^photo_[0-9]+\.(jpg|png)$/;

export function pictureMime(name: string): "image/png" | "image/jpeg" {
  return name.endsWith(".png") ? "image/png" : "image/jpeg";
}

export async function readPicture(id: string, name: string): Promise<Uint8Array | null> {
  if (!plainName(id) || !PICTURE_NAME.test(name)) return null;
  try {
    return await readFile(`${MEETINGS_ROOT}/events/${id}/${name}`, { baseDir: BaseDirectory.Document });
  } catch {
    console.warn("meetings: picture read failed");
    return null;
  }
}

// A block's preview: the smaller copy the index helper keeps, `<id>/.thumbnails/<name>.jpg`, first; the picture itself
// when the copy cannot be read or is empty. The copy's failure is never logged.
export async function readPicturePreview(id: string, name: string): Promise<Uint8Array | null> {
  if (!plainName(id) || !PICTURE_NAME.test(name)) return null;
  try {
    const copy = await readFile(`${MEETINGS_ROOT}/events/${id}/.thumbnails/${name}.jpg`, { baseDir: BaseDirectory.Document });
    if (copy.length > 0) return copy;
  } catch {
    // no usable copy: fall through to the picture itself
  }
  return readPicture(id, name);
}
