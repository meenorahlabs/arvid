import type { ReactNode } from "react";
import { cn } from "@arvid/core/lib/utils";

/** The session word as a chip — "starting…", "live", "finalizing" — used by the
 *  shell's Sidebar and SessionStrip and by Capture's Hjem card, so the one
 *  colour rule lives here.
 *
 *  `pending` is deliberately NOT the destructive/red treatment used for a
 *  running session: red reads as "recording", which is the exact misreading
 *  MEE-123 exists to remove (on 2026-08-12 the app sat in `connecting` for
 *  14m38s looking like it was recording). Amber says in-progress-but-not-yet.
 *  The rule used to live in Capture's header, visible only on its own route;
 *  now the badge is visible from every route, so it matters more, not less.
 *  `data-tone` is what the tests pin. */
export function StatusBadge({
  pending = false,
  className,
  children,
}: {
  pending?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      data-slot="status-badge"
      data-tone={pending ? "pending" : "active"}
      className={cn(
        "rounded px-2 py-0.5 font-mono text-[11px] uppercase tracking-[0.15em]",
        pending ? "bg-amber-500/15 text-amber-700" : "bg-destructive/15 text-destructive",
        className,
      )}
    >
      {children}
    </span>
  );
}
