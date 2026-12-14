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
import { Popover } from "radix-ui";
import { LegStatusDot, legDegraded } from "@/components/blocks/leg-status-dot";
import { cn } from "@arvid/core/lib/utils";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { CaptionsSection } from "@/modules/capture/views/captions";
import { NotesSection } from "@/modules/capture/views/notes";
import { VisualsSection } from "@/modules/capture/views/visuals";
import { IMAGE_ROW_LINES } from "@/modules/capture/lib/panelBridge";
import { BalanceLine } from "@/modules/capture/views/balance";
import { SetupBox, SetupSummary, type SetupHint } from "@/modules/capture/views/setup-box";
import { UploadView } from "@/modules/capture/views/UploadView";
import { AddFileView } from "@/modules/capture/views/AddFileView";
import { AddFileButton } from "@/modules/capture/views/add-button";
import { meetingHasPage } from "@/modules/capture/hooks/useAddDraft";
import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { shownButtons } from "@/modules/capture/lib/myLanguages";
import { LinkView, LINK_IMPORT } from "@/modules/capture/views/LinkView";
import type { ViewProps } from "@/shell/contract";
import { useShell } from "@/shell/services";
import { useCaptureSession } from "../activity/useCaptureSession";

const sectionLabel =
  "block font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground";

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
    serverUrl, token, ready, notReadyHintKey, arvidAccount, openSettings, meetingOver, onClearAll, onStart,
    // live meters
    dual, legStatus, micMuted, meterRef, themMeterRef, error, warning, accountBalance, buyPhotos, noCreditsToStart,
    startPayer, onStartOwn, ownCreditsNext,
    // work area
    details, patchDetails, prefillFromCalendar, startedAt, notes, setNotes, notesSave, visuals, addImage, openCamera,
    takeScreenshot, screenshotNotice, openScreenSettings, shortcutRefusedKey, shortcutKey, screenshotsRead, openImages,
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
  // The setup box. Start opens it rather than starting: the languages go to
  // the server at create time (the recognizer is picked for them) and cannot
  // change once the meeting runs, so every meeting gets one look at them. The
  // box's own Start is what starts.
  const [setupOpen, setSetupOpen] = useState(false);
  // What depends on the MEETING — where it is, what the other side speaks — is
  // picked afresh for every meeting; what belongs to the user (their own
  // language, mic, translation target) is remembered. The stored `dualMode` /
  // `theirLang` are untouched: these flags only say whether THIS meeting's
  // choice has been made, and the box's Start waits for it. Reset when the
  // meeting goes live — not at the click, so a start that fails keeps them
  // for the retry and the summary stays truthful while connecting — and by
  // the View remounting. Going live also closes the box: a stale
  // `setupOpen` would pop it open unasked when the meeting ends.
  const [pickedWhere, setPickedWhere] = useState(false);
  const [pickedTheir, setPickedTheir] = useState(false);
  // What is pressed is the choice, if the service in use takes it. What they speak is also picked for this meeting.
  const { mine, offered } = myLanguages;
  const takes = (code: string | null) => (code !== null && offered.some((l) => l.code === code) ? code : null);
  const youPressed = takes(yourLang);
  const theirPressed = pickedTheir ? takes(theirLang) : null;
  // The first thing still missing, in the order it is asked.
  const hint: SetupHint | null = !pickedWhere ? "capture.setup.pickWhere"
    : youPressed === null ? "capture.setup.pickYours"
    : dualMode && theirPressed === null ? "capture.setup.pickTheir" : null;
  const setupReady = hint === null;
  const openSetup = () => { void prefillFromCalendar(); setSetupOpen(true); };
  // A language pressed for a recording that waits on the Add page is not given up to a new button either.
  const waiting = addDraft.draft.language;
  const pickYour = (code: string) => myLanguages.choose("your", code, [dualMode ? theirPressed : null, waiting], offered);
  // A language found on the Add page is the recording's own and never changes "You speak".
  const pickAdded = (code: string) => { myLanguages.choose("added", code, [youPressed, theirPressed], APP_LANGUAGES); addDraft.set({ language: code }); };
  const pickTheir = (code: string) => { myLanguages.choose("their", code, [youPressed, waiting], offered); setPickedTheir(true); };
  useEffect(() => {
    if (!inSession) return;
    setSetupOpen(false);
    setPickedWhere(false);
    setPickedTheir(false);
  }, [inSession]);
  const canStart = ready && !starting;

  // Sub-navigation by route params (§3.4): Hjem's primary action lands on the
  // live tab with `{ view: "live" }`. Applied on mount and whenever the param
  // changes; a navigation without the param (the sidebar entry) leaves the tab
  // where the user left it, since `view` is Activity state.
  const requestedTab = params?.view;
  useEffect(() => {
    if (isTab(requestedTab)) setView(requestedTab);
  }, [requestedTab, setView]);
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
              className="rounded-md border border-amber-700/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest text-amber-700 transition-colors hover:border-amber-700"
            >
              {t("capture.footer.syncOff")}
            </button>
          )}
          {folderName !== null && syncStatus !== "idle" && syncStatus !== "off" && (
            <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
              {syncStatus === "syncing" ? t("capture.footer.syncing") : syncStatus === "synced" ? t("capture.footer.synced") : t("capture.footer.syncPartial")}
            </span>
          )}
          {startedAt != null && transcriptPath && (
            <button onClick={openFolder} className="rounded-md border border-border/60 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground transition-colors hover:text-foreground">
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
          <Popover.Root open={setupOpen} onOpenChange={setSetupOpen}>
          {/* The box anchors on the whole actions block, so it opens under
              Start and the summary alike. */}
          <Popover.Anchor asChild>
          <div className="ml-auto flex min-w-[560px] flex-1 items-center justify-end gap-2">
            <AddFileButton />
            <SetupSummary
              pickedWhere={pickedWhere} dualMode={dualMode}
              youPressed={youPressed} theirPressed={theirPressed}
              translateTo={arvidAccount ? null : translateTo} devices={devices} deviceId={deviceId}
            />
            {/* Server and token live in Settings (⌘,) — see MEE-126 for why
                a modal and not a second window. This is the way IN while
                the pipeline is not ready (full build: the gateway URL or
                token unset): without it a fresh install shows a disabled
                Start and no explanation. Hidden once configured; beside
                Start because that is where the user is looking when the
                tooltip on Start's wrapper sends them here. */}
            {!ready && (
              <Button variant="outline" size="sm" onClick={openSettings}>
                {t("capture.setup.settings")}
              </Button>
            )}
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
            {/* The tooltip lives on this SPAN, not on the Button: the
                Button base class carries `disabled:pointer-events-none`,
                so a disabled Start receives no hover at all and its own
                `title` could never render — the one state where the
                explanation is the whole point. */}
            <span
              className="inline-flex shrink-0"
              title={!ready ? t(notReadyHintKey) : undefined}
            >
              {/* Opens the setup box; the box's Start starts. Disabled while
                  starting: a second start() on an in-flight session. Green
                  (--go), not the default primary: Start and Stop are a
                  go/stop pair. */}
              <Button
                size="sm"
                className="bg-go text-white hover:bg-go/90"
                disabled={!canStart}
                aria-haspopup="dialog"
                aria-expanded={setupOpen}
                onClick={openSetup}
              >
                {t("capture.setup.start")}
              </Button>
            </span>
          </div>
          </Popover.Anchor>
          <SetupBox
            pickedWhere={pickedWhere}
            dualMode={dualMode} setDualMode={(dual) => { setDualMode(dual); setPickedWhere(true); }}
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
              Idle, the setup is a summary line in the header; live, the
              meters take this row — all that's still actionable once a
              meeting is running. Errors and warnings show in either state. */}
          {(inSession || error || warning || ownCreditsNext) && (
          <div className="shrink-0 border-b border-border/70 px-6 py-3">
            {inSession && (
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                {dual ? (
                  <>
                    <section className="min-w-[200px] flex-1 space-y-1">
                      {/* The dot, not the meter, is the pipeline truth: the
                          meter reads the WORKLET and keeps bouncing through a
                          dead leg (MEE-162, option C). */}
                      <span className="flex items-center gap-1.5">
                        <LegStatusDot
                          side="you"
                          up={legStatus.you}
                          degraded={legDegraded(captions.sttDegradedLegs, "you")}
                          muted={micMuted}
                        />
                        <Label className={sectionLabel}>{t("capture.setup.you")}</Label>
                      </span>
                      <div className="h-2 w-full overflow-hidden rounded bg-muted">
                        <div ref={meterRef} className="h-full bg-primary" style={{ width: "0%" }} />
                      </div>
                    </section>
                    <section className="min-w-[200px] flex-1 space-y-1">
                      <span className="flex items-center gap-1.5">
                        <LegStatusDot
                          side="them"
                          up={legStatus.them}
                          degraded={legDegraded(captions.sttDegradedLegs, "them")}
                        />
                        <Label className={sectionLabel}>{t("capture.setup.them")}</Label>
                      </span>
                      <div className="h-2 w-full overflow-hidden rounded bg-muted">
                        <div ref={themMeterRef} className="h-full bg-blue-600" style={{ width: "0%" }} />
                      </div>
                    </section>
                    <p className="font-mono text-[10px] leading-snug text-amber-700">
                      {t("capture.live.headphonesLine1")}<br />{t("capture.live.headphonesLine2")}
                    </p>
                  </>
                ) : (
                  <section className="min-w-[240px] flex-1 space-y-1">
                    <span className="flex items-center gap-1.5">
                      <LegStatusDot
                        side="you"
                        up={legStatus.you}
                        degraded={legDegraded(captions.sttDegradedLegs, "you")}
                        muted={micMuted}
                      />
                      <Label className={sectionLabel}>{t("capture.live.inputLevel")}</Label>
                    </span>
                    <div className="h-2 w-full overflow-hidden rounded bg-muted">
                      <div ref={meterRef} className="h-full bg-primary" style={{ width: "0%" }} />
                    </div>
                  </section>
                )}
              </div>
            )}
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
            ) : <p className="pt-2 font-mono text-xs text-destructive">{error}</p>)}
            {ownCreditsNext && <p className="pt-2 font-mono text-xs text-muted-foreground">{t("capture.balance.ownCreditsNext")}</p>}
            {warning && <p className="pt-2 font-mono text-xs text-amber-700">{warning}</p>}
          </div>
          )}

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
              <div className="min-h-0 overflow-y-auto pr-1">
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
