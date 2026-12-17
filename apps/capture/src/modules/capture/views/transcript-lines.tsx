import { cn } from "@arvid/core/lib/utils";
import { SpeakerMark } from "@/components/blocks/speaker-mark";
import type { PanelLine } from "@/modules/capture/lib/panelBridge";
import type { Translate } from "@/shell/services";

// Group consecutive sentences so the label stays visible as a long turn scrolls.
// A translation can arrive late. Give it its own language row without assigning
// it to the last speaker or restarting that speaker's turn.
function rows(lines: readonly PanelLine[]) {
  const groups: { first: PanelLine; sentences: string[]; showSpeaker: boolean }[] = [];
  let previous: PanelLine["speaker"];
  for (const line of lines) {
    const last = groups[groups.length - 1];
    const speaker = line.kind === "source" ? line.speaker : undefined;
    if (speaker && last?.first.kind === "source" && last.first.speaker === speaker) {
      last.sentences.push(line.text);
    } else {
      groups.push({ first: line, sentences: [line.text], showSpeaker: !!speaker && previous !== speaker });
    }
    if (line.kind === "source") previous = speaker;
  }
  return groups;
}

export function TranscriptLines({ lines, t, panel = false }: {
  lines: readonly PanelLine[];
  t: Translate;
  panel?: boolean;
}) {
  const translated = lines.some((line) => line.kind === "translation");
  return rows(lines).map(({ first, sentences, showSpeaker }, i) => {
    const speaker = first.kind === "source" ? first.speaker : undefined;
    const tone = translated && first.kind === "source" ? "text-foreground/55" : "text-foreground";
    return (
      <div
        key={`${first.ts}-${i}`}
        className={cn(
          "grid first:mt-0",
          panel ? "grid-cols-[34px_1fr] gap-2 text-[13.5px] leading-5" : "grid-cols-[40px_1fr] gap-2.5 text-[15px] leading-[1.52]",
          showSpeaker ? (panel ? "mt-2.5" : "mt-3.5") : "mt-1",
          !speaker && first.kind === "source" && "grid-cols-[auto_1fr]",
        )}
      >
        {speaker ? showSpeaker && (
          <SpeakerMark
            speaker={speaker}
            label={t(speaker === "you" ? "capture.captions.you" : "capture.captions.them")}
            className={cn("sticky top-0 self-start", !panel && "text-[12.5px] leading-[inherit]")}
          />
        ) : (
          <span className="wrap-anywhere text-xs leading-[inherit] text-muted-foreground">
            {first.kind === "translation" && first.lang ? first.lang : t(panel ? "capture.panel.sourceTag" : "capture.captions.sourceTag")}
          </span>
        )}
        <div className="col-start-2 min-w-0 space-y-0.5 wrap-anywhere">
          {sentences.map((text, j) => <div key={j} dir="auto" className={tone}>{text}</div>)}
        </div>
      </div>
    );
  });
}
