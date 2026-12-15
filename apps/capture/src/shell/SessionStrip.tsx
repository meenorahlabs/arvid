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
// Renders NOTHING while no module is busy, so the idle DOM stays quiet. Not
// `role="status"`: the modules' own probes and outputs use that role, and a
// second landmark would collide with them in the accessibility tree.
//
// Shell-owned: fed by props from Shell.tsx. It must never call `useShell()` —
// the layout sits inside the INNERMOST module's services provider, so the hook
// here would bind to whichever module is last in the registry
// (module-boundaries.test.ts scans for it).
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/blocks/status-badge";
import type { ModuleDefinition, ModuleId, ModuleStatus } from "./contract";

export function SessionStrip({
  modules,
  statuses,
}: {
  modules: readonly ModuleDefinition[];
  statuses: ReadonlyMap<ModuleId, ModuleStatus>;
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
      {busy.map(({ module, status }) => (
        <div key={module.id} className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-muted-foreground">
            {module.title}
          </span>
          {status.label && <StatusBadge pending={status.pending}>{status.label}</StatusBadge>}
          {/* Cancel (pending) is quiet; Stop (running) is red, pairing with
              Start's green — the same pair Capture's header used to draw. */}
          {status.stopLabel && (
            <Button variant={status.pending ? "outline" : "destructive"} size="sm" onClick={() => status.stop?.()}>
              {status.stopLabel}
            </Button>
          )}
          {status.notice && <p className="basis-full text-xs text-muted-foreground">{status.notice}</p>}
        </div>
      ))}
    </div>
  );
}
