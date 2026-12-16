// Who said a line: a small coloured mark before the words, "You" or "Them". The colours are the level meters' (the
// microphone's bar is the brand fill, the call's bar blue), so a person who has watched the meters knows the mark at
// once. Pure display, shared by every view that shows a meeting's lines (live text, a meeting's page, the panel): the
// word comes in as a prop, so a secondary window's bundle can use it without the shell's services.
import { cn } from "@arvid/core/lib/utils";

export type Speaker = "you" | "them";

const TONE: Record<Speaker, string> = {
  you: "bg-primary text-primary-foreground",
  them: "bg-blue-600 text-white",
};

export function SpeakerMark({ speaker, label, className }: { speaker: Speaker; label: string; className?: string }) {
  return (
    <span
      data-slot="speaker-mark"
      data-speaker={speaker}
      className={cn("inline-flex shrink-0 items-center rounded px-1.5 py-px text-xs font-medium leading-5", TONE[speaker], className)}
    >
      {label}
    </span>
  );
}
