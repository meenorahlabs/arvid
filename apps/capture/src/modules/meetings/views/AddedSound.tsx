// One line of an added recording's transcript on a meeting's page: its time as plain text, then its words.
import { cn } from "@arvid/core/lib/utils";

export function TimedRow({ n, time, text, on }: { n: number; time: string; text: string; on: boolean }) {
  return (
    <div data-line={n} className={cn("-ml-2.5 flex max-w-[88ch] gap-3 border-l-2 border-transparent py-px pl-2 text-sm leading-6", on && "border-primary bg-primary/10")}>
      <span className="h-6 flex-none font-mono text-xs leading-6 text-muted-foreground">{time}</span>
      <span dir="auto" className="text-foreground">{on ? <mark className="bg-transparent text-inherit">{text}</mark> : text}</span>
    </div>
  );
}
