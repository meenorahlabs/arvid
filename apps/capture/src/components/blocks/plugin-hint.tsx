// The Claude hint, one quiet block in two forms: a card at the bottom of Home and one muted line under the Meetings
// search box. Pure display: the words and the one action come in as props; it opens nothing itself and holds no address.
import { useId } from "react";
import { MessageSquareText } from "lucide-react";

type Props =
  | { form: "card"; title: string; text: string; link: string; onOpen: () => void }
  | { form: "line"; link: string; onOpen: () => void; className?: string };

export function PluginHint(props: Props) {
  const titleId = useId();
  if (props.form === "line") {
    return (
      <p data-slot="plugin-hint" data-form="line" className={props.className}>
        <button type="button" onClick={props.onOpen} className="text-xs text-muted-foreground hover:underline">
          {props.link}
        </button>
      </p>
    );
  }
  return (
    <aside
      data-slot="plugin-hint"
      data-form="card"
      aria-labelledby={titleId}
      className="grid max-w-[300px] grid-cols-[auto_1fr] gap-x-2.5 rounded-xl border border-border/70 bg-card px-4 py-3.5"
    >
      <MessageSquareText aria-hidden="true" className="mt-0.5 size-4 text-[#314753]" />
      <div>
        <h3 id={titleId} className="text-sm font-medium text-foreground">{props.title}</h3>
        <p className="mt-1 text-[13px] leading-[1.45] text-muted-foreground">{props.text}</p>
        <button
          type="button"
          onClick={props.onOpen}
          className="mt-2 text-[13px] font-medium text-[#314753] hover:underline"
        >
          {props.link}
        </button>
      </div>
    </aside>
  );
}
