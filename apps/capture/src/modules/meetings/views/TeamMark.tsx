// The team mark: one small pale slate pill with the two-person icon, first on a meeting's date line. A colleague's names
// them (the email only without a name); the person's own reads "Shared". The pill's words are hidden from screen readers,
// which get the one sentence (also the hover title) instead. It is never focusable: it sits inside the row's button.
import { UsersRoundIcon } from "lucide-react";
import type { Translate } from "@/shell/services";

export type TeamMarkWho = { kind: "colleague"; name: string | null; email: string } | { kind: "shared" };

export function TeamMark({ who, t }: { who: TeamMarkWho; t: Translate }) {
  const words = who.kind === "colleague" ? (who.name ?? who.email) : t("meetings.whose.shared");
  const sentence =
    who.kind === "colleague"
      ? t("meetings.whose.sharedBy", { who: who.name ? `${who.name} · ${who.email}` : who.email })
      : t("meetings.team.shared");
  return (
    <span
      data-slot="team-mark"
      title={sentence}
      className="mr-1.5 inline-flex items-center gap-1 rounded-full border border-[#314753]/20 bg-[#314753]/10 px-1.5 text-xs font-medium text-[#314753] whitespace-nowrap align-middle"
    >
      <UsersRoundIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span aria-hidden="true">{words}</span>
      <span className="sr-only">{sentence}</span>
    </span>
  );
}
