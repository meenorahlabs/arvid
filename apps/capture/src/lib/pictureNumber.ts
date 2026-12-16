// A meeting's picture is saved as `photo_<n>.<ext>` (Capture's writer, `visual.txt`'s lines). The screens name it in
// words ("Picture 3"), never by its file; this reads the number for them.

/** The number in a picture's file name (`photo_03.jpg` → 3), or null when the name is not of that form. */
export function pictureNumber(file: string | null | undefined): number | null {
  const m = /^photo_(\d+)\.[a-z]+$/i.exec(file ?? "");
  return m ? Number(m[1]) : null;
}
