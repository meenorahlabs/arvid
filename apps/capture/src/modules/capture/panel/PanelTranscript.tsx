// The transcript strip of the floating panel — CaptionsSection in miniature.
// Deliberately NOT CaptionsSection itself: that one takes the whole live
// `Captions` object (history, source, sttDegraded), which the panel does not
// have and must not have — it only ever sees the tail main put on the wire.
// Widening CaptionsSection's props to fit would drag a pipeline type into the
// panel bundle, which is exactly what the import guard forbids.

import { useEffect, useRef } from "react";
import { cn } from "@arvid/core/lib/utils";
import { SpeakerMark } from "@/components/blocks/speaker-mark";
import type { Translate } from "@/shell/services";
import type { PanelLine, PanelSnapshot } from "@/modules/capture/lib/panelBridge";

// Same tag treatment as the main window's captions, one step smaller for 320px.
const langTag =
  "mr-1.5 text-xs text-muted-foreground/60";

export function PanelTranscript({
  tail,
  interim,
  t,
}: {
  tail: PanelLine[];
  interim: PanelSnapshot["interim"];
  t: Translate;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the newest line in view. Keyed on the interim TEXT as well as the tail
  // length: a long interim grows the box without adding a line, and the panel
  // is short enough that a couple of words is already a scroll.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tail.length, interim?.text]);

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 py-2"
    >
      {tail.length === 0 && !interim && (
        <p className="text-xs text-muted-foreground/50">
          {t("capture.panel.captionsEmpty")}
        </p>
      )}
      {tail.map((line, i) => (
        <div key={`${line.ts}-${i}`} className="text-xs leading-snug">
          {line.kind !== "translation" && line.speaker ? (
            <SpeakerMark speaker={line.speaker} label={t(line.speaker === "you" ? "capture.captions.you" : "capture.captions.them")} className="mr-1.5" />
          ) : (
            <span className={langTag}>
              {line.kind === "translation" && line.lang ? line.lang : t("capture.panel.sourceTag")}
            </span>
          )}
          {/* Translations are the point; the source line behind them is
              context, so it sits back at 55% like it does in the main window. */}
          <span
            dir="auto"
            className={cn(
              line.kind === "translation"
                ? "text-foreground"
                : "text-foreground/55",
            )}
          >
            {line.text}
          </span>
        </div>
      ))}
      {interim && (
        <div className="text-xs italic leading-snug text-foreground/50">
          <span className={langTag}>{t("capture.panel.interimTag")}</span>
          <span dir="auto">{interim.text}</span>
        </div>
      )}
    </div>
  );
}
