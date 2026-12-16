// The meeting page's row of jumps to its parts, under the page's own sticky header: Summary, Notes, Images (with how
// many) and Transcript, each only when the meeting has it. A jump scrolls the page's own scroll area (PageScroll) so the
// part starts just under the header, which stays where it is.
import type { RefObject } from "react";
import { useShell } from "@/shell/services";

export type Part = "summary" | "notes" | "visual" | "transcript";
export const PARTS: readonly Part[] = ["summary", "notes", "visual", "transcript"];

const KEY = { summary: "meetings.file.summary", notes: "meetings.file.notes", visual: "meetings.file.images", transcript: "meetings.file.transcript" } as const;

/** Scrolls the page's scroll area to the first part of this kind, just under the sticky header. */
export function jumpTo(root: HTMLElement | null, header: HTMLElement | null, part: Part) {
  const target = root?.querySelector<HTMLElement>(`[data-source="${part}"]`);
  const area = root?.closest<HTMLElement>("[data-near-root]");
  if (!target || !area) return;
  const top = area.scrollTop + target.getBoundingClientRect().top - area.getBoundingClientRect().top - (header?.offsetHeight ?? 0);
  area.scrollTo({ top: Math.max(0, top) });
}

export function JumpRow({ parts, images, root, header }: {
  parts: readonly Part[];
  /** How many images the meeting has, once read; null before. */
  images: number | null;
  root: RefObject<HTMLElement | null>;
  header: RefObject<HTMLElement | null>;
}) {
  const { t } = useShell();
  if (parts.length < 2) return null;
  return (
    <nav aria-label={t("meetings.page.parts")} className="flex flex-wrap gap-1 pt-2">
      {parts.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => jumpTo(root.current, header.current, p)}
          className="rounded-full border border-border/70 px-3 py-1 text-xs text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t(KEY[p])}{p === "visual" && images !== null ? ` ${images}` : ""}
        </button>
      ))}
    </nav>
  );
}
