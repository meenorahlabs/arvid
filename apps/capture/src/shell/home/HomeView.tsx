// Hjem (spec §7.2). Shell-owned, not a module: it renders OTHER modules'
// contributions and so reads the registry, which a module may not (rule 1).
// Layout in this order, each row sourced from the registry without knowing any
// module (and `top`, the shell's own next meeting, which Shell hands in, above the cards):
//   1. the one `primaryAction` any module declares (rule 7: at most one) — it
//      navigates; it does not start anything. While this computer is not set up for a
//      meeting, `setup` (the shell's own panel, from useHomeSetup) takes its place and the
//      header's buttons move into it;
//   2. the cards, in registry order then declaration order. Each card renders
//      inside its module's own services provider, and Shell.tsx mounts Hjem
//      under every Activity, so a card reads its module's context with no
//      prop from the shell — the shell knows `HomeCard`, never a module's
//      context. Cards read in-memory state only; nothing on Hjem touches the
//      disk in v1 (§13, decision 3);
//   3. the Claude card, the shell's own row, opening the plugin page with the
//      opener Shell gives it.
// Tasks and upcoming meetings from the reference design are not rendered:
// there is no data source for either in the client (§7.2, §12).
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PluginHint } from "@/components/blocks/plugin-hint";
import type { ModuleDefinition, ModuleId, Navigate } from "../contract";
import type { Translate } from "../i18n";
import { ShellServicesProvider, type ShellServices } from "../services";

export function HomeView({
  modules,
  navigate,
  servicesFor,
  t,
  onOpenPlugin,
  top,
  setup,
}: {
  modules: readonly ModuleDefinition[];
  navigate: Navigate;
  /** The per-module services value Shell.tsx built — a card must see ITS
   *  module's `reportStatus`, not whichever Activity happens to be innermost. */
  servicesFor: (id: ModuleId) => ShellServices;
  t: Translate;
  /** Opens the plugin's page: Settings' one opener, handed down by Shell. */
  onOpenPlugin: () => void;
  /** The shell's own row above the cards (the next meeting from the calendar); Home only places it. */
  top?: ReactNode;
  /** The setup panel around the header's buttons, while something stands before a meeting; null or absent otherwise. */
  setup?: ((buttons: ReactNode) => ReactNode) | null;
}) {
  const primary = modules.find((m) => m.home?.primaryAction !== undefined);
  const actions = modules.flatMap((m) => (m.home?.actions ?? []).map((Action, i) => ({ module: m, Action, key: `${m.id}/${i}` })));
  const cards = modules.flatMap((m) => (m.home?.cards ?? []).map((card) => ({ module: m, card })));

  const buttons = (
    <div className="flex items-center gap-2">
      {actions.map(({ module, Action, key }) => (
        <ShellServicesProvider key={key} value={servicesFor(module.id)}>
          <Action />
        </ShellServicesProvider>
      ))}
      {primary?.home?.primaryAction && (
        // Green, the same treatment as Capture's real Start: it leads there.
        <Button
          className="bg-go text-white hover:bg-go/90"
          onClick={() => primary.home!.primaryAction!.onInvoke(navigate)}
        >
          {t(primary.home.primaryAction.label)}
        </Button>
      )}
    </div>
  );

  return (
    <div className="flex h-full flex-col gap-8 overflow-y-auto px-8 py-8">
      <header className="flex items-center justify-between gap-6">
        <h2 className="font-display text-2xl font-medium tracking-tight text-foreground">
          {t("shell.home.title")}
        </h2>
        {!setup && buttons}
      </header>

      {setup?.(buttons)}

      {top}

      {cards.length > 0 && (
        <section
          data-slot="home-cards"
          className="grid grid-cols-[repeat(auto-fill,minmax(304px,1fr))] items-start gap-5"
        >
          {cards.map(({ module, card }) => {
            const Card = card.Component;
            return (
              <ShellServicesProvider key={`${module.id}/${card.id}`} value={servicesFor(module.id)}>
                <Card />
              </ShellServicesProvider>
            );
          })}
        </section>
      )}

      <PluginHint link={t("shell.home.pluginLink")} onOpen={onOpenPlugin} />
    </div>
  );
}
