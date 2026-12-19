// The ONLY shell file a module may import, together with `src/shell/services.tsx`
// (rule 3 of arvid-shell-spec.md §2.4, enforced by
// tests/unit/shell/module-boundaries.test.ts). Types only — no runtime code, no
// React state, nothing to mock. Spec: §2.2.
import type { ComponentType, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { MessageKey } from "./i18n";

/** Stable, lowercase: "capture". Doubles as the module's route name. The id
 *  `home` is reserved for the shell's own Hjem route (navigation.ts). */
export type ModuleId = string;

/** One of the shell's Settings sections; their order and words live in `settings/sections.ts`. */
export type SettingsSectionId = "account" | "team" | "meetings" | "calendar" | "assistants" | "language" | "advanced";

/** What the shell hands a routed View: the route's params, if the navigation
 *  that landed here carried any (§3.4 — `params.view` lets Hjem's primary
 *  action or a later ⌘K deep-link into a module's own sub-navigation). */
export interface ViewProps {
  params?: Readonly<Record<string, string>>;
}

export interface ModuleDefinition {
  id: ModuleId;
  /** Sidebar label, a `MessageKey` ("capture.title" reads "Meeting"). The
   *  quit prompt, the sidebar and the session strip render it through `t`, so
   *  it follows the locale like every other word; the module id stays as it
   *  is. */
  title: MessageKey;
  /** lucide-react is already a dependency. */
  icon: LucideIcon;
  /** The main-area UI, mounted only while this module is the current route.
   *  Optional (plan D3): a module without a View has no route. Two rules
   *  follow, both pinned by registry.test.ts — the Sidebar lists only modules
   *  that have a View, and a module declaring `home.primaryAction` must have
   *  one (it is a navigation target). */
  View?: ComponentType<ViewProps>;
  /** Headless; mounted once, above the router, for the app's lifetime. Owns
   *  every resource whose unmount would be a loss, renders only a context
   *  provider, and may report status through `useShell().reportStatus`. */
  Activity?: ComponentType<{ children: ReactNode }>;
  home?: {
    /** Dashboard contributions; the shell lays them out in order. */
    cards?: readonly HomeCard[];
    /** At most ONE module may declare this (registry test). */
    primaryAction?: PrimaryAction;
    /** Quieter buttons beside the primary action, to its left. Each renders inside the module's own services, and may render nothing. */
    actions?: readonly ComponentType[];
  };
  /** `$DOCUMENT/<root>/**` — mirrored in `src-tauri/capabilities/default.json`
   *  (rule 6; registry.test.ts and capabilities.test.ts fail if they drift).
   *  `arvid-<id>` (§5.2); registry.test.ts enforces the rule, including the
   *  capture exception, so the type does not. */
  storage?: {
    root: string;
    /** The folder under Documents that holds the module's meetings, which
     *  Settings shows and opens. */
    meetings?: string;
  };
  /** Tauri windows this module's Activity drives. */
  windows?: readonly SecondaryWindow[];
  // Reserved for later shell features. Typed so module #2 can fill them
  // without a contract change; unread by the v1 shell.
  /** ⌘K entries. */
  commands?: () => readonly Command[];
  /** Right-hand agent panel. */
  agent?: AgentContribution;
  /** LIVE, unlike its two neighbours. A control the shell renders at the
   *  bottom of the main column on EVERY route — Arvid Help's question field
   *  (MEE-236) — inside this module's services provider and, like a Hjem card,
   *  inside every Activity's subtree, so it reads its own module's context
   *  with no prop from the shell (§7.3, `agent`'s sibling). At most ONE module
   *  may declare it (registry.test.ts). */
  bar?: { Component: ComponentType };
  /** A part the shell draws on the session strip's second line while the module
   *  is busy, inside this module's services provider and inside every
   *  Activity's subtree. At most ONE module may declare it (registry.test.ts). */
  strip?: { Component: ComponentType };
  /** The module's part of Settings: one part, in the section it names. Mounted
   *  only while Settings is open, inside this module's services provider and not
   *  inside its Activity, in registry order after the section's own parts, as a
   *  Hjem card is. A module cannot add an entry to the list of sections. */
  settings?: { Section: ComponentType; section: SettingsSectionId };
}

export interface ModuleStatus {
  /** `busy` means the process must not exit and the main window must not be
   *  destroyed without asking; it promises the module no visible surface — a
   *  module needing one declares a window. */
  busy: boolean;
  /** "live", "starting…", "finalizing" — for the sidebar badge and the
   *  session strip, shown beside the module's title. */
  label?: string;
  /** Busy, but not yet doing what the user asked for — connecting, warming
   *  up. The shell shows a pending module as in-progress (amber), never with
   *  the live treatment (red): red reads as "recording" (MEE-123). Omit or
   *  false once the resource is genuinely running. */
  pending?: boolean;
  /** The module's live resource depends on the current gateway URL. */
  gatewayLocked?: boolean;
  /** What the shell calls after the user confirms quit. */
  stop?: () => void;
  /** The module's copy for a user-facing control that calls `stop` NOW —
   *  "Stop", or "Cancel" while a start is still in flight (the module knows
   *  which; the shell does not). Rendered in the session strip beside the
   *  label. Omit it when the module is busy finishing but there is nothing
   *  left for the user to end: the strip then shows the label alone. `stop`
   *  itself is unaffected — the quit flow calls it regardless. */
  stopLabel?: string;
  /** Something typed is not saved yet: the whole sentence the quit question says (it names the thing). Absent when nothing waits. */
  unsaved?: string;
  /** One sentence the session strip shows under the module's label while it is busy; absent when there is nothing to say. */
  notice?: string;
  /** When what runs began (epoch ms): the session strip counts the time from it. Absent until it really runs. */
  startedAt?: number;
  /** The name of what runs (a meeting's name), shown in the session strip; absent when it has none. */
  name?: string;
  /** Whether each source of what runs is getting through, in the module's words and order ("Your mic", "Call audio"). */
  health?: readonly SideHealth[];
  /** One sentence the session strip shows as a warning while something is wrong (a side dropped out); absent when all is well. */
  warning?: string;
}

/** One source of what a module runs and how it is doing: `ok`, `degraded` (partly heard), `muted` (silenced by the
 *  system) or `down` (not getting through). The module decides the state; the shell only draws it. */
export interface SideHealth {
  id: string;
  label: string;
  state: "ok" | "degraded" | "muted" | "down";
}

export interface HomeCard {
  id: string;
  /** Rendered by Hjem inside the module's own Activity subtree and services
   *  provider, so it reads its module's context with no prop from the shell. */
  Component: ComponentType;
}

export interface PrimaryAction {
  /** A key in the module's own `<id>.*` copy; Hjem renders it through `t`. */
  label: MessageKey;
  /** `how` is `"record"` when the meeting-detected card's "Start recording" asked: the module opens its setup box
   *  with the calendar's event applied, as it does without it. */
  onInvoke: (nav: Navigate, how?: "record") => void;
}

/** e.g. `{ label: "panel", sourceDir: "modules/capture/panel" }`. `label` is
 *  the Tauri window label and names its capability file,
 *  `src-tauri/capabilities/<label>.json` (§4.2); `sourceDir` is relative to
 *  `src/` and is subject to the secondary-window import guard (rule 5). */
export interface SecondaryWindow {
  label: string;
  sourceDir: string;
}

export type Navigate = (to: { module: ModuleId; params?: Record<string, string> }) => void;

/** Reserved for ⌘K (§7.3). */
export interface Command {
  id: string;
  label: string;
  run: (nav: Navigate) => void;
}

/** Reserved for the right-hand agent panel (§7.3). */
export interface AgentContribution {
  Component: ComponentType;
}

// ---- The meeting bus (MEE-236) ----------------------------------------------
// Rule 2 forbids a module importing another, so what the module that RUNS the
// meeting knows reaches the module that ASKS about it through the shell:
// `ShellServices.meeting`, one `MeetingService` for the app's lifetime
// (shell/meeting.ts makes it; Shell.tsx hands the same object to every module).

/** The running meeting as other modules may know it (MEE-236). Published by the
 *  Capture module's Activity through `ShellServices.meeting`; null when no
 *  caption stream is open. */
export interface MeetingRef {
  eventId: string;
  folderName: string;
  /** ISO */
  startedAt: string;
  /** Arvid Help is on for this meeting (the create response's `assist`). */
  assistEnabled: boolean;
}

/** A frame off the meeting's caption stream that another module may consume.
 *  `type` is the wire type; the rest is the frame. Capture publishes `assist`
 *  frames today; nothing else is promised. */
export interface MeetingFrame {
  type: string;
  [key: string]: unknown;
}

/** Whether this computer is connected to the Arvid account, for a module that shows a "not connected" line: the
 *  shell's own connect (Settings → Account) behind one button. `none` is every setup without an account website
 *  (the team build, a key file, an own cloud), where there is nothing to connect. */
export type AccountConnectState = "none" | "notConnected" | "connecting" | "connected";
export interface AccountConnectService {
  state: AccountConnectState;
  /** The account website's short name (`arvid.help`), or null; never the full address. */
  site: string | null;
  /** Starts the same connect as Settings: the browser opens the account's website. */
  connect: () => void;
  /** Stops waiting for the browser, as Settings' Cancel. */
  cancel: () => void;
}

export interface MeetingService {
  getCurrent(): MeetingRef | null;
  /** Fires on a CHANGE of the current meeting — compared by field, so the
   *  meeting module may set it on every render. Returns the unsubscribe. No
   *  replay: a new subscriber hears only the NEXT change — read `getCurrent()`
   *  first. The pair is exactly `useSyncExternalStore`'s shape, which also
   *  closes the mount race; a View or Hjem card mounted mid-meeting must use
   *  it. */
  subscribeCurrent(handler: (ref: MeetingRef | null) => void): () => void;
  /** Every published frame. Returns the unsubscribe. */
  subscribe(handler: (frame: MeetingFrame) => void): () => void;
  /** The meeting module's side. Any other caller is a bug. */
  setCurrent(ref: MeetingRef | null): void;
  publish(frame: MeetingFrame): void;
  /** Ask the meeting module to sync one folder under its events root now (a
   *  standalone ask's folder). A no-op until the meeting module registers. */
  syncFolder(folderName: string): void;
  /** The meeting module's side: one syncer at a time, the last registered
   *  wins. Returns the unregister. */
  registerSyncer(fn: (folderName: string) => void): () => void;
  /** The files added as sound files, which the Capture module registers; null while nothing is registered (the team build). */
  addedFiles(): AddedFilesService | null;
  /** Capture's side: one service at a time, the last registered wins. Returns the unregister, which clears the slot only
   *  while it still holds this service. */
  registerAddedFiles(service: AddedFilesService): () => void;
  /** The meeting module's side: a folder it wrote outside a live meeting (an
   *  import) is complete. Any other caller is a bug. Neither a change of the
   *  current meeting nor a frame. */
  folderComplete(folderName: string): void;
  /** Every completed folder. Returns the unsubscribe; a handler that throws is
   *  reported and skipped like the others. */
  subscribeFolderComplete(handler: (folderName: string) => void): () => void;
  /** The meeting module's side: a pass that copies meetings to the company's storage has ended, whatever its result.
   *  Any other caller is a bug. */
  passEnded(): void;
  /** Every ended pass. Returns the unsubscribe; a handler that throws is reported and skipped like the others. */
  subscribePassEnded(handler: () => void): () => void;
}

// ---- Added sound files ----------------------------------------------------------
// What the module that writes an added sound file tells about it. The Meetings module reads these through the shell
// too, so the types live here.

/** Why an added file stopped. `again` of the state says whether pressing Try again can help. */
export type AddedWhy =
  | "credits" | "payer" | "payment_due" | "busy" | "not_connected" | "paused" | "not_offered" | "kind" | "too_large" | "too_long"
  | "language" | "unreadable" | "no_speech" | "unreachable" | "offline" | "failed" | "unsure" | "none_yet";

export type AddedState =
  | { at: "waiting" }
  /** `sent` is the sound's whole percent; `writing` begins when the sound is up. */
  | { at: "working"; step: "sending" | "writing"; sent: number; photos: { done: number; of: number } }
  | { at: "done"; summary: boolean }
  | { at: "stopped"; why: AddedWhy; again: boolean; needs?: number; has?: number; payer?: string };

export interface AddedFilesService {
  /** This session's state of a folder, or null. */
  state(folder: string): AddedState | null;
  /** This session's state, else what the folder says: an added recording without its transcript has stopped with `none_yet`. */
  look(folder: string): Promise<AddedState | null>;
  /** The files of this session in the order added; the same object until something changes. */
  list(): readonly { folder: string; name: string; state: AddedState }[];
  subscribe(listener: () => void): () => void;
  /** Puts the file in the line; nothing when it is already waiting, working or done. */
  tryAgain(folder: string, opts?: { ownCredits?: boolean }): void;
  /** The name of an added recording's sound file, as `meeting.json` keeps it; null for any other meeting. */
  sound(folder: string): Promise<string | null>;
  /** Opens the account's page for buying credits. */
  topUp(): void;
}
