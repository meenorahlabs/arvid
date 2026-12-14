// Files dropped on the window. Every drag over the window is stopped, whatever it carries and whichever screen is shown, so
// a dropped file can never take the place of Arvid's own page. The files themselves go to `onFiles`, which decides.
import { useEffect, useRef } from "react";

export function useDropAnywhere(enabled: boolean, onFiles: (files: File[]) => void): void {
  const latest = useRef(onFiles);
  latest.current = onFiles;
  useEffect(() => {
    if (!enabled) return;
    const hold = (e: DragEvent) => {
      e.preventDefault();
      if (e.type === "dragover" && e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length > 0) latest.current(files);
    };
    window.addEventListener("dragenter", hold);
    window.addEventListener("dragover", hold);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", hold);
      window.removeEventListener("dragover", hold);
      window.removeEventListener("drop", drop);
    };
  }, [enabled]);
}
