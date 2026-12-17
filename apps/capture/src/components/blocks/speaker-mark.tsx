import { cn } from "@arvid/core/lib/utils";

export type Speaker = "you" | "them";

const TONE: Record<Speaker, string> = {
  you: "text-[#12645e]",
  them: "text-[#4b598a]",
};

export function SpeakerMark({ speaker, label, className }: { speaker: Speaker; label: string; className?: string }) {
  return (
    <span
      data-slot="speaker-mark"
      data-speaker={speaker}
      className={cn("text-xs font-semibold leading-5", TONE[speaker], className)}
    >
      {label}
    </span>
  );
}
