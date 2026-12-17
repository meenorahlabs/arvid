// The transcript strip of the floating panel — CaptionsSection in miniature.
// Deliberately NOT CaptionsSection itself: that one takes the whole live
// `Captions` object (history, source, sttDegraded), which the panel does not
// have and must not have — it only ever sees the tail main put on the wire.
// Widening CaptionsSection's props to fit would drag a pipeline type into the
// panel bundle, which is exactly what the import guard forbids.

import { useEffect, useRef } from "react";
import { TranscriptLines } from "@/modules/capture/views/transcript-lines";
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

  // At the tail limit a new line replaces an old one without changing the count.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tail.length, tail[tail.length - 1]?.ts, interim?.text]);

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto px-3 py-2"
    >
      {tail.length === 0 && !interim && (
        <p className="text-xs text-muted-foreground/50">
          {t("capture.panel.captionsEmpty")}
        </p>
      )}
      <TranscriptLines lines={tail} t={t} panel />
      {interim && (
        <div className="mt-1 text-[13.5px] italic leading-5 text-foreground/50 first:mt-0">
          <span className={langTag}>{t("capture.panel.interimTag")}</span>
          <span dir="auto">{interim.text}</span>
        </div>
      )}
    </div>
  );
}
