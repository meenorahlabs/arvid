// The session strip (spec §2.5, §3.3): the persistent top strip that carries
// every busy module's label and its stop control wherever the user is. It
// replaces the session half of Capture's old header (App.tsx:868-885 — the
// starting/live badge with Cancel/Stop), which was only visible on Capture's
// own route; once navigation exists the user must be able to see and end a
// running meeting from Hjem or any other module (§3.1).
//
// Fed entirely by `ModuleStatus` (spec §3.2): the label is the module's, the
// control's copy is the module's `stopLabel` ("Stop" / "Cancel" — the module
// knows which phase it is in, the shell does not), and pressing it calls the
// module's `stop`. A busy module that reports no `stopLabel` is finishing on
// its own (Capture's post-meeting drain): the label shows, no button.
//
// it is also the recording line. A module that reports `startedAt` (and
// is not pending) gets a red dot and the time counting from it, then its
// `name`, then each side it reports in `health` as a dot with the module's
// own words ("Your mic", "Call audio"), then Stop. A `warning` (a side that
// dropped out) shows under it as one sentence. The strip still knows no
// module: it draws what is reported, and the module decides every state.
//
// Renders NOTHING while no module is busy, so the idle DOM stays quiet. Not
// `role="status"`: the modules' own probes and outputs use that role, and a
// second landmark would collide with them in the accessibility tree.
//
// Shell-owned: fed by props from Shell.tsx. It must never call `useShell()` —
// the layout sits inside the INNERMOST module's services provider, so the hook
// here would bind to whichever module is last in the registry
// (module-boundaries.test.ts scans for it).
import { useEffect, useState, type ReactNode } from "react";
import { formatDuration } from "@arvid/core/lib/transcript";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/blocks/status-badge";
import { LegDot } from "@/components/blocks/leg-status-dot";
import type { ModuleDefinition, ModuleId, ModuleStatus } from "./contract";
import type { Translate } from "./i18n";

/** The time since `since` (epoch ms), counting once a second. */
function Elapsed({ since }: { since: number }) {
  const seconds = () => Math.max(0, Math.round((Date.now() - since) / 1000));
  const [elapsed, setElapsed] = useState(seconds);
  useEffect(() => {
    setElapsed(seconds());
    const id = setInterval(() => setElapsed(seconds()), 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [since]);
  return <span data-slot="session-time" className="font-mono text-xs tabular-nums text-foreground">{formatDuration(elapsed)}</span>;
}

export function SessionStrip({
  modules,
  statuses,
  t,
  parts,
}: {
  modules: readonly ModuleDefinition[];
  statuses: ReadonlyMap<ModuleId, ModuleStatus>;
  /** Each busy module's strip part, already inside its own services provider; drawn as one group on the notice's line. */
  parts?: ReadonlyMap<ModuleId, ReactNode>;
  /** For the module's title, a word key. */
  t: Translate;
}) {
  const busy = modules
    .map((m) => ({ module: m, status: statuses.get(m.id) }))
    .filter((e): e is { module: ModuleDefinition; status: ModuleStatus } => e.status?.busy === true);
  if (busy.length === 0) return null;

  return (
    <div
      data-slot="session-strip"
      className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-b border-border/70 px-6 py-2"
    >
      {busy.map(({ module, status }) => {
        const running = status.startedAt !== undefined && !status.pending;
        return (
          <div key={module.id} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            {running ? (
              <span data-slot="session-recording" aria-hidden="true" className="size-2 shrink-0 rounded-full bg-destructive motion-safe:animate-pulse" />
            ) : (
              <span className="text-xs text-muted-foreground">{t(module.title)}</span>
            )}
            {status.label && <StatusBadge pending={status.pending}>{status.label}</StatusBadge>}
            {running && <Elapsed since={status.startedAt!} />}
            {status.name && (
              <span data-slot="session-name" className="min-w-0 max-w-[40ch] truncate text-sm text-foreground" title={status.name}>
                {status.name}
              </span>
            )}
            {status.health && status.health.length > 0 && (
              <span className="ml-auto flex items-center gap-3">
                {status.health.map((h) => (
                  <span key={h.id} data-slot="session-health" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <LegDot side={h.id} state={h.state} name={h.label} />
                    <span aria-hidden="true">{h.label}</span>
                  </span>
                ))}
              </span>
            )}
            {/* Cancel (pending) is quiet; Stop (running) is red, pairing with
                Start's green — the same pair Capture's header used to draw. */}
            {status.stopLabel && (
              <Button
                variant={status.pending ? "outline" : "destructive"}
                size="sm"
                className={status.health && status.health.length > 0 ? undefined : "ml-auto"}
                onClick={() => status.stop?.()}
              >
                {status.stopLabel}
              </Button>
            )}
            {status.warning && (
              <p data-slot="session-warning" role="alert" className="basis-full text-xs text-amber-700">{status.warning}</p>
            )}
            {(status.notice || parts?.get(module.id)) && (
              <div data-slot="session-notice-line" className="flex basis-full flex-wrap items-center gap-x-6 gap-y-1">
                {status.notice && <p className="min-w-0 text-xs text-muted-foreground">{status.notice}</p>}
                {parts?.get(module.id) && (
                  <div data-slot="session-part" className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 empty:hidden">
                    {parts.get(module.id)}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
