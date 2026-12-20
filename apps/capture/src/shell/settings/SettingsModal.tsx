// src/shell/settings/SettingsModal.tsx
// Settings, one window over Arvid, reached from the app menu on ⌘, (the item is built in src-tauri/src/lib.rs; the
// shell listens for `menu:settings`). Pure display: the values are the SHELL's state, backed by localStorage under
// the legacy keys (Shell.tsx), so an edit is immediately visible to every module reading `useShell().settings` —
// useMeetingSync, useUploadJobs and start() in Capture — with no second webview and no cross-process state to
// reconcile (MEE-126).
//
// The window is never larger than 980 × 660 nor than the window less the backdrop's gap. Its header holds "Settings"
// and Done; below it the list of sections on the left (a vertical set of tabs) and the shown section's panel on the
// right. Every listed section's panel is mounted when Settings opens and stays mounted (a part reads once and keeps
// its state); the ones not shown are `hidden`. The list and each panel scroll on their own. Focus is on the shown
// entry whenever the shown section changes.
//
// While the setup is an Arvid account Advanced is not listed (its fields and the sentence about them are not drawn);
// their values stay in storage.
//
// Controlled on purpose — no local draft copy. A draft would introduce exactly
// the class of bug this app keeps hitting: a value that looks applied and isn't.

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PathText } from "@/components/blocks/path-text";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { LocaleChoice, Translate } from "../i18n";
import { CalendarSection } from "../calendar/CalendarSection";
import type { CalendarView } from "../calendar/useCalendar";
import type { SettingsSectionId } from "../contract";
import { LoginSection } from "../login/LoginSection";
import type { ArvidConnect } from "../login/useArvidConnect";
import type { LoginView, SetupFile, SetupPreview } from "../login/useLogin";
import { TeamSection } from "../team/TeamSection";
import type { Team } from "../team/useTeam";
import { AssistantsSection } from "./AssistantsSection";
import { DetectRow } from "./DetectRow";
import { LanguageSection } from "./LanguageSection";
import type { Assistants } from "./assistants";
import { copyLine, type ArvidCopy, type CopySince } from "./arvidCopy";
import type { MeetingsFolder } from "./meetingsFolder";
import { SETTINGS_SECTIONS, shownSections } from "./sections";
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
  arvidCopy,
  busy,
  assistants,
  team,
  sections,
  language,
  section,
  onSection,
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
   *  when it could not be read — then no row. Not drawn where unsupported. */
  detect: DetectSettingsView | null;
  onDetect: (patch: Partial<DetectSwitches>) => void;
  onUnmute: (key: string) => void;
  /** The calendar connections (MEE-275); null until read; the Calendar section is listed only where supported. */
  calendar: CalendarView | null;
  onCalendarConnect: (provider: string) => void;
  onCalendarCancel: (provider: string) => void;
  onCalendarDisconnect: (provider: string) => void;
  onCalendar: (patch: Partial<Pick<CalendarView, "promptEnabled" | "attachAttendees">>) => void;
  /** The sign-in (Settings → Account); null until read — then no part. */
  login: LoginView | null;
  onLoginSignIn: () => void;
  onLoginCancel: () => void;
  onLoginSignOut: () => void;
  onLoginCheck?: (files: SetupFile[]) => Promise<SetupPreview>;
  onLoginSave?: (files: SetupFile[]) => Promise<void>;
  arvidConnect?: ArvidConnect;
  /** Where the meetings are saved; no row while `text` is null or this is absent. */
  meetingsFolder?: MeetingsFolder;
  /** Copy my meetings from Arvid, in Arvid Staging; no part when null or absent. */
  arvidCopy?: ArvidCopy | null;
  /** A module reports busy: a meeting runs. */
  busy?: boolean;
  /** The "Use your meetings in Claude and Codex" part; none without it. */
  assistants?: Assistants;
  /** The Team part; none without it. */
  team?: Team;
  /** The modules' own parts by section, drawn in that section after its own shell parts. */
  sections?: Partial<Record<SettingsSectionId, ReactNode>>;
  /** Settings → Language; no part without it. */
  language?: { choice: LocaleChoice; onChange: (choice: LocaleChoice) => void };
  /** The section asked for when Settings opens (none: Account). A change of this prop while Settings is open shows
   *  that section; the same value again changes nothing. */
  section?: SettingsSectionId;
  /** Told each time the person shows a section (a click or a key in the list), never for a prop change. */
  onSection?: (id: SettingsSectionId) => void;
}) {
  // An Arvid account's meetings use the account's server and key, never these fields.
  const isArvidAccount = login?.direct === true && login.setup?.state === "account";

  const listed = shownSections({ login, team: team?.view ?? null, calendar });
  // The section asked for, or the person's last pick; it shows when it is listed, else Account.
  const [picked, setPicked] = useState<SettingsSectionId | null>(section ?? null);
  const selected: SettingsSectionId = picked !== null && listed.includes(picked) ? picked : "account";
  const [copySince, setCopySince] = useState<CopySince>("30d");
  const copyLabelId = useId();
  const copyName = `${copyLabelId}-since`;
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (section !== undefined) setPicked(section);
  }, [section]);

  // Dismiss on Escape. The modal only mounts while open, so the listener's
  // lifetime matches its visibility (same as recap-modal / countdown-modal).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Give focus back to what had it when Settings closes (right under StrictMode too: the first cleanup puts it
  // back, the second mount takes it again), unless something else outside the window has it by then: the quit
  // prompt can come up on top of Settings. Declared before the focus effect so it reads the focus before it moves.
  useEffect(() => {
    const before = document.activeElement;
    const dialog = dialogRef.current;
    return () => {
      const now = document.activeElement;
      if (now !== null && now !== document.body && !(dialog?.contains(now) ?? false)) return;
      if (before instanceof HTMLElement && before.isConnected && before !== document.body) before.focus();
    };
  }, []);

  // Focus the shown entry of the list at open and whenever the shown section changes; a re-render that changes
  // nothing moves nothing.
  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>(`#settings-tab-${selected}`)?.focus();
  }, [selected]);

  const show = (id: SettingsSectionId) => {
    setPicked(id);
    onSection?.(id);
  };

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = listed.indexOf(selected);
    let next: number;
    if (e.key === "ArrowDown") next = (at + 1) % listed.length;
    else if (e.key === "ArrowUp") next = (at - 1 + listed.length) % listed.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = listed.length - 1;
    else return;
    e.preventDefault();
    show(listed[next]);
  };

  const parts = (id: SettingsSectionId): ReactNode => {
    const own = sections?.[id];
    switch (id) {
      case "account":
        return (
          <>
            {login !== null && (
              <LoginSection view={login} t={t} onSignIn={onLoginSignIn} onCancel={onLoginCancel} onSignOut={onLoginSignOut} onCheck={onLoginCheck} onSave={onLoginSave} connect={arvidConnect} />
            )}
            {own}
          </>
        );
      case "team":
        return (
          <>
            {team && <TeamSection t={t} team={team} />}
            {own}
          </>
        );
      case "meetings":
        return (
          <>
            {detect !== null && detect.supported && <DetectRow view={detect} t={t} onDetect={onDetect} onUnmute={onUnmute} />}
            {own}
            {meetingsFolder && meetingsFolder.text !== null && (
              <div className="flex items-center justify-between gap-3 border-t border-border/70 pt-4">
                <p className="min-w-0 [overflow-wrap:anywhere] text-sm text-muted-foreground"><PathText text={t("shell.settings.meetingsFolder", { path: meetingsFolder.text })} /></p>
                <Button variant="outline" size="sm" onClick={meetingsFolder.open}>{t("shell.settings.openFolder")}</Button>
              </div>
            )}
            {arvidCopy && (() => {
              const line = busy ? { text: t("shell.settings.arvidCopyWait"), notice: true } : arvidCopy.result ? copyLine(arvidCopy.result, t) : null;
              return (
                <div className="space-y-3 border-t border-border/70 pt-4">
                  <p className="text-sm text-muted-foreground">{t("shell.settings.arvidCopyText")}</p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <span id={copyLabelId}>{t("shell.settings.arvidCopyLabel")}</span>
                    <div role="radiogroup" aria-labelledby={copyLabelId} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <label className="flex items-center gap-1.5">
                        <input type="radio" className="accent-foreground" name={copyName} checked={copySince === "30d"} disabled={arvidCopy.copying} onChange={() => setCopySince("30d")} />
                        <span className={arvidCopy.copying ? "opacity-50" : undefined}>{t("shell.settings.arvidCopyRecent")}</span>
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input type="radio" className="accent-foreground" name={copyName} checked={copySince === "all"} disabled={arvidCopy.copying} onChange={() => setCopySince("all")} />
                        <span className={arvidCopy.copying ? "opacity-50" : undefined}>{t("shell.settings.arvidCopyAll")}</span>
                      </label>
                    </div>
                  </div>
                  <div>
                    <Button variant="outline" size="sm" disabled={arvidCopy.copying || busy === true} onClick={() => arvidCopy.run(copySince)}>
                      {t(arvidCopy.copying ? "shell.settings.arvidCopyCopying" : "shell.settings.arvidCopyButton")}
                    </Button>
                  </div>
                  <p role="status" className={`text-sm${line?.notice ? " text-amber-700" : ""}`}>{line?.text ?? ""}</p>
                </div>
              );
            })()}
          </>
        );
      case "calendar":
        return (
          <>
            {calendar !== null && (
              <CalendarSection view={calendar} t={t} onConnect={onCalendarConnect} onCancel={onCalendarCancel} onDisconnect={onCalendarDisconnect} onChange={onCalendar} />
            )}
            {own}
          </>
        );
      case "assistants":
        return (
          <>
            {assistants && <AssistantsSection view={assistants.view} t={t} onCopy={assistants.copy} onOpenHelp={assistants.openHelp} />}
            {own}
          </>
        );
      case "language":
        return (
          <>
            {language && <LanguageSection choice={language.choice} t={t} onChange={language.onChange} />}
            {own}
          </>
        );
      case "advanced":
        return (
          <>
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
            {own}
          </>
        );
    }
  };

  return (
    <div
      role="presentation"
      data-testid="settings-backdrop"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4 backdrop-blur-sm"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("shell.settings.title")}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full max-h-[660px] w-full max-w-[980px] flex-col overflow-hidden rounded-xl border border-border/70 bg-background shadow-xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border/70 px-6 py-4">
          <h2 className="text-base font-medium text-foreground">{t("shell.settings.title")}</h2>
          <Button variant="outline" size="sm" onClick={onClose}>
            {t("shell.settings.done")}
          </Button>
        </div>

        <div className="flex min-h-0 flex-1">
          <div
            role="tablist"
            aria-orientation="vertical"
            aria-label={t("shell.settings.sections")}
            onKeyDown={onListKey}
            className="flex w-52 shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-r border-border/70 p-3"
          >
            {SETTINGS_SECTIONS.filter((s) => listed.includes(s.id)).map((s) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                id={`settings-tab-${s.id}`}
                aria-selected={s.id === selected}
                aria-controls={`settings-panel-${s.id}`}
                tabIndex={s.id === selected ? 0 : -1}
                onClick={() => show(s.id)}
                className={`rounded-md px-3 py-2 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${s.id === selected ? "bg-secondary font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {t(s.word)}
              </button>
            ))}
          </div>

          {SETTINGS_SECTIONS.filter((s) => listed.includes(s.id)).map((s) => (
            <div
              key={s.id}
              role="tabpanel"
              id={`settings-panel-${s.id}`}
              aria-labelledby={`settings-tab-${s.id}`}
              tabIndex={0}
              hidden={s.id !== selected}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-4 outline-none"
            >
              <h3 className="mb-4 text-xl font-semibold text-foreground">{t(s.word)}</h3>
              <div className="space-y-5 [&>*:first-child]:border-t-0 [&>*:first-child]:pt-0">{parts(s.id)}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
