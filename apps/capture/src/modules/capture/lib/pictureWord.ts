// What the screens call one of the meeting's pictures: "Picture 3" or "Screenshot 3", from the number in its file
// name (`photo_03.jpg`), never the file name itself. Pure; the panel's bundle may use it.
import { pictureNumber } from "@/lib/pictureNumber";
import type { Translate } from "@/shell/services";

export function pictureWord(e: { file: string; kind?: "screenshot" }, t: Translate): string {
  const n = pictureNumber(e.file);
  if (e.kind === "screenshot") return n === null ? t("capture.images.screenshotWord") : t("capture.images.screenshotN", { n });
  return n === null ? t("capture.images.pictureWord") : t("capture.images.pictureN", { n });
}
