import { useEffect, useRef, useState } from "react";
import { Label } from "@/components/ui/label";
import { SpeakerMark } from "@/components/blocks/speaker-mark";
import { cn } from "@arvid/core/lib/utils";
import { useShell } from "@/shell/services";
import type { Captions } from "../activity/context";

const sectionLabel =
  "block text-xs font-medium text-muted-foreground";

const langTag =
  " text-xs text-muted-foreground/60";

/** How close to the bottom (px) still counts as "at the newest line": a few pixels of rounding or a half-line must not
 *  stop the list from following. */
const AT_BOTTOM_PX = 24;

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
  // With a translation the translated line is the one to read and the original sits back; without one the original is
  // all there is, so it reads at full strength.
  const translated = captions.history.some((e) => e.kind === "translation");

  // Follow the newest line only while the person is at the bottom. Scrolled up to read something said earlier, the text
  // stays where it is and "Latest" brings them back. A ref, not state, decides: the scroll handler and the effect run in
  // the same frame as a new line, and a state update would come one render late.
  const following = useRef(true);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const toLatest = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    following.current = true;
    setAwayFromLatest(false);
  };
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM_PX;
    setAwayFromLatest(!following.current);
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [captions.history.length, interim]);

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3">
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
      {/* The column takes the whole height beside the notes; this list is
          what scrolls, so the title and the banner stay put. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        data-slot="captions-scroll"
        onScroll={onScroll}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1"
      >
        {captions.history.map((e, i) => (
          <div key={`${e.ts}-${i}`} className="flex items-baseline gap-2 text-[15px] leading-relaxed">
            {e.kind === "translation" && e.lang ? (
              <span className={langTag}>{e.lang}</span>
            ) : e.speaker === "you" || e.speaker === "them" ? (
              // Dual-capture source lines show who spoke, in the meters' colours.
              <SpeakerMark speaker={e.speaker} label={t(e.speaker === "you" ? "capture.captions.you" : "capture.captions.them")} />
            ) : (
              // A single-stream meeting shows the usual "original" tag.
              <span className={langTag}>{t("capture.captions.sourceTag")}</span>
            )}
            <span
              dir="auto"
              className={cn(
                e.kind === "translation" || !translated
                  ? "text-foreground"
                  : "text-foreground/55",
              )}
            >
              {e.text}
            </span>
          </div>
        ))}
        {interim && (
          <div className="flex items-baseline gap-2 text-[15px] italic leading-relaxed text-foreground/50">
            <span className={langTag}>{t("capture.captions.interimTag")}</span>
            <span dir="auto">{interim}</span>
          </div>
        )}
        {!hasHistory && !interim && (
          <p className="text-sm text-muted-foreground/60">
            {isLive ? t("capture.captions.awaiting") : ""}
          </p>
        )}
      </div>
      {awayFromLatest && (
        <button
          type="button"
          onClick={toLatest}
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-foreground shadow-sm hover:bg-muted"
        >
          {t("capture.captions.latest")}
        </button>
      )}
      </div>
    </section>
  );
}
