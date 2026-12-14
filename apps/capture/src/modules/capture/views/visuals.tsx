// The visual-context strip (MEE-214 slice 1): the main window's way to add a
// photo to a running meeting — a file picker, and ⌘V anywhere in the window —
// and the list of what was added with its status. Pure display over the
// Activity's `addImage`: this section acquires BYTES and hands them over with
// their mime and source; it writes nothing and knows no path (the hook,
// useVisualContext, owns the folder and the record). The panel has the same
// affordance (panel/PanelImages.tsx, slice 3), over the event bridge, feeding
// the same hook — but the panel's CAMERA button sits in its HEADER
// (panel/PanelView.tsx), always in reach, not inside its Images tab (MEE-229);
// what the two take is decided once, in lib/visualContext's pickImage.
//
// Paste is a document-level listener, not an onPaste on an element: a copied
// screenshot should land wherever the user happens to be, the notes textarea
// included. Only a paste that CARRIES an image is consumed; a text paste into
// the notes is left to the textarea. The listener lives only while this
// section is mounted (the Capture route) and `enabled` (a meeting in
// session), so an idle app never eats a paste.
//
// Acquiring can fail three ways, and each is told, not swallowed — the
// acquire-side twin of the hook's failed-describe marker: an image this slice
// does not take (a GIF, a WebP), a file that cannot be read (moved between
// pick and read), and `addImage` refusing — which is the race that matters:
// a paste at T whose bytes are still being read when the meeting auto-ends at
// T+ε resolves into a refusal, and a photo taken in the last seconds is
// exactly the loss MEE-214 names as the biggest risk.
import { useEffect, useRef, useState } from "react";
import { CameraIcon, ScanIcon } from "lucide-react";
import { cn } from "@arvid/core/lib/utils";
import { Button } from "@/components/ui/button";
import { useShell, type MessageKey } from "@/shell/services";
import {
  ACCEPTED_IMAGE_MIMES, firstLine, imageExtension, pendingKey, photoLimitText, pickImage,
  type VisualEntry, type VisualSource,
} from "@/modules/capture/lib/visualContext";
import type { ScreenshotNotice } from "@/modules/capture/lib/screenshot";
import { IMAGE_ROW_LINES } from "@/modules/capture/lib/panelBridge";

const stripLabel =
  "font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground";

function pad(n: number): string { return n.toString().padStart(2, "0"); }

type Notice = "unsupported" | "readFailed" | "refused";
const NOTICE_KEY: Record<Notice, MessageKey> = {
  unsupported: "capture.visual.unsupported",
  readFailed: "capture.visual.readFailed",
  refused: "capture.visual.refused",
};
const SCREENSHOT_NOTICE_KEY: Record<ScreenshotNotice, MessageKey> = {
  denied: "capture.visual.screenshotDenied",
  unavailable: "capture.visual.screenshotUnavailable",
  noImage: "capture.visual.screenshotNoImage",
  refused: "capture.visual.refused",
};

export function VisualsSection({
  entries, enabled, onImage, onCamera, onScreenshot, screenshotNotice = null, onScreenSettings, onBuyPhotos,
  screenshotsRead = false, total = entries.length, onAll, shortcutRefused = null, shortcutKey = null,
}: {
  /** The label of the screenshot shortcut the system refused; absent = no line. */
  shortcutRefused?: string | null;
  /** The label of the registered screenshot shortcut; absent = no title on the button. */
  shortcutKey?: string | null;
  entries: VisualEntry[];
  /** The meeting's image count; `entries` is only the latest lines. */
  total?: number;
  /** Opens the larger view of every image: "All N images" past the row's lines. */
  onAll?: () => void;
  /** A meeting is in session: the picker is live and a paste is taken. */
  enabled: boolean;
  /** Opens the Activity's viewfinder (MEE-226) — the same sheet the panel's
   *  camera button raises. This section acquires no camera of its own. */
  onCamera: () => void;
  /** Asks for one screenshot of an area of the screen (the Activity's press). */
  onScreenshot: () => void;
  /** The line the last screenshot press ended in, if it was told. */
  screenshotNotice?: ScreenshotNotice | null;
  /** Opens the system's Screen Recording settings, offered beside the `denied` line. */
  onScreenSettings?: () => void;
  /** The Activity's `addImage`: false when it refused (the meeting is no
   *  longer running by the time the bytes were read). */
  onImage: (bytes: Uint8Array, mime: string, source: VisualSource) => string | false;
  /** Opens the account's Billing page; given only where there is one. The
   *  button shows beside a photo refused because the account's photos are used. */
  onBuyPhotos?: () => void;
  /** This build's meeting server reads a screenshot: a waiting one says "reading…". */
  screenshotsRead?: boolean;
}) {
  const { t, locale } = useShell();
  const inputRef = useRef<HTMLInputElement>(null);
  // The last acquire that went wrong; cleared by the next one that succeeds.
  const [notice, setNotice] = useState<Notice | null>(null);
  // Latest-value ref: the Activity re-creates addImage every render, and the
  // paste effect must not re-register the listener each time.
  const onImageRef = useRef(onImage);
  onImageRef.current = onImage;

  const take = async (file: File, source: VisualSource) => {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      setNotice("readFailed");
      return;
    }
    setNotice(onImageRef.current(bytes, file.type, source) ? null : "refused");
  };

  useEffect(() => {
    if (!enabled) return;
    const onPaste = (e: ClipboardEvent) => {
      const picked = pickImage(e.clipboardData?.files);
      if (picked === null) return;
      e.preventDefault();
      if (picked === "unsupported") { setNotice("unsupported"); return; }
      void take(picked, "paste");
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  return (
    <section aria-label={t("capture.visual.title")} className="shrink-0 border-b border-border/70 px-6 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={stripLabel}>{t("capture.visual.title")}</span>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPTED_IMAGE_MIMES.join(",")}
          className="hidden"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0] ?? null;
            // Cleared so the same file can be picked again for a second shot.
            e.currentTarget.value = "";
            if (!file) return;
            // `accept` is a hint the picker lets the user override.
            if (imageExtension(file.type) === null) { setNotice("unsupported"); return; }
            void take(file, "file");
          }}
        />
        {/* MEE-229: the camera LEADS the row. Taking a photo is the deliberate,
            occasional action — the one a user goes looking for — and this row
            was missed on the day it shipped, with the camera last, unfilled and
            iconless. Same icon, same fill and the same words as the panel
            header's button (its own key, capture.panel.camera), so the two
            windows read as one control. Add image and paste
            are the secondary routes: outline, no icon, unchanged. */}
        <Button variant="default" size="sm" disabled={!enabled} onClick={onCamera}>
          <CameraIcon />
          {t("capture.visual.camera")}
        </Button>
        <Button variant="outline" size="sm" disabled={!enabled} onClick={onScreenshot}
          title={shortcutKey ? t("capture.visual.screenshotShortcut", { key: shortcutKey }) : undefined}>
          <ScanIcon />
          {t("capture.visual.screenshot")}
        </Button>
        <Button variant="outline" size="sm" disabled={!enabled} onClick={() => inputRef.current?.click()}>
          {t("capture.visual.add")}
        </Button>
        {enabled && (
          <span className="font-mono text-[10px] text-muted-foreground">{t("capture.visual.pasteHint")}</span>
        )}
      </div>
      {notice && (
        <p role="status" className="mt-1 font-mono text-[10px] text-amber-700">{t(NOTICE_KEY[notice])}</p>
      )}
      {screenshotNotice && (
        <p role="status" className="mt-1 font-mono text-[10px] text-amber-700">{t(SCREENSHOT_NOTICE_KEY[screenshotNotice])}</p>
      )}
      {shortcutRefused && (
        <p role="status" className="mt-1 font-mono text-[10px] text-amber-700">{t("capture.visual.shortcutRefused", { key: shortcutRefused })}</p>
      )}
      {screenshotNotice === "denied" && onScreenSettings && (
        <div className="mt-1">
          <Button type="button" variant="outline" size="xs" onClick={onScreenSettings}>
            {t("capture.visual.screenshotSettings")}
          </Button>
        </div>
      )}
      {entries.length > 0 && (
        <ul className="mt-1.5 h-14 space-y-1">
          {entries.map((e) => {
            const stamp = `${pad(e.takenAt.getHours())}:${pad(e.takenAt.getMinutes())}`;
            const status =
              e.status === "described" ? (e.kind === "screenshot" ? firstLine(e.text ?? "") : (e.text ?? ""))
              : e.status === "pending" ? t(pendingKey(e.kind, screenshotsRead))
              : e.failure === "unavailable" ? t("capture.visual.unavailable")
              : e.photoLimit ? photoLimitText(e.photoLimit, t, locale)
              : t("capture.visual.failed");
            return (
              <li key={e.id} className="flex min-w-0 gap-2 font-mono text-[11px] leading-4 text-muted-foreground">
                <span className="shrink-0 tabular-nums text-muted-foreground/60">{stamp}</span>
                <span className="shrink-0">{e.file}</span>
                <span className={cn("min-w-0 truncate", e.status === "described" && "text-foreground")}>{status}</span>
                {e.status === "failed" && e.failure !== "unavailable" && (e.photoLimit?.kind === "photos" || (e.photoLimit?.kind === "credits" && e.photoLimit.payer === undefined)) && onBuyPhotos && (
                  <Button type="button" variant="link" size="xs" className="h-auto shrink-0 p-0 font-mono text-[11px]" onClick={onBuyPhotos}>
                    {t(e.photoLimit.kind === "credits" ? "capture.balance.buyCredits" : "capture.visual.buyPhotos")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {/* Reserved whenever the list shows, so the row's height never changes. */}
      {entries.length > 0 && (
        <div className="h-4">
          {total > IMAGE_ROW_LINES && onAll && (
            <Button type="button" variant="link" size="xs" className="h-4 p-0 font-mono text-[11px]" onClick={onAll}>
              {t("capture.visual.allImages", { count: total })}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
