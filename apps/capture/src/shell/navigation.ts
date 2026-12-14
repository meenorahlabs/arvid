// Route state (spec §3.4). No router library: the route is `{ module, params? }`
// in shell state and `navigate` is a service. Adding react-router later is a
// change inside this file.
//
// Default route = Hjem (plan D6, flipped in P5 now that Hjem has content). No
// restore across launches: a meeting can never be running at launch, and Hjem
// is the reference design's landing.
import type { ModuleDefinition, ModuleId } from "./contract";

export interface Route {
  module: ModuleId;
  /** A one-shot REQUEST to the module, not route truth: Hjem's primary action
   *  sends `{ view: "live" }` and Capture's View selects that tab, but a later
   *  tab click does not write back here, so `params` can lag what is shown.
   *  A future consumer (⌘K, a back button) must not read it as state. */
  params?: Record<string, string>;
}

/** Hjem is shell-owned, not a module (spec §2.5) — it renders other modules'
 *  contributions and so must read the registry, which a module may not. It
 *  still needs a route id so `navigate` and the Sidebar treat it like any
 *  other destination; this id is reserved (registry.test.ts: no module may
 *  claim it). */
export const HOME_ROUTE_ID: ModuleId = "home";

export const DEFAULT_ROUTE: Route = { module: HOME_ROUTE_ID };

export function isHomeRoute(route: Route): boolean {
  return route.module === HOME_ROUTE_ID;
}

export type RoutableModule = ModuleDefinition & { View: NonNullable<ModuleDefinition["View"]> };

/** The modules that can be routed to — the ones with a View (plan D3). The
 *  Sidebar lists exactly these (after Hjem) and nothing else. */
export function routableModules(modules: readonly ModuleDefinition[]): RoutableModule[] {
  return modules.filter((m): m is RoutableModule => m.View !== undefined);
}
