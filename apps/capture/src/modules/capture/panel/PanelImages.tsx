// The Images tab of the floating panel (MEE-214 slice 3) — PanelNotes's twin
// for photos. Read-only over the wire like the notes: the list is the
// `visuals` main put in the snapshot (useVisualContext's entries, capped at
// PANEL_VISUALS), and the panel only ever ADDS, through `panel:visual`. The
// + opens a file picker — a webview API, outside the Tauri capability set,
// so the panel needs no plugin for it — and ⌘V is taken while this tab is
// open. The bytes go to main as read; main writes the file, runs the
// describer and keeps the record. The acquire/send state is the parent's
// (usePanelImages), so a send outlives a glance at the transcript.
// The camera button used to live here and is now the header's (PanelView.tsx,
// MEE-229): a 12px glyph on a 24px ghost button, beside the + in a tab the panel
// does not open on, was found by nobody.
import { useEffect, useRef } from "react";
import { PlusIcon } from "lucide-react";
import { cn } from "@arvid/core/lib/utils";
import { Button } from "@/components/ui/button";
import type { MessageKey, Translate } from "@/shell/services";
import { ACCEPTED_IMAGE_MIMES, firstLine, pendingKey, photoLimitText } from "@/modules/capture/lib/visualContext";
import { IMAGE_ROW_LINES, PANEL_VISUAL_MAX_BYTES, formatBytes, type PanelVisual } from "@/modules/capture/lib/panelBridge";
import type { ImageNotice, PanelImagesState } from "./usePanelImages";

function pad(n: number): string {
  return n.toString().padStart(2, "0");
}

/** HH:MM, local time — the stamp the main strip shows for the same entry. */
function stamp(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// The acquire-side notices are the main strip's words; the send-side ones are
// the panel's own and carry the size, so a refused 13 MB photo is never
// mistaken for a refused 400 KB one.
function noticeText(n: ImageNotice, t: Translate): string {
  const size = formatBytes(n.size ?? 0);
  switch (n.kind) {
    case "unsupported": return t("capture.visual.unsupported");
    case "readFailed": return t("capture.visual.readFailed");
    case "refused": return t("capture.visual.refused");
    case "tooLarge": return t("capture.panel.imageTooLarge", { size, max: formatBytes(PANEL_VISUAL_MAX_BYTES) });
    case "emitFailed": return t("capture.panel.imageEmitFailed", { size });
    case "noAck": return t("capture.panel.imageNoAck", { size });
  }
}

const STATUS_KEY: Record<"pending" | "unavailable" | "failed", MessageKey> = {
  pending: "capture.visual.pending",
  unavailable: "capture.visual.unavailable",
  failed: "capture.visual.failed",
};

function statusText(v: PanelVisual, screenshotsRead: boolean, t: Translate): string {
  if (v.status === "described") return v.kind === "screenshot" ? firstLine(v.text ?? "") : (v.text ?? "");
  if (v.status === "pending") return t(pendingKey(v.kind, screenshotsRead));
  if (v.failure !== "unavailable" && v.photoLimit) return photoLimitText(v.photoLimit, t);
  return t(STATUS_KEY[v.failure === "unavailable" ? "unavailable" : "failed"]);
}

export function PanelImages({
  visuals, enabled, images, t, screenshotsRead = false, total = visuals.length, onOpenImages,
}: {
  visuals: PanelVisual[];
  /** The meeting's image count; `visuals` is only the latest lines. */
  total?: number;
  /** Asks main to open its larger view: "All N images" past the tab's lines. */
  onOpenImages?: () => void;
  /** Main takes a photo now: the + is live and a paste is taken. */
  enabled: boolean;
  images: PanelImagesState;
  t: Translate;
  /** The build reads screenshots: a waiting one says "reading…". */
  screenshotsRead?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  // Latest-value ref: the parent re-creates `images` every render, and the
  // paste effect must not re-register the listener each time.
  const imagesRef = useRef(images);
  imagesRef.current = images;

  // Document-level, like the main window: a copied screenshot should land
  // wherever the caret is. Only while this tab is open (this component is
  // mounted) and main takes a photo — an ended meeting never eats a paste.
  useEffect(() => {
    if (!enabled) return;
    const onPaste = (e: ClipboardEvent) => imagesRef.current.paste(e);
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [enabled]);

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-3 py-1">
        {enabled && (
          <span className="font-mono text-[10px] text-muted-foreground">{t("capture.visual.pasteHint")}</span>
        )}
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPTED_IMAGE_MIMES.join(",")}
          className="hidden"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0] ?? null;
            // Cleared so the same file can be picked again for a second shot.
            e.currentTarget.value = "";
            if (file) images.take(file, "file");
          }}
        />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("capture.panel.addImage")}
          title={t("capture.panel.addImage")}
          disabled={!enabled}
          onClick={() => inputRef.current?.click()}
          className="ml-auto text-muted-foreground"
        >
          <PlusIcon />
        </Button>
      </div>
      {/* One live region for everything a send can be doing or have come to:
          several in flight plus a notice would otherwise be competing
          announcements. Mounted only while there is something to say, so an
          idle tab announces nothing. */}
      {(images.sending.length > 0 || images.notice) && (
        <div role="status" className="shrink-0 space-y-0.5 border-b border-border/70 px-3 py-1">
          {images.sending.map((s) => (
            <p key={s.key} className="font-mono text-[10px] text-muted-foreground">
              {t("capture.panel.imageSending", { size: formatBytes(s.size) })}
            </p>
          ))}
          {images.notice && (
            <p className="font-mono text-[10px] text-amber-700">{noticeText(images.notice, t)}</p>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 px-3 py-2">
        {visuals.length === 0 && (
          <p className="font-mono text-[11px] text-muted-foreground/50">{t("capture.panel.imagesEmpty")}</p>
        )}
        {visuals.length > 0 && (
          <>
            <ul className="h-14 space-y-1">
              {visuals.map((v) => (
                <li key={v.id} className="flex min-w-0 gap-2 font-mono text-[11px] leading-4">
                  <span className="shrink-0 tabular-nums text-muted-foreground/45">{stamp(v.at)}</span>
                  <span className="shrink-0 text-muted-foreground">{v.file}</span>
                  <span className={cn("min-w-0 truncate", v.status === "described" ? "text-foreground" : "text-muted-foreground")}>
                    {statusText(v, screenshotsRead, t)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="h-4">
              {total > IMAGE_ROW_LINES && onOpenImages && (
                <Button type="button" variant="link" size="xs" className="h-4 p-0 font-mono text-[11px]" onClick={onOpenImages}>
                  {t("capture.visual.allImages", { count: total })}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
