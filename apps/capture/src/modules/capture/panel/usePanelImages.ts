// The Images tab's acquire-and-send state (MEE-214 slice 3): what the main
// window's VisualsSection does in place, split from its component so it can
// live ABOVE the tab — a send is in flight for as long as main takes to ack a
// megabyte payload, and the operator will glance at the transcript meanwhile;
// state held in the tab's body would vanish with it (PanelView holds `note`
// for the same reason).
//
// Acquiring can fail the same three ways as in the main window, told the same
// way: an image this slice does not take (a GIF), a file that cannot be read,
// and main refusing — and here two more, because the bytes cross a bridge
// that has never carried a photo: Rust refusing the payload, and main never
// confirming it. Each is a notice with the size, never silence. There is no
// size gate here on purpose: `sendVisual` is the one gate, so every refusal
// reaches the session trace with its number.
import { useRef, useState } from "react";
import { imageExtension, pickImage } from "@/modules/capture/lib/visualContext";
import type { VisualSendOutcome, VisualSource } from "@/modules/capture/lib/panelBridge";

export type ImageNoticeKind = "unsupported" | "readFailed" | Exclude<VisualSendOutcome, "ok">;
export interface ImageNotice { kind: ImageNoticeKind; size?: number }
export interface SendingImage { key: number; size: number }

export interface PanelImagesState {
  /** The last acquire or send that went wrong; cleared by the next success. */
  notice: ImageNotice | null;
  /** Sends main has not yet answered, in order. */
  sending: SendingImage[];
  take: (file: File, source: VisualSource) => void;
  /** Document paste handler: consumes the event only when it carries an image. */
  paste: (e: ClipboardEvent) => void;
}

export function usePanelImages(
  onVisual: (bytes: Uint8Array, mime: string, source: VisualSource) => Promise<VisualSendOutcome>,
): PanelImagesState {
  const [notice, setNotice] = useState<ImageNotice | null>(null);
  const [sending, setSending] = useState<SendingImage[]>([]);
  const keyRef = useRef(0);
  // Latest-value ref: the caller re-creates the handler every render.
  const onVisualRef = useRef(onVisual);
  onVisualRef.current = onVisual;

  const take = (file: File, source: VisualSource): void => {
    // `accept` is a hint the picker lets the user override.
    if (imageExtension(file.type) === null) { setNotice({ kind: "unsupported" }); return; }
    void (async () => {
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
        setNotice({ kind: "readFailed" });
        return;
      }
      const key = ++keyRef.current;
      const size = bytes.byteLength;
      setSending((s) => [...s, { key, size }]);
      let outcome: VisualSendOutcome;
      try {
        outcome = await onVisualRef.current(bytes, file.type, source);
      } catch {
        // sendVisual never rejects; the seam is injected, so the hook does
        // not rely on that — a rejection is "not sent", not a line stuck
        // saying "sending…" forever.
        outcome = "emitFailed";
      }
      setSending((s) => s.filter((x) => x.key !== key));
      setNotice(outcome === "ok" ? null : { kind: outcome, size });
    })();
  };

  const paste = (e: ClipboardEvent): void => {
    const picked = pickImage(e.clipboardData?.files);
    if (picked === null) return;
    e.preventDefault();
    if (picked === "unsupported") { setNotice({ kind: "unsupported" }); return; }
    take(picked, "paste");
  };

  return { notice, sending, take, paste };
}
