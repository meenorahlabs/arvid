// The shell root (spec §2.5, §3.2). Every module's Activity is mounted once,
// above the router, for the app's lifetime; INSIDE all of them sits the layout
// — Sidebar | SessionStrip + Main + bar | Aside(reserved) — and Main mounts the
// routed View or Hjem. Placing the layout inside the Activities is what lets a
// module's Hjem cards and its bar read its context (§7.2, §7.3), and what
// makes navigation safe: the route changes what Main renders, never what is
// mounted above it, so a running meeting survives a trip to Hjem (§3.3;
// navigation.test.tsx pins that the relay is not torn down and the panel
// bridge keeps emitting). The shell's own two dialogs — Settings (⌘,) and the
// quit prompt (⌘Q) — render beside that tree only while open.
//
// Modules never import this file (rule 3). What they may reach is in
// services.tsx; what the shell's own components read is `useShellState`.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ModuleDefinition, ModuleId, ModuleStatus, Navigate, SettingsSectionId } from "./contract";
import { ShellServicesProvider, type ShellDiagnostic, type ShellServices } from "./services";
import { DEFAULT_ROUTE, isHomeRoute, routableModules, type Route } from "./navigation";
import { clearStoredLocale, detectLocale, makeT, persistLocale, readLocaleChoice, resolveInitialLocale, type Locale, type LocaleChoice } from "./i18n";
import { createMeetingBus } from "./meeting";
import { stopFromMenu, trayMenu } from "./tray";
import { FRESH_SCAN_COMMAND, watchMeetingEnds } from "./freshScans";
import { RUNNING_MEETING_COMMAND, watchRunningMeeting } from "./runningMeeting";
import { QuitModal } from "./quit/QuitModal";
import { SettingsModal } from "./settings/SettingsModal";
import { isSettingsSectionId } from "./settings/sections";
import { useDetectSettings } from "./settings/useDetectSettings";
import { Sidebar } from "./Sidebar";
import { SessionStrip } from "./SessionStrip";
import { HomeView } from "./home/HomeView";
import { useHomeSetup } from "./home/useHomeSetup";
import { CalendarLine } from "./calendar/CalendarLine";
import { NextMeeting } from "./calendar/NextMeeting";
import { Checklist } from "./permissions/Checklist";
import { useCalendar } from "./calendar/useCalendar";
import { AccountLine } from "./login/AccountLine";
import { accountConnectState } from "./login/accountState";
import { shortSiteName } from "./login/siteName";
import { useArvidConnect } from "./login/useArvidConnect";
import { useLogin } from "./login/useLogin";
import { useAssistants } from "./settings/assistants";
import { useArvidCopy } from "./settings/arvidCopy";
import { useTeam } from "./team/useTeam";
import { useMeetingsFolder } from "./settings/meetingsFolder";
import { UpdateLine } from "./update/UpdateLine";
import { useUpdate } from "./update/useUpdate";

/** Tauri events the native menu emits (src-tauri/src/lib.rs). Payload-free:
 *  the menu item only says "open it" / "the user wants to quit". */
const SETTINGS_MENU_EVENT = "menu:settings";
const QUIT_MENU_EVENT = "menu:quit";
/** Rust → main: "start a meeting" — the menu bar item
 *  (MEE-86). The shell knows no module
 *  by name: it invokes the ONE registered `home.primaryAction` (rule 7), which
 *  for Capture lands on the live tab's setup box. Rust has already brought
 *  main forward. */
const START_MEETING_EVENT = "shell:start-meeting";
/** The same, from the card's "Start meeting": the primary action is told it comes from the card, so the box opens with the calendar applied. */
const RECORD_MEETING_EVENT = "shell:record-meeting";
/** Rust → main: the menu bar's Stop meeting. The window does not come forward; the stop is the session strip's own. */
const STOP_MEETING_EVENT = "shell:stop-meeting";

// Shell-owned settings keep their legacy localStorage names (§5.2): renaming
// them is the factory-reset trap. The shell is the ONLY writer; modules read
// the values through `useShell().settings` and never touch the keys.
const SETTINGS_KEYS = {
  serverUrl: "arvid-capture.serverUrl",
  token: "arvid-capture.token",
} as const;
const stored = (key: string) => localStorage.getItem(key) ?? "";

/** What the shell knows about its modules and its own dialogs. Read by the
 *  shell's own components (Sidebar and SessionStrip in P5); never by a module. */
export interface ShellState {
  statuses: ReadonlyMap<ModuleId, ModuleStatus>;
  settingsOpen: boolean;
  closeSettings: () => void;
}

const ShellStateContext = createContext<ShellState | null>(null);

export function useShellState(): ShellState {
  const state = useContext(ShellStateContext);
  if (state === null) throw new Error("useShellState() called outside <Shell>");
  return state;
}

export function Shell({
  modules,
  initialRoute = DEFAULT_ROUTE,
}: {
  modules: readonly ModuleDefinition[];
  /** Tests only; the app always starts on DEFAULT_ROUTE. */
  initialRoute?: Route;
}) {
  const [route, setRoute] = useState<Route>(initialRoute);
  const navigate = useCallback<Navigate>((to) => setRoute({ module: to.module, params: to.params }), []);

  const [statuses, setStatuses] = useState<ReadonlyMap<ModuleId, ModuleStatus>>(() => new Map());
  const report = useCallback((id: ModuleId, status: ModuleStatus) => {
    setStatuses((prev) => new Map(prev).set(id, status));
  }, []);

  const [serverUrl, setServerUrlState] = useState(() => stored(SETTINGS_KEYS.serverUrl));
  const [token, setTokenState] = useState(() => stored(SETTINGS_KEYS.token));
  const setServerUrl = useCallback((value: string) => {
    localStorage.setItem(SETTINGS_KEYS.serverUrl, value);
    setServerUrlState(value);
  }, []);
  const setToken = useCallback((value: string) => {
    localStorage.setItem(SETTINGS_KEYS.token, value);
    setTokenState(value);
  }, []);

  const [settingsOpen, setSettingsOpen] = useState(false);
  // The section Settings shows, kept for this run of Arvid only; nothing is stored.
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>("account");
  const openSettings = useCallback((section?: unknown) => {
    if (isSettingsSectionId(section)) setSettingsSection(section);
    setSettingsOpen(true);
  }, []);
  const openAccount = useCallback(() => openSettings("account"), [openSettings]);
  const openCalendar = useCallback(() => openSettings("calendar"), [openSettings]);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  // The DMG version — tauri.conf.json via getVersion(), the number that
  // identifies a build (AGENTS.md). Modules read it from the services.
  const [appVersion, setAppVersion] = useState<string | undefined>(undefined);
  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => {});
  }, []);

  const [locale, setLocaleState] = useState<Locale>(resolveInitialLocale);
  const [localeChoice, setLocaleChoiceState] = useState<LocaleChoice>(readLocaleChoice);
  const setLocale = useCallback((next: Locale) => {
    persistLocale(next);
    setLocaleState(next);
    setLocaleChoiceState(next);
  }, []);
  // Settings → Language: "auto" clears the stored choice and follows the system language again.
  const chooseLocale = useCallback((choice: LocaleChoice) => {
    if (choice !== "auto") return setLocale(choice);
    clearStoredLocale();
    setLocaleChoiceState("auto");
    setLocaleState(detectLocale(globalThis.navigator?.language));
  }, [setLocale]);
  const language = useMemo(() => ({ choice: localeChoice, onChange: chooseLocale }), [localeChoice, chooseLocale]);
  const t = useMemo(() => makeT(locale), [locale]);

  // The shell's own events — failures, and the quit flow's two decisions. The
  // shell owns no file, so it cannot write a trace of its own; it hands each
  // event to whoever subscribed (Capture's Activity writes them into its
  // session trace), and failures to the console as well. Nothing here is ever
  // swallowed silently — see the busy registry below for why.
  type DiagnosticHandler = (diagnostic: ShellDiagnostic) => void | Promise<void>;
  const diagnosticHandlers = useRef(new Set<DiagnosticHandler>());
  const onDiagnostic = useCallback((handler: DiagnosticHandler) => {
    diagnosticHandlers.current.add(handler);
    return () => {
      diagnosticHandlers.current.delete(handler);
    };
  }, []);
  /** Resolves once every handler's write has settled (a handler that returns
   *  nothing settles at once); failures never reject it. */
  const reportDiagnostic = useCallback((diagnostic: ShellDiagnostic): Promise<void> => {
    if (diagnostic.type.endsWith("_failed")) console.error(`[shell] ${diagnostic.type}`, diagnostic.data ?? {});
    const writes: Array<void | Promise<void>> = [];
    for (const handler of diagnosticHandlers.current) {
      // A module's logger must not be able to stop the stops or the quit that
      // follow a report — so a handler that throws is itself reported, no more.
      try {
        writes.push(handler(diagnostic));
      } catch (e) {
        console.error("[shell] diagnostic handler threw", e);
      }
    }
    return Promise.allSettled(writes).then(() => undefined);
  }, []);

  // Settings' Meeting detection section (MEE-276); failures are diagnostics.
  const detect = useDetectSettings(settingsOpen, (command, error) => {
    void reportDiagnostic({ type: "detect_settings_failed", data: { command, error } });
  });

  // ---- The busy registry (spec §4.4) ----------------------------------------
  // Rust decides whether ⌘Q may exit and whether closing main may destroy it
  // from a registry of busy module ids that THIS effect owns: it REPLACES the
  // set with `set_busy` on every change of the aggregate.
  const busyIds = useMemo(
    () => modules.filter((m) => statuses.get(m.id)?.busy).map((m) => m.id),
    [modules, statuses],
  );
  // A separator, not "": ["a","b"] and ["ab"] must not share a key.
  const busyKey = busyIds.join("\u0000");
  const anyBusy = busyIds.length > 0;
  // `null`, NOT the current key: the first run must send even though nothing
  // has changed. That mount-time send is what clears a registry gone stale
  // across a main-webview reload — usePanelBridge's transition-only pattern (a
  // prev ref initialised to the current value) is exactly how Rust's old flag
  // and the webview drifted apart. The ref also keeps StrictMode's mount →
  // unmount → remount to one send.
  const sentBusyKey = useRef<string | null>(null);
  useEffect(() => {
    if (sentBusyKey.current === busyKey) return;
    sentBusyKey.current = busyKey;
    void invoke("set_busy", { modules: busyIds }).catch((e: unknown) => {
      // NEVER swallowed. The bridge's `.catch(() => {})` on panel_hide is how
      // a failed update left Rust believing a meeting was live forever, with
      // nothing logged — the 2026-09-07 no-quit hang. After a failed send, ⌘Q
      // and close act on the wrong answer — in the worse direction, a live
      // meeting exits unasked — so: say so, and forget the key, so the next
      // status report (a label change is enough) re-sends the same set.
      sentBusyKey.current = null;
      void reportDiagnostic({ type: "set_busy_failed", data: { modules: busyIds, error: String(e) } });
    });
  }, [busyKey, busyIds, reportDiagnostic]);

  // What is typed and not saved yet: Rust asks the question at ⌘Q for it too, and an update waits.
  const unsavedSentences = useMemo(() => modules.map((m) => statuses.get(m.id)?.unsaved).filter((s): s is string => s !== undefined && s !== ""), [modules, statuses]);
  const anyUnsaved = unsavedSentences.length > 0;
  const sentUnsaved = useRef<boolean | null>(null);
  useEffect(() => {
    if (sentUnsaved.current === anyUnsaved) return;
    sentUnsaved.current = anyUnsaved;
    void invoke("set_unsaved", { unsaved: anyUnsaved }).catch((e: unknown) => {
      sentUnsaved.current = null;
      void reportDiagnostic({ type: "set_unsaved_failed", data: { error: String(e) } });
    });
  }, [anyUnsaved, unsavedSentences, reportDiagnostic]); // a new report sends again what a failed send left unsaid

  // The menu bar icon's menu: Rust draws what this says. Sent at mount, on every change (a language change too), and
  // again after a failed send; never twice for the same menu.
  const tray = useMemo(() => trayMenu({ modules, statuses, t }), [modules, statuses, t]);
  const trayKey = JSON.stringify(tray);
  const sentTrayKey = useRef<string | null>(null);
  useEffect(() => {
    if (sentTrayKey.current === trayKey) return;
    sentTrayKey.current = trayKey;
    void invoke("tray_set", { menu: tray }).catch(() => {
      sentTrayKey.current = null;
      void reportDiagnostic({ type: "tray_set_failed", data: { state: tray.state } });
    });
  }, [tray, trayKey, reportDiagnostic]);

  // ---- The quit flow (spec §4.3) ---------------------------------------------
  // Rust emits `menu:quit` instead of terminating while its registry says
  // busy; `window.confirm()` is inert in wry, so the prompt is the in-app
  // QuitModal. On confirm every busy module's stop() runs, and `quit_app` is
  // invoked once no module is busy — evaluated right after the stops AND on
  // every later status change (a stop's rollup keys on the transition to idle,
  // so exiting any earlier loses it).
  const [quitPromptOpen, setQuitPromptOpen] = useState(false);
  // Armed by confirm; disarmed by whichever evaluation quits, or by Cancel.
  // What keeps an ordinary Stop from quitting the app. The ref drives the
  // effects; the state beside it drives the modal's "ending" view.
  const quitPendingRef = useRef(false);
  const [quitInProgress, setQuitInProgress] = useState(false);
  // A rejected `quit_app`: the dialog comes back saying so, rather than closing
  // on a quit that did not happen.
  const [quitError, setQuitError] = useState<string | null>(null);
  const armQuit = useCallback(() => { quitPendingRef.current = true; setQuitInProgress(true); }, []);
  const disarmQuit = useCallback(() => { quitPendingRef.current = false; setQuitInProgress(false); }, []);
  /** The one place `quit_app` is invoked. The `quit_app` line is written to
   *  the trace FIRST and awaited — a line that races app.exit() proves nothing
   *  — but capped at 500 ms so a slow write can never hold the exit. */
  const requestQuit = useCallback(() => {
    setQuitPromptOpen(false);
    setQuitInProgress(false);
    const logged = reportDiagnostic({ type: "quit_app" });
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => { capTimer = setTimeout(resolve, 500); });
    void Promise.race([logged, cap])
      .then(() => {
        clearTimeout(capTimer);
        return invoke("quit_app");
      })
      .catch((e: unknown) => {
        void reportDiagnostic({ type: "quit_app_failed", data: { error: String(e) } });
        setQuitError(String(e));
        setQuitPromptOpen(true);
      });
  }, [reportDiagnostic]);
  useEffect(() => {
    if (quitPendingRef.current && !anyBusy) {
      disarmQuit();
      requestQuit();
    }
  }, [anyBusy, disarmQuit, requestQuit]);
  function onQuitConfirm() {
    // The prompt STAYS, as the ending view, until requestQuit closes it.
    armQuit();
    void reportDiagnostic({ type: "quit_pending", data: { modules: busyIds } });
    for (const id of busyIds) statuses.get(id)?.stop?.();
    // Evaluate NOW, not only on the next status change. A module that went
    // idle while the prompt was up (or a registry Rust held stale) changes
    // nothing when "stopped", so the effect above would never re-run and the
    // app would never quit — the hang observed by hand on 2026-09-07. A stop
    // that flips busy synchronously is caught by the effect on the re-render
    // it causes; an asynchronous one when its status arrives.
    if (!anyBusy) {
      disarmQuit();
      requestQuit();
    }
  }
  // Cancel DISARMS as well as closes: confirm, ⌘Q again while the stop is
  // still in flight, Cancel — the user's last word is "don't quit", and the
  // meeting ending a moment later must not exit the app on the earlier word.
  // In the ending view the same handler is "Keep Arvid open".
  const onQuitCancel = useCallback(() => {
    disarmQuit();
    setQuitError(null);
    setQuitPromptOpen(false);
  }, [disarmQuit]);

  // Menu events. Mount-once: the menu outlives every session. The quit handler
  // reads the aggregate through a ref because a listener registered once would
  // otherwise see the first render's value forever.
  const anyBusyRef = useRef(anyBusy);
  anyBusyRef.current = anyBusy;
  const anyUnsavedRef = useRef(anyUnsaved);
  anyUnsavedRef.current = anyUnsaved;
  const statusesRef = useRef(statuses);
  statusesRef.current = statuses;
  useEffect(() => {
    let disposed = false;
    let unlistens: Array<() => void> = [];
    void (async () => {
      const uns = await Promise.all([
        listen(SETTINGS_MENU_EVENT, () => openSettings()),
        listen(START_MEETING_EVENT, () => {
          modules.find((m) => m.home?.primaryAction !== undefined)?.home?.primaryAction?.onInvoke(navigate);
        }),
        listen(RECORD_MEETING_EVENT, () => {
          modules.find((m) => m.home?.primaryAction !== undefined)?.home?.primaryAction?.onInvoke(navigate, "record");
        }),
        listen(STOP_MEETING_EVENT, () => stopFromMenu(modules, statusesRef.current)),
        listen(QUIT_MENU_EVENT, () => {
          // Rust emits this only while ITS registry says busy. If nothing is
          // busy here, the registry is stale (a set_busy that failed — see the
          // diagnostic above) and the user's ⌘Q must not be swallowed: the
          // statuses are the truth the registry mirrors, so exit now, exactly
          // as Rust would have done with a current one. A module that is busy
          // is asked about, as always.
          if (anyBusyRef.current || anyUnsavedRef.current) setQuitPromptOpen(true);
          else requestQuit();
        }),
      ]);
      if (disposed) { for (const un of uns) un(); return; }
      unlistens = uns;
    })();
    return () => {
      disposed = true;
      for (const un of unlistens) un();
    };
  }, [requestQuit, modules, navigate, openSettings]); // statusesRef is a ref: read at the event, never a dependency

  // The calendar connections (MEE-275): Rust owns them, this follows `calendar:status`.
  const calendar = useCalendar({ report: reportDiagnostic });

  // The sign-in (Settings → Account): Rust owns it, this follows `login:status`.
  const login = useLogin({ report: reportDiagnostic });
  const arvidConnect = useArvidConnect({ login: login.view, report: reportDiagnostic });
  const homeSetup = useHomeSetup({ view: login.view, signIn: login.signIn, cancelSignIn: login.cancel, connect: arvidConnect, busy: anyBusy, t, openSettings: openAccount });
  const meetingsFolder = useMeetingsFolder({ storage: modules.find((m) => m.storage?.meetings)?.storage ?? null });
  const assistants = useAssistants(settingsOpen);
  const arvidCopy = useArvidCopy(settingsOpen);
  const team = useTeam(settingsOpen);
  useEffect(() => { if (team.arrived !== null) openSettings("team"); }, [team.arrived, openSettings]);

  // ---- The in-app update (MEE-238) --------------------------------------------
  // Asked of Rust a few seconds after the gateway URL and the customer token
  // are known, then every four hours; shown as one line in the sidebar. The
  // button is disabled on the same aggregate ⌘Q reads — a capture must not
  // be restarted from under itself — and Rust refuses again on its own side.
  // A failed check is a diagnostic and nothing on screen. Imported from
  // ./update, which services.tsx must never reach: that file is in the
  // panel's import graph (panel-imports.test.ts).
  const { state: updateState, apply: applyUpdate } = useUpdate({
    baseUrl: serverUrl,
    token,
    report: reportDiagnostic,
  });

  // The settings lock is an OR over the modules: any module whose live resource
  // depends on the gateway URL locks the field for everyone.
  const gatewayLocked = [...statuses.values()].some((s) => s.gatewayLocked === true);
  const running = busyIds.map((id) => ({
    id,
    title: ((title) => (title ? t(title) : id))(modules.find((m) => m.id === id)?.title),
    label: statuses.get(id)?.label,
  }));
  // The ending view names what it was ending, even on the one render where the
  // last module has gone idle and the effect that quits has not run yet.
  const lastRunningRef = useRef(running);
  if (running.length > 0) lastRunningRef.current = running;
  const endingRunning = quitInProgress && running.length === 0 ? lastRunningRef.current : running;

  // The meeting bus (MEE-236): one object for the app's lifetime, the same on
  // every module's services value — Capture's Activity publishes, Arvid Help
  // subscribes. State, NOT useMemo: this is a lifetime holder, not a memo — a
  // dropped cache would silently orphan every subscriber (the
  // `diagnosticHandlers` ref above is the file's precedent). Stable, so
  // listing it in the deps below is for the linter.
  const [meeting] = useState(createMeetingBus);
  // A meeting or an import ended: ask Rust for one fresh index scan. A refusal
  // (another window, before setup) is dropped; Rust logs every skip. The scan is a background chore.
  useEffect(
    () => watchMeetingEnds(meeting, () => { void invoke(FRESH_SCAN_COMMAND).catch(() => {}); }),
    [meeting],
  );
  // Which meeting runs: the assistants' door reads it from a file Rust writes on
  // this call, at each change and every minute. Rust has no timer. The watcher sends one call at a
  // time, so it is handed the call's own promise, and it drops a refusal.
  useEffect(
    () => watchRunningMeeting(meeting, (args) => invoke(RUNNING_MEETING_COMMAND, args)),
    [meeting],
  );

  // `reportStatus` is bound to the module it is handed to, so a report can
  // never be misfiled — and memoised apart from the rest of the services, so
  // its identity survives a settings edit or the version resolving: an
  // Activity's `useEffect(…, [reportStatus, …])` must not re-fire on those.
  const reportById = useMemo(() => {
    const byId = new Map<ModuleId, (status: ModuleStatus) => void>();
    for (const m of modules) byId.set(m.id, (status) => report(m.id, status));
    return byId;
  }, [modules, report]);

  const accountState = accountConnectState(arvidConnect);
  const accountSite = shortSiteName(arvidConnect.view?.site);
  const account = useMemo(() => ({ state: accountState, site: accountSite, connect: arvidConnect.connect, cancel: arvidConnect.cancel }), [accountState, accountSite, arvidConnect.connect, arvidConnect.cancel]);
  // One services value per module — identical except `reportStatus`.
  const servicesById = useMemo(() => {
    const shared = {
      settings: { serverUrl, token, setServerUrl, setToken },
      navigate,
      appVersion,
      openSettings,
      locale,
      setLocale,
      t,
      onDiagnostic,
      meeting,
      account,
    };
    const byId = new Map<ModuleId, ShellServices>();
    for (const m of modules) {
      byId.set(m.id, { ...shared, reportStatus: reportById.get(m.id)! });
    }
    return byId;
  }, [modules, serverUrl, token, setServerUrl, setToken, navigate, appVersion, openSettings, locale, setLocale, t, onDiagnostic, meeting, account, reportById]);

  // ---- The main area: Hjem, or the routed module's View ----------------------
  const routable = routableModules(modules);
  const current = routable.find((m) => m.id === route.module);
  const servicesFor = (id: ModuleId) => servicesById.get(id)!;
  let main: ReactNode;
  if (isHomeRoute(route)) {
    main = <HomeView modules={modules} navigate={navigate} servicesFor={servicesFor} t={t} onOpenPlugin={assistants.openHelp} top={<><Checklist t={t} /><NextMeeting t={t} locale={locale} /></>} setup={homeSetup} />;
  } else if (current) {
    const View = current.View;
    main = (
      <ShellServicesProvider value={servicesFor(current.id)}>
        <View params={route.params} />
      </ShellServicesProvider>
    );
  } else {
    // A navigate() to an id nothing routes to: a visible line rather than a
    // blank window.
    main = <p role="alert">{t("shell.unknownRoute", { module: route.module })}</p>;
  }

  // The bar (§7.3, MEE-236): a module's control on EVERY route — Arvid Help's
  // question field. Rule 7's shape: at most one module declares it
  // (registry.test.ts), so `find` is the whole lookup.
  const barModule = modules.find((m) => m.bar !== undefined);
  // The strip's parts: each busy module's own, under its own services provider, handed to the strip as nodes.
  const stripParts = new Map<ModuleId, ReactNode>();
  for (const m of modules) {
    if (m.strip && statuses.get(m.id)?.busy) {
      stripParts.set(m.id, <ShellServicesProvider key={m.id} value={servicesFor(m.id)}><m.strip.Component /></ShellServicesProvider>);
    }
  }

  // Settings' parts: each module's part goes into the section it names, in registry order, under its own services provider.
  const settingsParts: Partial<Record<SettingsSectionId, ReactNode[]>> = {};
  for (const m of modules) {
    if (!m.settings) continue;
    (settingsParts[m.settings.section] ??= []).push(
      <ShellServicesProvider key={m.id} value={servicesFor(m.id)}><m.settings.Section /></ShellServicesProvider>,
    );
  }

  // ---- The layout (§2.5): Sidebar | SessionStrip + Main + bar | Aside --------
  // The Aside is the reserved slot for the agent panel (§7.3): it renders
  // nothing and takes no width in v1. The Sidebar and the strip are shell
  // components fed by props, so they read no module and call no service.
  let tree: ReactNode = (
    <div className="flex h-screen bg-background text-foreground">
      <Sidebar
        modules={routable}
        route={route}
        navigate={navigate}
        statuses={statuses}
        appVersion={appVersion}
        account={<AccountLine view={login.view} site={arvidConnect.view?.site ?? null} connect={arvidConnect} t={t} onOpenSettings={openAccount} />}
        notice={<><CalendarLine view={calendar.view} t={t} onOpenSettings={openCalendar} /><UpdateLine state={updateState} busy={anyBusy} unsaved={anyUnsaved} t={t} onApply={applyUpdate} /></>}
        t={t}
        onOpenSettings={() => openSettings()}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <SessionStrip modules={modules} statuses={statuses} t={t} parts={stripParts} />
        <main className="min-h-0 flex-1">{main}</main>
        {/* The bar is a module's, on every route: Arvid Help's question field
            (MEE-236). Rendered INSIDE the layout so it sits inside every
            Activity, and under its own module's provider so it reads its own
            module's context — a Hjem card's arrangement (§7.2), on a fixed
            slot the route never swaps out. The slot is padding only — no
            border, no fill — so the module's control floats on the canvas
            while still owning its row, and the page above is never covered. */}
        {barModule?.bar && (
          <ShellServicesProvider value={servicesFor(barModule.id)}>
            <div data-slot="bar" className="shrink-0 px-6 pb-5 pt-3">
              <barModule.bar.Component />
            </div>
          </ShellServicesProvider>
        )}
      </div>
      <aside data-slot="aside" aria-hidden="true" />
    </div>
  );

  // Activities nest outermost-first in registry order, so a module's View and
  // its Hjem cards (§7.2) render inside its own Activity's subtree and can read
  // its context without a prop from the shell. The WHOLE layout is inside them:
  // navigation swaps `main` above and unmounts nothing here — the invariant
  // §3.3 rests on, and the one a mutation of this loop's placement breaks
  // (navigation.test.tsx goes red if the Activities wrap only the View).
  for (let i = modules.length - 1; i >= 0; i--) {
    const m = modules[i];
    const Activity = m.Activity;
    if (!Activity) continue;
    tree = (
      <ShellServicesProvider value={servicesById.get(m.id)!}>
        <Activity>{tree}</Activity>
      </ShellServicesProvider>
    );
  }

  const shellState = useMemo<ShellState>(
    () => ({ statuses, settingsOpen, closeSettings }),
    [statuses, settingsOpen, closeSettings],
  );
  return (
    <ShellStateContext.Provider value={shellState}>
      {tree}
      {settingsOpen && (
        <SettingsModal
          serverUrl={serverUrl}
          token={token}
          gatewayLocked={gatewayLocked}
          t={t}
          onServerUrl={setServerUrl}
          onToken={setToken}
          onClose={closeSettings}
          detect={detect.view}
          onDetect={detect.update}
          onUnmute={detect.unmute}
          calendar={calendar.view}
          onCalendarConnect={calendar.connect}
          onCalendarCancel={calendar.cancel}
          onCalendarDisconnect={calendar.disconnect}
          onCalendar={calendar.update}
          login={login.view}
          onLoginSignIn={login.signIn}
          onLoginCancel={login.cancel}
          onLoginSignOut={login.signOut}
          onLoginCheck={login.check}
          onLoginSave={login.save}
          arvidConnect={arvidConnect}
          meetingsFolder={meetingsFolder}
          arvidCopy={arvidCopy}
          busy={anyBusy}
          assistants={assistants}
          team={team}
          language={language}
          sections={settingsParts}
          section={settingsSection}
          onSection={setSettingsSection}
        />
      )}
      <QuitModal
        open={quitPromptOpen}
        ending={quitInProgress}
        error={quitError}
        running={endingRunning}
        unsaved={unsavedSentences.length > 0 ? unsavedSentences.join(" ") : null}
        t={t}
        onConfirm={onQuitConfirm}
        onCancel={onQuitCancel}
      />
    </ShellStateContext.Provider>
  );
}
