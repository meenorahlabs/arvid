// src/modules/capture/views/images-view.tsx
// The larger view of the meeting's images: every one, oldest first, each with
// its picture, its time and file name and its full text — a screenshot's
// reading one paragraph per line, a photo's description one paragraph. A
// dialog in the camera sheet's way (camera-modal.tsx): fixed over the whole
// window and rendered by the Activity, so it shows over every route.
//
// Pure display. The pictures are read by the Activity (`readImage`, from the
// meeting folder) once per opening, and every object address made for them is
// released when the view closes or unmounts. The title line with the one
// Close stays at the top of the window while the page scrolls; the overlay
// scrolls as a page, with no scroll box inside the card.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@arvid/core/lib/utils";
import { useShell } from "@/shell/services";
import { pictureWord } from "@/modules/capture/lib/pictureWord";
import {
  pendingKey, photoLimitText, readingText, type VisualEntry,
} from "@/modules/capture/lib/visualContext";

function pad(n: number): string { return n.toString().padStart(2, "0"); }

function mimeOf(file: string): string {
  return file.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
}

export function ImagesView({
  open, entries, screenshotsRead, readImage, onClose,
}: {
  open: boolean;
  entries: readonly VisualEntry[];
  /** This build's meeting server reads a screenshot: a waiting one says "reading…". */
  screenshotsRead: boolean;
  readImage: (file: string) => Promise<Uint8Array | null>;
  onClose: () => void;
}) {
  const { t } = useShell();
  // file -> object address, or null when the picture could not be read.
  const [pictures, setPictures] = useState<Record<string, string | null>>({});
  const requested = useRef(new Set<string>());
  const made = useRef<string[]>([]);
  const alive = useRef({ open: false });
  const readRef = useRef(readImage);
  readRef.current = readImage;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dialogRef = useRef<HTMLDivElement>(null);

  // One opening: its own liveness mark, and everything it made released at the end.
  useEffect(() => {
    if (!open) return;
    const mark = { open: true };
    alive.current = mark;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeRef.current(); };
    document.addEventListener("keydown", onKey);
    return () => {
      mark.open = false;
      document.removeEventListener("keydown", onKey);
      for (const url of made.current) URL.revokeObjectURL(url);
      made.current = [];
      requested.current.clear();
      setPictures({});
    };
  }, [open]);

  // Each picture is read once per opening; an image that arrives while the view
  // is open is read when it does.
  useEffect(() => {
    if (!open) return;
    const mark = alive.current;
    for (const e of entries) {
      if (requested.current.has(e.file)) continue;
      requested.current.add(e.file);
      void readRef.current(e.file).then((bytes) => {
        if (!mark.open) return;
        let url: string | null = null;
        if (bytes) {
          url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeOf(e.file) }));
          made.current.push(url);
        }
        setPictures((prev) => ({ ...prev, [e.file]: url }));
      });
    }
  }, [open, entries]);

  if (!open) return null;

  const textOf = (e: VisualEntry): { lines: string[]; muted: boolean } => {
    if (e.status === "described") {
      return { lines: e.kind === "screenshot" ? readingText(e.text ?? "").split("\n") : [e.text ?? ""], muted: false };
    }
    if (e.status === "pending") return { lines: [t(pendingKey(e.kind, screenshotsRead))], muted: true };
    if (e.failure === "unavailable") return { lines: [t("capture.visual.unavailable")], muted: true };
    if (e.photoLimit) return { lines: [photoLimitText(e.photoLimit, t)], muted: true };
    return { lines: [t("capture.visual.failed")], muted: true };
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-background/70 px-4 py-8 backdrop-blur-sm">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("capture.images.title")}
        className="mx-auto w-full max-w-[760px] rounded-xl border border-border/70 bg-background shadow-xl outline-none"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between rounded-t-xl border-b border-border/70 bg-background px-6 py-3">
          <h2 className="text-base font-medium text-foreground">{t("capture.images.title")}</h2>
          <Button variant="ghost" size="sm" onClick={onClose}>{t("capture.images.close")}</Button>
        </div>
        <ul className="divide-y divide-border/70">
          {entries.map((e) => {
            const url = pictures[e.file];
            const { lines, muted } = textOf(e);
            return (
              <li key={e.id} className="flex gap-4 px-6 py-4">
                <div className="flex aspect-[8/5] w-[200px] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
                  {url ? (
                    <img src={url} alt={pictureWord(e, t)} className="h-full w-full object-contain" />
                  ) : url === null ? (
                    <p className="px-3 text-center text-xs text-muted-foreground">{t("capture.images.noPicture")}</p>
                  ) : null}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="text-xs text-muted-foreground">
                    <span className="mr-2 tabular-nums text-muted-foreground/60">{`${pad(e.takenAt.getHours())}:${pad(e.takenAt.getMinutes())}`}</span>
                    <span>{pictureWord(e, t)}</span>
                  </div>
                  <div className="space-y-0.5 break-words text-sm text-foreground">
                    {lines.map((line, i) => (
                      <p
                        key={i}
                        className={cn(
                          muted && " text-xs text-muted-foreground",
                          !muted && i > 0 && " text-xs",
                        )}
                      >
                        {line}
                      </p>
                    ))}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

