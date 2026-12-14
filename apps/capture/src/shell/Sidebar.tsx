// The sidebar (spec §2.5, §7.3): Hjem as the fixed first entry, then one entry
// per module WITH a View (plan D3 — a headless module has no route), each with
// its status badge when the module reports busy. Two reserved slots — org at
// the top, user at the bottom — render the wordmark, and the signed-in person
// above the version chip; there is no org model in the client, so the org slot
// is a slot, not a feature.
//
// Shell-owned: everything here arrives as props from Shell.tsx, so this file
// imports no module and calls no service. Copy through `t`.
import type { ReactNode } from "react";
import { HomeIcon } from "lucide-react";
import { cn } from "@arvid/core/lib/utils";
import { StatusBadge } from "@/components/blocks/status-badge";
import type { ModuleId, ModuleStatus, Navigate } from "./contract";
import type { Translate } from "./i18n";
import { HOME_ROUTE_ID, isHomeRoute, type RoutableModule, type Route } from "./navigation";

export function Sidebar({
  modules,
  route,
  navigate,
  statuses,
  appVersion,
  account,
  notice,
  t,
}: {
  /** Already filtered to the modules with a View (navigation.ts). */
  modules: readonly RoutableModule[];
  route: Route;
  navigate: Navigate;
  statuses: ReadonlyMap<ModuleId, ModuleStatus>;
  appVersion: string | undefined;
  /** Rendered first in the user slot — who is signed in. Shell.tsx supplies it. */
  account?: ReactNode;
  /** Rendered in the user slot above the version chip — the update line
   *  (MEE-238). The sidebar does not know what it is; Shell.tsx does. */
  notice?: ReactNode;
  t: Translate;
}) {
  return (
    <nav
      aria-label={t("shell.sidebar.label")}
      className="flex w-52 shrink-0 flex-col border-r border-border/70 bg-sidebar text-sidebar-foreground"
    >
      {/* Reserved org slot (§7.3): the wordmark in v1. */}
      <div data-slot="org" className="px-5 pt-5 pb-4">
        <h1 className="font-mono text-sm font-semibold tracking-tight">{t("shell.wordmark")}</h1>
      </div>

      <ul className="flex flex-col gap-0.5 px-3">
        <li>
          <NavEntry
            active={isHomeRoute(route)}
            onClick={() => navigate({ module: HOME_ROUTE_ID })}
          >
            <HomeIcon aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate">{t("shell.home.title")}</span>
          </NavEntry>
        </li>
        {modules.map((m) => {
          const status = statuses.get(m.id);
          const Icon = m.icon;
          return (
            <li key={m.id}>
              <NavEntry
                active={!isHomeRoute(route) && route.module === m.id}
                onClick={() => navigate({ module: m.id })}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                <span className="truncate">{m.title}</span>
                {/* The badge is the module's own `label` — the same word the
                    session strip and the quit prompt show — so a running
                    meeting is visible from any route (§3.1). */}
                {status?.busy && status.label && (
                  <StatusBadge pending={status.pending} className="ml-auto px-1.5 text-[10px] tracking-[0.12em]">
                    {status.label}
                  </StatusBadge>
                )}
              </NavEntry>
            </li>
          );
        })}
      </ul>

      {/* Reserved user slot (§7.3): the signed-in person and the version chip. Deliberately quiet:
          an operator reporting a bug must be able to read it, but it should
          never compete with the navigation. The DMG version, via getVersion(). */}
      <div data-slot="user" className="mt-auto px-5 pb-4 pt-4">
        {account}
        {notice}
        {appVersion && (
          <span
            className="font-mono text-[11px] tracking-[0.08em] text-muted-foreground/70"
            title={t("shell.sidebar.versionTitle", { version: appVersion })}
          >
            {t("shell.sidebar.version", { version: appVersion })}
          </span>
        )}
      </div>
    </nav>
  );
}

function NavEntry({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
        active
          ? "bg-accent text-accent-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
