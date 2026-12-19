// The sidebar (spec §2.5, §7.3): Hjem as the fixed first entry, then one entry
// per module WITH a View (plan D3 — a headless module has no route), each with
// its status badge when the module reports busy. Two reserved slots — org at
// the top, user at the bottom — render the wordmark, and the signed-in person
// above the version chip; there is no org model in the client, so the org slot
// is a slot, not a feature. A Settings row sits in its own slot before the user
// slot: a way into a window, never a screen, so it never takes the pill.
//
// Shell-owned: everything here arrives as props from Shell.tsx, so this file
// imports no module and calls no service. Copy through `t`.
import type { ReactNode } from "react";
import { HomeIcon, SettingsIcon } from "lucide-react";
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
  onOpenSettings,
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
  /** Opens Settings at the section it showed last in this run, Account first,
   *  as ⌘, does; called with nothing. */
  onOpenSettings: () => void;
}) {
  return (
    <nav
      aria-label={t("shell.sidebar.label")}
      className="relative z-10 flex w-56 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-[2px_0_12px_rgba(40,35,25,.06)]"
    >
      {/* Reserved org slot (§7.3): the mark and the wordmark in v1. */}
      <div data-slot="org" className="flex items-center gap-2.5 px-5 pt-5 pb-4">
        <span
          aria-hidden="true"
          className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-sidebar-primary font-display text-base font-medium text-sidebar-primary-foreground"
        >
          {t("shell.wordmark").charAt(0)}
        </span>
        <h1 className="font-display text-[22px] font-medium text-sidebar-accent-foreground">{t("shell.wordmark")}</h1>
      </div>

      <ul className="flex flex-col gap-[3px] px-3">
        <li>
          <NavEntry
            active={isHomeRoute(route)}
            onClick={() => navigate({ module: HOME_ROUTE_ID })}
          >
            <HomeIcon aria-hidden="true" className="size-[18px] shrink-0" />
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
                <Icon aria-hidden="true" className="size-[18px] shrink-0" />
                <span className="truncate">{t(m.title)}</span>
                {/* The badge is the module's own `label` — the same word the
                    session strip and the quit prompt show — so a running
                    meeting is visible from any route (§3.1). */}
                {status?.busy && status.label && (
                  <StatusBadge pending={status.pending} className="ml-auto rounded-full px-2 py-px text-xs font-semibold">
                    {status.label}
                  </StatusBadge>
                )}
              </NavEntry>
            </li>
          );
        })}
      </ul>

      <div className="mt-auto border-t border-sidebar-border px-3 pt-3 pb-4">
        <div data-slot="settings">
          <NavEntry active={false} onClick={() => onOpenSettings()}>
            <SettingsIcon aria-hidden="true" className="size-[18px] shrink-0" />
            <span className="truncate">{t("shell.settings.title")}</span>
          </NavEntry>
        </div>

        {/* Reserved user slot (§7.3): the signed-in person and the version chip. The DMG version, via getVersion(). */}
        <div data-slot="user" className="px-2.5 pt-2">
          {account}
          {notice}
          {appVersion && (
            <span
              className="mt-2 block text-xs text-muted-foreground"
              title={t("shell.sidebar.versionTitle", { version: appVersion })}
            >
              {t("shell.sidebar.version", { version: appVersion })}
            </span>
          )}
        </div>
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
        "flex w-full items-center gap-[11px] rounded-[8px] px-2.5 py-[9px] text-left text-[14.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring",
        active
          ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-accent/60",
      )}
    >
      {children}
    </button>
  );
}
