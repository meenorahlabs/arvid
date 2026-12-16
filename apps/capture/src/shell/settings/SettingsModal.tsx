// src/shell/settings/SettingsModal.tsx
// Connection settings — gateway URL + customer token — reached from the app
// menu on ⌘, (the item is built in src-tauri/src/lib.rs; the shell listens for
// `menu:settings`). Pure display: the values are the SHELL's state, backed by
// localStorage under the legacy keys (Shell.tsx), so an edit is immediately
// visible to every module reading `useShell().settings` — useMeetingSync,
// useUploadJobs and start() in Capture — with no second webview and no
// cross-process state to reconcile (MEE-126).
//
// The dialog is never taller than the window: the title and Done stay in view and every part sits in one scroll
// area between them, focused when Settings opens so the arrow keys and Page Down scroll at once. The parts run
// Account first, then (own cloud) the gateway and token, detection, the meetings folder, the assistants, the modules'
// sections, the calendar and the language.
//
// While the setup is an Arvid account both fields (and the sentence about them)
// are hidden; their values stay in storage.
//
// Controlled on purpose — no local draft copy. A draft would introduce exactly
// the class of bug this app keeps hitting: a value that looks applied and isn't.

import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PathText } from "@/components/blocks/path-text";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { LocaleChoice, Translate } from "../i18n";
import { CalendarSection } from "../calendar/CalendarSection";
import type { CalendarView } from "../calendar/useCalendar";
import { LoginSection } from "../login/LoginSection";
import type { ArvidConnect } from "../login/useArvidConnect";
import type { LoginView, SetupFile, SetupPreview } from "../login/useLogin";
import { AssistantsSection } from "./AssistantsSection";
import { LanguageSection } from "./LanguageSection";
import type { Assistants } from "./assistants";
import type { MeetingsFolder } from "./meetingsFolder";
import { Toggle } from "./Toggle";
import type { DetectSettingsView, DetectSwitches } from "./useDetectSettings";

export function SettingsModal({
  serverUrl,
  token,
  gatewayLocked,
  t,
  onServerUrl,
  onToken,
  onClose,
  detect,
  onDetect,
  onUnmute,
  calendar,
  onCalendarConnect,
  onCalendarCancel,
  onCalendarDisconnect,
  onCalendar,
  login,
  onLoginSignIn,
  onLoginCancel,
  onLoginSignOut,
  onLoginCheck,
  onLoginSave,
  arvidConnect,
  meetingsFolder,
  assistants,
  sections,
  language,
}: {
  serverUrl: string;
  token: string;
  /** OR over the modules' `ModuleStatus.gatewayLocked` (Shell.tsx). Capture
   *  reports it while its caption stream is open: its `sseUrl` recomputes from
   *  `serverUrl` on every render and `useEventStream` is keyed on it, so a
   *  mid-meeting edit tears the caption stream down — per keystroke, since this
   *  modal is deliberately draft-free — and once it lands on another valid
   *  gateway the event does not exist there: 204, retries exhausted,
   *  `streamEnded` never set, captions silently stop. Before MEE-126 the setup
   *  bar hid both inputs in session, putting this out of reach once a meeting
   *  was live — though not during `starting`, where the event already exists
   *  and the stream is already open before `sawLive` flips. The token is
   *  exempt — it is not part of the SSE url, and it is the field you fix to
   *  recover sync. */
  gatewayLocked: boolean;
  t: Translate;
  onServerUrl: (v: string) => void;
  onToken: (v: string) => void;
  onClose: () => void;
  /** Meeting detection's view from Rust (MEE-276); null while it loads or
   *  when it could not be read — then no section renders. */
  detect: DetectSettingsView | null;
  onDetect: (patch: Partial<DetectSwitches>) => void;
  onUnmute: (key: string) => void;
  /** The calendar connections (MEE-275); null until read — then no section. */
  calendar: CalendarView | null;
  onCalendarConnect: (provider: string) => void;
  onCalendarCancel: (provider: string) => void;
  onCalendarDisconnect: (provider: string) => void;
  onCalendar: (patch: Partial<Pick<CalendarView, "promptEnabled" | "attachAttendees">>) => void;
  /** The sign-in (Settings → Account); null until read — then no section. */
  login: LoginView | null;
  onLoginSignIn: () => void;
  onLoginCancel: () => void;
  onLoginSignOut: () => void;
  onLoginCheck?: (files: SetupFile[]) => Promise<SetupPreview>;
  onLoginSave?: (files: SetupFile[]) => Promise<void>;
  arvidConnect?: ArvidConnect;
  /** Where the meetings are saved; no row while `text` is null or this is absent. */
  meetingsFolder?: MeetingsFolder;
  /** The "Use your meetings in Claude and Codex" part; none without it. */
  assistants?: Assistants;
  /** The modules' own sections, in registry order. */
  sections?: ReactNode;
  /** Settings → Language; no section without it. */
  language?: { choice: LocaleChoice; onChange: (choice: LocaleChoice) => void };
}) {
  // An Arvid account's meetings use the account's server and key, never these fields.
  const isArvidAccount = login?.direct === true && login.setup?.state === "account";

  const scrollRef = useRef<HTMLDivElement>(null);

  // Dismiss on Escape. The modal only mounts while open, so the listener's
  // lifetime matches its visibility (same as recap-modal / countdown-modal).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Focus the scroll area at open and give focus back to what had it when Settings closes (right under StrictMode too:
  // the first cleanup puts it back, the second mount takes it again), unless something else has it by then: the quit
  // prompt can come up on top of Settings.
  useEffect(() => {
    const before = document.activeElement;
    const area = scrollRef.current;
    area?.focus();
    return () => {
      const now = document.activeElement;
      if (now !== null && now !== document.body && now !== area) return;
      if (before instanceof HTMLElement && before.isConnected && before !== document.body) before.focus();
    };
  }, []);

  return (
    <div
      role="presentation"
      data-testid="settings-backdrop"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("shell.settings.title")}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-full w-full max-w-md flex-col rounded-xl border border-border/70 bg-background shadow-xl"
      >
        <div className="shrink-0 border-b border-border/70 px-6 pt-6 pb-4">
          <h2 className="text-base font-medium text-foreground">{t("shell.settings.title")}</h2>
        </div>

        <div
          ref={scrollRef}
          data-testid="settings-scroll"
          tabIndex={-1}
          className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-4 outline-none [&>*:first-child]:border-t-0 [&>*:first-child]:pt-0"
        >
          {login !== null && (
            <LoginSection view={login} t={t} onSignIn={onLoginSignIn} onCancel={onLoginCancel} onSignOut={onLoginSignOut} onCheck={onLoginCheck} onSave={onLoginSave} connect={arvidConnect} />
          )}

          {!isArvidAccount && (
            <div className="space-y-3 border-t border-border/70 pt-4">
              {/* Say what the fields are, then what actually happens. "Takes effect
                  next meeting" would be false — useMeetingSync and useUploadJobs read
                  these on every render, so a corrected token resumes syncing at once,
                  which is the whole point of retiring the latch. The connection a
                  running meeting already opened keeps its own credentials. */}
              <p className="text-sm text-muted-foreground">{t("shell.settings.intro")}</p>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="settings-server" className="block text-xs font-medium text-muted-foreground">
                    {t("shell.settings.gateway")}
                  </Label>
                  <Input
                    id="settings-server"
                    className="h-8 w-full font-mono text-xs"
                    placeholder={t("shell.settings.gatewayPlaceholder")}
                    value={serverUrl}
                    disabled={gatewayLocked}
                    // `disabled` is the real gate for a user: a disabled input cannot be
                    // typed into, pasted into, or autofilled. This check backs it up for
                    // any programmatic value-write plus dispatch, which `disabled` does not
                    // stop — React gates handlers on `disabled` for mouse events only. Keep
                    // both: the attribute is what a person hits, this is what keeps shell
                    // state honest, and it is what makes the lock testable end to end.
                    onChange={(e) => { if (!gatewayLocked) onServerUrl(e.target.value); }}
                  />
                  {gatewayLocked && (
                    <p className="text-xs text-amber-700">{t("shell.settings.gatewayLocked")}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="settings-token" className="block text-xs font-medium text-muted-foreground">
                    {t("shell.settings.token")}
                  </Label>
                  <Input
                    id="settings-token"
                    className="h-8 w-full font-mono text-xs"
                    type="password"
                    placeholder={t("shell.settings.tokenPlaceholder")}
                    value={token}
                    onChange={(e) => onToken(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}

          {detect !== null && (
            <div className="space-y-2 border-t border-border/70 pt-4">
              <p className="text-xs font-medium text-muted-foreground">{t("shell.settings.detectTitle")}</p>
              {!detect.supported ? (
                <p className="text-xs text-muted-foreground">{t("shell.settings.detectUnsupported")}</p>
              ) : (
                <>
                  <Toggle label={t("shell.settings.detectEnabled")} checked={detect.enabled} onChange={(v) => onDetect({ enabled: v })} />
                  <Toggle label={t("shell.settings.detectOtherApps")} checked={detect.askOtherApps} onChange={(v) => onDetect({ askOtherApps: v })} />
                  {detect.muted.length > 0 && (
                    <div className="space-y-1 pt-1">
                      <p className="text-xs text-muted-foreground">{t("shell.settings.detectMuted")}</p>
                      <ul className="space-y-1">
                        {detect.muted.map((m) => (
                          <li key={m.key} className="flex items-center justify-between text-sm">
                            <span>{m.name}</span>
                            <Button variant="ghost" size="sm" onClick={() => onUnmute(m.key)}>{t("shell.settings.detectAskAgain")}</Button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {meetingsFolder && meetingsFolder.text !== null && (
            <div className="flex items-center justify-between gap-3 border-t border-border/70 pt-4">
              <p className="min-w-0 [overflow-wrap:anywhere] text-sm text-muted-foreground"><PathText text={t("shell.settings.meetingsFolder", { path: meetingsFolder.text })} /></p>
              <Button variant="outline" size="sm" onClick={meetingsFolder.open}>{t("shell.settings.openFolder")}</Button>
            </div>
          )}

          {assistants && <AssistantsSection view={assistants.view} t={t} onCopy={assistants.copy} onOpenHelp={assistants.openHelp} />}

          {sections}

          {calendar !== null && (
            <CalendarSection view={calendar} t={t} onConnect={onCalendarConnect} onCancel={onCalendarCancel} onDisconnect={onCalendarDisconnect} onChange={onCalendar} />
          )}

          {language && <LanguageSection choice={language.choice} t={t} onChange={language.onChange} />}
        </div>

        <div className="flex shrink-0 justify-end border-t border-border/70 px-6 py-4">
          <Button variant="outline" size="sm" onClick={onClose}>
            {t("shell.settings.done")}
          </Button>
        </div>
      </div>
    </div>
  );
}
