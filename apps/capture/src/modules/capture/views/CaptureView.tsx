// Arvid (apps/capture) — interactive shell on the shared @arvid/core engine, using the
// broadcaster's UI components (primitives + CaptionsSection + RecapModal) for a
// consistent look, trimmed to the essentials. The header carries the tabs, the
// sync state and — idle — a one-line setup summary whose box is where every
// meeting starts; live, a meters row. Below, the notes page (also the home of
// the meeting metadata, as its title + byline) and, once there is something to
// read, the captions panel. Transcript, summaries, audio and notes save to
// ~/Documents/arvid-capture/events, with a recap pop-up + Open folder at the end.
//
// Capture's View (spec §2.1): App.tsx:841-1243 — the module's own tabs
// (live|upload|link), the setup summary, the live meters and the work area — reading
// everything from the Activity's context. Mounted only while Capture is the
// current route; unmounting it loses nothing but scroll position and the tab
// choice's DOM (the choice itself is Activity state, so coming back lands on
// the same tab — §3.4). What left this file in P5: the wordmark and version
// chip (the shell's Sidebar), the session badge with Cancel/Stop (the shell's
// SessionStrip, fed by `ModuleStatus`), and the recap and countdown modals
// (the Activity, so they are visible from every route — MEE-219). The tab
// gate that hid the tabs while live is gone too: navigation while a meeting
// runs is the point (§3.3), and the tabs are just navigation inside Capture.
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Popover } from "radix-ui";
import { CircleAlertIcon } from "lucide-react";
import { cn } from "@arvid/core/lib/utils";
import { Button } from "@/components/ui/button";
import { CaptionsSection } from "@/modules/capture/views/captions";
import { NotesSection } from "@/modules/capture/views/notes";
import { VisualsSection } from "@/modules/capture/views/visuals";
import { IMAGE_ROW_LINES } from "@/modules/capture/lib/panelBridge";
import { BalanceLine } from "@/modules/capture/views/balance";
import { SetupBox, SetupSummary } from "@/modules/capture/views/setup-box";
import { setupHint, taken } from "@/modules/capture/lib/setupPlan";
import { UploadView } from "@/modules/capture/views/UploadView";
import { AddFileView } from "@/modules/capture/views/AddFileView";
import { PanelHiddenLine, PanelKeyRefusedLine } from "@/modules/capture/views/panel-hidden";
import { AddFileButton } from "@/modules/capture/views/add-button";
import { meetingHasPage } from "@/modules/capture/hooks/useAddDraft";
import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { shownButtons } from "@/modules/capture/lib/myLanguages";
import { LinkView, LINK_IMPORT } from "@/modules/capture/views/LinkView";
import { NotConnectedLine } from "@/modules/capture/views/not-connected-line";
import { useSetupPicks } from "@/modules/capture/hooks/useSetupPicks";
import { useSetupRequest } from "@/modules/capture/hooks/useSetupRequest";
import { useNeedsConnect } from "@/modules/capture/views/connect-step";
import type { ViewProps } from "@/shell/contract";
import { useShell } from "@/shell/services";
import { useCaptureSession } from "../activity/useCaptureSession";

const TABS = ["live", "upload", "link"] as const;
type Tab = (typeof TABS)[number];
const isTab = (v: string | undefined): v is Tab => (TABS as readonly string[]).includes(v ?? "") && (LINK_IMPORT || v !== "link");

export function CaptureView({ params }: ViewProps) {
  const { t, navigate } = useShell();
  const {
    // header
    isLiveOrFinalizing, starting, view, setView, captions,
    // setup summary + popover
    inSession, dualMode, setDualMode, yourLang, theirLang, myLanguages,
    translateTo, setTranslateTo, devices, deviceId, setDeviceId,
    serverUrl, token, ready, readyKnown, notReadyHintKey, arvidAccount, openSettings, meetingOver, onClearAll, onStart,
    // the live bar
    error, warning, accountBalance, buyPhotos, noCreditsToStart,
    startPayer, onStartOwn, ownCreditsNext, notConnectedToStart,
    // work area
    details, patchDetails, prefillFromCalendar, startedAt, notes, setNotes, notesSave, visuals, addImage, openCamera,
    takeScreenshot, screenshotNotice, openScreenSettings, shortcutRefusedKey, shortcutKey, panelHidden, showPanel, panelKey, panelKeyRefused, screenshotsRead, openImages,
    // upload / from-a-link tabs
    uploadJobs, uploadSubmit, uploadAppendJob, syncLibraryFolder,
    // sync state + Open folder (header)
    syncStatus, folderName, transcriptPath, openFolder,
    // added sound files
    addedFiles, addDraft,
  } = useCaptureSession();

  // Visual context (MEE-214) is offered exactly while the hook accepts: in
  // session and not yet over — `inSession && !meetingOver` is the notes
  // writer's `live` with the "genuinely went live" latch on top. The strip
  // stays on screen after the meeting while there is something to show.
  const imagesEnabled = inSession && !meetingOver;
  const showCaptions = isLiveOrFinalizing || captions.history.length > 0;
  // The setup box. The languages go to the server at create time (the
  // recognizer is picked for them) and cannot change once the meeting runs, so
  // every meeting gets one look at them: as the words beside Start, or in the
  // box. Start starts only when the box has everything; otherwise it opens the
  // box, whose own "Start recording" starts.
  const [setupOpen, setSetupOpen] = useState(false);
  // What depends on the MEETING — where it is, what the other side speaks — is
  // preset for every meeting (useSetupPicks: the calendar, else the last
  // meeting) and marked as such in the box, one click from changing; what
  // belongs to the user (their own language, mic, translation target) is
  // remembered. The box's Start waits for both. Going live presets them again
  // for the next meeting and closes the box: a stale `setupOpen` would pop it
  // open unasked when the meeting ends.
  const picks = useSetupPicks({ dualMode, setDualMode, theirSaved: theirLang !== null, inSession });
  const pickedWhere = picks.whereFrom !== null;
  const pickedTheir = picks.theirFrom !== null;
  // What is pressed is the choice, if the service in use takes it. What they speak is also picked for this meeting.
  const { mine, offered } = myLanguages;
  const youPressed = taken(yourLang, offered);
  const theirPressed = pickedTheir ? taken(theirLang, offered) : null;
  // The first thing still missing, in the order it is asked.
  const needsConnect = useNeedsConnect();
  const hint = setupHint({ needsConnect, pickedWhere, dual: dualMode, youPressed, theirPressed });
  const setupReady = hint === null;
  const openSetup = () => { void prefillFromCalendar().then(picks.fromEvent); setSetupOpen(true); };
  // A language pressed for a recording that waits on the Add page is not given up to a new button either.
  const waiting = addDraft.draft.language;
  const pickYour = (code: string) => myLanguages.choose("your", code, [dualMode ? theirPressed : null, waiting], offered);
  // A language found on the Add page is the recording's own and never changes "You speak".
  const pickAdded = (code: string) => { myLanguages.choose("added", code, [youPressed, theirPressed], APP_LANGUAGES); addDraft.set({ language: code }); };
  const pickTheir = (code: string) => { myLanguages.choose("their", code, [youPressed, waiting], offered); picks.chooseTheir(); };
  useEffect(() => { if (inSession) setSetupOpen(false); }, [inSession]);
  const canStart = ready && !starting;

  // Sub-navigation by route params (§3.4): Hjem's primary action lands on the
  // live tab with `{ view: "live", setup: "open" }` (the box, below). Applied on mount and whenever the param
  // changes; a navigation without the param (the sidebar entry) leaves the tab
  // where the user left it, since `view` is Activity state.
  const requestedTab = params?.view;
  useEffect(() => {
    if (isTab(requestedTab)) setView(requestedTab);
  }, [requestedTab, setView]);
  // Hjem's primary action opens the box; the meeting-detected card's "Start recording" opens it too, with the calendar's event applied first.
  // Idle, the calendar's event is already in the choices, so the words beside Start say what Start records: applied when
  // the page opens, when the meeting ends, and whenever the calendar's status changes.
  const fromEventRef = useRef(picks.fromEvent);
  fromEventRef.current = picks.fromEvent;
  useEffect(() => {
    if (inSession) return;
    const apply = () => { void prefillFromCalendar().then((event) => fromEventRef.current(event)); };
    apply();
    let alive = true;
    let unlisten: (() => void) | null = null;
    listen("calendar:status", apply).then((un) => { if (alive) unlisten = un; else un(); }, () => {});
    return () => { alive = false; unlisten?.(); };
  }, [inSession, prefillFromCalendar]);
  useSetupRequest({ params, inSession, canStart, prefill: prefillFromCalendar, onEvent: picks.fromEvent, openBox: openSetup });
  // Upload is not offered on an Arvid account, and the answer comes after mount: a route parameter that opened it
  // before is closed again.
  const addOffered = addedFiles !== null && addDraft.offer.offered;
  useEffect(() => { if ((arvidAccount || addOffered) && view === "upload") setView("live"); }, [arvidAccount, addOffered, view, setView]);
  // The Add page is shown by the route. Where files are not offered and nothing waits on the page, or while a live meeting
  // starts or runs, the route goes to Capture itself and does not come back by itself.
  const onAddRoute = params?.view === "file";
  const addPage = onAddRoute && addedFiles !== null && (addOffered || addDraft.kept) && !addDraft.recording;
  useEffect(() => { if (onAddRoute && !addPage) navigate({ module: "capture" }); }, [onAddRoute, addPage, navigate]);
  const stillThere = useRef(false);
  stillThere.current = addPage;
  useEffect(() => () => { stillThere.current = false; }, []);
  const openMeeting = (folder: string) => navigate({ module: "meetings", params: { id: folder } });
  // Arriving from the card: show the event's title before Start (keyed on the param only — a changing callback must not re-apply setView).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (requestedTab === "live") void prefillFromCalendar(); }, [requestedTab]);

  if (addPage && addedFiles) {
    return (
      <AddFileView
        draft={addDraft}
        added={addedFiles}
        buttons={shownButtons(mine, APP_LANGUAGES, addDraft.language)}
        onLanguage={pickAdded}
        onBack={() => navigate({ module: "capture" })}
        onAdded={(folder) => { void meetingHasPage().then((has) => { if (has && stillThere.current) openMeeting(folder); }); }}
        onOpen={openMeeting}
      />
    );
  }

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {/* The module's own tabs — Capture's sub-navigation, always available.
          The session badge and its Cancel/Stop that used to sit at the right
          of this row are the shell's SessionStrip now. */}
      {/* One row: tabs and the sync state left; on the idle live tab, the
          setup summary and the actions pinned right. The footer that used to
          carry the sync state and "ready" is gone — the session strip says
          what the session is doing. The actions take the rest of the row and
          the summary line in them gives way: the microphone first, then the
          names. The row WRAPS: only when less than the actions' least width
          (560px) is left beside the tabs and the sync words do the actions
          drop to a second row, rather than off-screen. */}
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/70 px-6 py-3">
        <div className="flex gap-1">
          <Button variant={view === "live" ? "secondary" : "ghost"} size="sm" onClick={() => setView("live")}>{t("capture.header.tabLive")}</Button>
          {!arvidAccount && !addOffered && (
            <Button variant={view === "upload" ? "secondary" : "ghost"} size="sm" onClick={() => setView("upload")}>{t("capture.header.tabUpload")}</Button>
          )}
          {LINK_IMPORT && (
            <Button variant={view === "link" ? "secondary" : "ghost"} size="sm" onClick={() => setView("link")}>{t("capture.header.tabLink")}</Button>
          )}
        </div>
        <div className="flex items-center gap-3">
          {/* "off" is the MEE-84 latch: a 401/403/503 killed sync for this run.
              Deliberately NOT gated on folderName — the launch sweep can latch it
              seconds after start-up, before any meeting exists in this run, which
              is exactly how a two-day upload outage went unnoticed (2026-08-06). It
              cannot fire from being unconfigured: with no server/token no run
              happens, so status stays "idle". A button, because the cause is nearly
              always the credentials that now live behind ⌘,. */}
          {syncStatus === "off" && (
            <button
              type="button"
              title={t("capture.footer.syncOffTitle")}
              aria-label={t("capture.footer.syncOffLabel")}
              onClick={openSettings}
              className="rounded-md border border-amber-700/40 bg-amber-500/15 px-2 py-0.5 text-xs text-amber-700 transition-colors hover:border-amber-700"
            >
              {t("capture.footer.syncOff")}
            </button>
          )}
          {folderName !== null && syncStatus !== "idle" && syncStatus !== "off" && (
            <span className="text-xs text-muted-foreground">
              {syncStatus === "syncing" ? t("capture.footer.syncing") : syncStatus === "synced" ? t("capture.footer.synced") : t("capture.footer.syncPartial")}
            </span>
          )}
          {startedAt != null && transcriptPath && (
            <button onClick={openFolder} className="rounded-md border border-border/60 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
              {t("capture.footer.openFolder")}
            </button>
          )}
        </div>

        {view === "live" && !inSession && (
          /* MEE-138: the actions are their own right-anchored container, LAST,
             so nothing the setup does can move Start. The per-meeting choices
             collapse to one summary line whose popover holds the controls; it
             exists only while idle, so none of them is editable in session
             (MEE-126: a field editable mid-meeting re-keyed the SSE and killed
             captions for the rest of the session). */
          <Popover.Root open={setupOpen} onOpenChange={(open) => (open ? openSetup() : setSetupOpen(false))}>
          {/* The box anchors on the whole actions block, so it opens under
              Start and the summary alike. */}
          <Popover.Anchor asChild>
          <div className="ml-auto flex min-w-[560px] flex-1 items-center justify-end gap-2">
            {/* Not ready (full build: the gateway URL or token unset; open build: no sign-in or setup files): the
                reason Start is grey, in words, with the way in to Settings beside it. Without it a fresh install shows
                a disabled Start and no explanation. The precise reason is its tooltip. First in the block and pushed
                left, so it never moves Start. Shown only once the answer has come: the open build asks Rust at launch,
                and a line that flashes on every start would say something false. */}
            {!ready && readyKnown && (
              <p className="mr-auto flex min-w-0 items-center gap-1.5 text-xs text-amber-700" title={t(notReadyHintKey)}>
                <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{t("capture.setup.notConnected")}</span>
                <Button variant="link" size="xs" className="h-auto p-0 text-xs text-foreground underline" onClick={openSettings}>
                  {t("capture.setup.openSettings")}
                </Button>
              </p>
            )}
            <AddFileButton />
            {/* What the next meeting will use, as quiet words; a click opens the box, also while Start cannot start
                (the choices can be made while the service gets ready). */}
            <SetupSummary
              pickedWhere={pickedWhere} dualMode={dualMode}
              youPressed={youPressed} theirPressed={theirPressed}
              translateTo={arvidAccount ? null : translateTo} devices={devices} deviceId={deviceId}
              hint={hint} ready={ready}
            />
            {/* Clear's home since the details bar was deleted — without
                it onClearAll is unreachable and nothing can empty the
                notes body or the captions panel. Ghost + an extra margin
                so the button that THROWS WORK AWAY never sits flush
                against Start. NB `meetingOver` does not imply this branch
                renders: on an auto-end (STT death, max duration) it goes
                true while the WS still reconnects, so the button appears
                only after Stop — same as it always behaved. */}
            {meetingOver && (
              <Button
                variant="ghost"
                size="sm"
                className="mr-2"
                title={t("capture.setup.clearTitle")}
                onClick={onClearAll}
              >
                {t("capture.setup.clear")}
              </Button>
            )}
            {/* Start opens (and, pressed again, closes) the box, with the calendar's event and the last meeting's choices already in it; the box's own
                Start records. The tooltip lives on this SPAN, not on the Button: the Button base class carries
                `disabled:pointer-events-none`, so a disabled Start receives no hover at all and its own `title` could
                never render — the one state where the explanation is the whole point. Disabled while starting: a
                second start() on an in-flight session. Green (--go), not the default primary: Start and Stop are a
                go/stop pair. */}
            <span
              className="inline-flex shrink-0"
              title={!ready ? t(notReadyHintKey) : undefined}
            >
              <Button
                size="sm"
                className="bg-go text-white hover:bg-go/90"
                disabled={!canStart}
                aria-haspopup="dialog"
                aria-expanded={setupOpen}
                data-setup-toggle
                onClick={() => (setupOpen ? setSetupOpen(false) : openSetup())}
              >
                {t("capture.setup.start")}
              </Button>
            </span>
          </div>
          </Popover.Anchor>
          <SetupBox
            pickedWhere={pickedWhere}
            dualMode={dualMode} setDualMode={picks.chooseWhere} whereFrom={picks.whereFrom} theirFrom={picks.theirFrom}
            title={details.name} onTitle={(name) => patchDetails({ name })} participants={details.participants}
            youPressed={youPressed} theirPressed={theirPressed} onYour={pickYour} onTheir={pickTheir}
            mine={mine} offered={offered}
            translateTo={translateTo} setTranslateTo={setTranslateTo} arvidAccount={arvidAccount}
            devices={devices} deviceId={deviceId} setDeviceId={setDeviceId}
            canStart={canStart && setupReady}
            hint={hint}
            onStart={() => { setSetupOpen(false); onStart(); }}
          />
          </Popover.Root>
        )}
      </header>

      {/* The full-width meeting-details bar is gone. Name, participants, topic
          and references now live as the notes page's title + byline — see
          NotesSection. `details` state and everything downstream of it
          (MeetingMetadata, the transcript header, meeting.json) is unchanged. */}

      {view === "live" ? (
        <>
          {/* ── LIVE BAR ──────────────────────────────────────────────
              Idle, the setup is a summary line in the header. Live, how the sound is doing is the session strip's
              (the recording line, on every page), so this row only carries what is left to act on: the
              balance, errors and warnings. */}
          {(inSession || error || warning || ownCreditsNext) && (
          <div className="shrink-0 border-b border-border/70 px-6 py-3 empty:hidden">
            {inSession && <BalanceLine balance={accountBalance} onBuyPhotos={buyPhotos} />}
            {error && (startPayer !== null ? (
              <p className="pt-2 font-mono text-xs text-destructive">
                {t("capture.balance.startPayer", { name: startPayer })}{" "}
                <Button type="button" variant="link" size="xs" className="h-auto p-0 font-mono text-xs" onClick={() => (setupReady ? onStartOwn() : openSetup())}>
                  {t("capture.balance.useOwnCredits")}
                </Button>
              </p>
            ) : noCreditsToStart ? (
              <p className="pt-2 font-mono text-xs text-destructive">
                {t("capture.balance.startNoCredits")}{" "}
                <Button type="button" variant="link" size="xs" className="h-auto p-0 font-mono text-xs" onClick={buyPhotos}>
                  {t("capture.balance.buyCredits")}
                </Button>
              </p>
            ) : notConnectedToStart ? <NotConnectedLine kind={notConnectedToStart} error={error} />
              : <p className="pt-2 font-mono text-xs text-destructive">{error}</p>)}
            {ownCreditsNext && <p className="pt-2 font-mono text-xs text-muted-foreground">{t("capture.balance.ownCreditsNext")}</p>}
            {warning && <p className="pt-2 font-mono text-xs text-amber-700">{warning}</p>}
          </div>
          )}

          {/* ── The panel was hidden by the person: say so, and give the way back. ── */}
          {panelKeyRefused && <PanelKeyRefusedLine shortcut={panelKeyRefused} />}
          {panelHidden && <PanelHiddenLine onShow={showPanel} shortcut={panelKey} />}

          {/* ── VISUAL CONTEXT — photos for the running meeting ──────── */}
          {(imagesEnabled || visuals.length > 0 || screenshotNotice !== null) && (
            <VisualsSection entries={visuals.slice(-IMAGE_ROW_LINES)} total={visuals.length} onAll={openImages} enabled={imagesEnabled} onImage={addImage} onCamera={openCamera}
              onScreenshot={takeScreenshot} screenshotNotice={screenshotNotice} onScreenSettings={openScreenSettings} onBuyPhotos={buyPhotos} screenshotsRead={screenshotsRead}
              shortcutRefused={shortcutRefusedKey} shortcutKey={shortcutKey} />
          )}

          {/* ── WORK AREA — notes left, captions right ───────────────── */}
          {/* Captions take a column only once there is something to read in
              it; idle, the notes page has the full width. */}
          <div className={cn(
            "grid min-h-0 flex-1 gap-5 px-6 py-5",
            showCaptions ? "grid-cols-[1.45fr_1fr]" : "grid-cols-1",
          )}>
            {/* The notes page renders from launch, not from Start, so the
                agenda can be written before the meeting exists (it persists to
                the holding file and is adopted into the event folder at Start). */}
            <NotesSection
              details={details}
              onDetails={patchDetails}
              titleLocked={meetingOver}
              notes={notes}
              onNotes={setNotes}
              onFlush={() => void notesSave.flush()}
              statusLine={
                startedAt == null
                  ? t("capture.notes.statusNotStarted")
                  : notesSave.savedPath ? t("capture.notes.statusSaved") : t("capture.notes.statusUnsaved")
              }
            />

            {showCaptions && (
              <div className="flex min-h-0 flex-col">
                <CaptionsSection captions={captions} isLive={isLiveOrFinalizing} />
              </div>
            )}
          </div>
        </>
      ) : view === "upload" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <UploadView jobs={uploadJobs} submit={uploadSubmit}
            configured={Boolean(serverUrl && token)} openSettings={openSettings} />
        </div>
      ) : view === "link" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <LinkView jobs={uploadJobs} submit={uploadSubmit} appendJob={uploadAppendJob} onImportComplete={syncLibraryFolder} />
        </div>
      ) : null}

    </div>
  );
}
