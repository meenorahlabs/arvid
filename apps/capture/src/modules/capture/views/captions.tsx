import { useEffect, useRef } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@arvid/core/lib/utils";
import { useShell } from "@/shell/services";
import type { Captions } from "../activity/context";

const sectionLabel =
  "block font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground";

const langTag =
  "mr-1.5 font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground/60";

export function CaptionsSection({
  captions,
  isLive,
}: {
  captions: Captions;
  isLive: boolean;
}) {
  const { t } = useShell();
  const scrollRef = useRef<HTMLDivElement>(null);
  // The current, not-yet-committed source line (interim STT). Committed lines
  // live in captions.history; this shows below them while it's still forming.
  const interim = !captions.source.isFinal ? captions.source.text.trim() : "";
  const hasHistory = captions.history.length > 0;

  // Keep the newest line in view as captions stream in.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [captions.history.length, interim]);

  return (
    <section className="space-y-3">
      <Label className={sectionLabel}>{t("capture.captions.title")}</Label>
      {captions.sttDegraded && isLive && (
        // Server-side STT died for part of this meeting (stt_degraded over
        // SSE). Since MEE-163 the frames carry a `speaker` leg and the server
        // emits stt_recovered when a given-up leg reconnects, so this clears
        // per-leg; against an older server the frame is speakerless and the
        // flag can outlast the incident until the next meeting resets
        // captions (MEE-159). The per-leg view drives the meter status dots
        // (MEE-162).
        <p className="text-xs text-yellow-600 dark:text-yellow-400">
          {t("capture.captions.degraded")}
        </p>
      )}
      {/* Rendered only once live or with history (CaptureView gates the
          column), so there is no idle placeholder here. */}
      <div
        ref={scrollRef}
        className="max-h-64 space-y-1.5 overflow-y-auto pr-1"
      >
        {captions.history.map((e, i) => (
          <div key={`${e.ts}-${i}`} className="font-mono text-sm leading-snug">
            {e.kind === "translation" && e.lang ? (
              <span className={langTag}>{e.lang}</span>
            ) : (
              // Dual-capture source lines show the speaker (YOU/THEM); a
              // single-stream meeting shows the usual "src" tag.
              <span className={langTag}>
                {e.speaker ? e.speaker.toUpperCase() : t("capture.captions.sourceTag")}
              </span>
            )}
            <span
              dir="auto"
              className={cn(
                e.kind === "translation"
                  ? "text-foreground"
                  : "text-foreground/55",
              )}
            >
              {e.text}
            </span>
          </div>
        ))}
        {interim && (
          <div className="font-mono text-sm italic leading-snug text-foreground/50">
            <span className={langTag}>{t("capture.captions.interimTag")}</span>
            <span dir="auto">{interim}</span>
          </div>
        )}
        {!hasHistory && !interim && (
          <p className="font-mono text-sm text-muted-foreground/40">
            {isLive ? t("capture.captions.awaiting") : ""}
          </p>
        )}
      </div>
    </section>
  );
}
