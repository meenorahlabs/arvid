// The floating meeting panel — it opens as a full-height strip at the screen's
// right edge, beside the Zoom/Teams window while the main Capture window is
// buried behind it, and can be dragged by its title bar and made shorter.
//
// Props-driven on purpose: main owns the meeting, this is a VIEW of it. The
// only state here is which tab is open, the note being typed, the Arvid Help
// ask armed or being typed, and an image send in flight, because main is the
// single writer of notes.txt and of the
// event folder — the notes and the photos the panel shows are the ones main
// put in the snapshot, and the panel only ever adds to them. Copy comes in
// as `t` too: the panel webview has no shell context, so Panel.tsx builds one
// from the stored locale and hands it down.
//
// Shape: a header that never goes away (status, clock, window controls, stop —
// and the camera, MEE-229: it is a session action, not an Images-tab action, so
// it is reachable from every tab and never hidden behind the one the panel does
// not open on), a body that is one of four tabs — Transcript, Notes, Images
// (photos + a +), or Arvid Help (tap to ask out loud, or type;
// the armed ask and the typed question live HERE, like the note draft, so a
// glance at the transcript mid-ask loses nothing) — the quick note with its ★
// under every tab, and the tab bar at the bottom. Everything
// is sized for a strip: tiny type, tight padding, one column, and the body takes
// the height left.

import { useEffect, useState } from "react";
import { AppWindowIcon, EyeOffIcon, MonitorIcon } from "lucide-react";
import { cn } from "@arvid/core/lib/utils";
import {
  LegStatusDot,
  legDegraded,
} from "@/components/blocks/leg-status-dot";
import { ImageButtons } from "@/modules/capture/views/image-buttons";
import { OpenInMenu } from "@/components/blocks/open-in-menu";
import { chosenOf, readAssistants, type AssistantKey } from "@/lib/assistantLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { MessageKey, Translate } from "@/shell/services";
import {
  formatElapsed,
  type PanelAsk, type PanelPhase, type PanelSnapshot, type VisualSendOutcome, type VisualSource,
} from "@/modules/capture/lib/panelBridge";
import { PanelAssist, ASSIST_TAB, type ArmedAsk } from "./PanelAssist";
import { PanelImages } from "./PanelImages";
import { PanelNotes } from "./PanelNotes";
import { PanelTranscript } from "./PanelTranscript";
import { usePanelImages } from "./usePanelImages";

// Phases in which a meeting is being recorded; the notice is shown only then.
const RECORDING_PHASES: ReadonlySet<PanelPhase> = new Set<PanelPhase>(["live", "reconnecting", "interrupted"]);

// A word only when the phase is worth a word — `live` is the normal state and
// labelling it just adds noise to a strip that has none to spare.
const PHASE_WORD: Record<PanelPhase, MessageKey | null> = {
  idle: "capture.panel.phaseIdle",
  starting: "capture.panel.phaseStarting",
  live: null,
  reconnecting: "capture.panel.phaseReconnecting",
  interrupted: "capture.panel.phaseInterrupted",
  finalizing: "capture.panel.phaseFinalizing",
  ended: "capture.panel.phaseEnded",
};

// The stop control exists only while there is something to stop. `starting`
// gets "Cancel" (nothing has been recorded yet); finalizing/ended/idle get no
// button at all, since a click main would ignore is worse than no button.
const STOP_LABEL: Partial<Record<PanelPhase, MessageKey>> = {
  starting: "capture.panel.cancel",
  live: "capture.panel.stop",
  reconnecting: "capture.panel.stop",
  interrupted: "capture.panel.stop",
};

// Exactly the four views the panel has. Nothing else exists in the product.
// The keys are the DOM ids (`panel-tab-…`), kept as they were.
type PanelTab = "samtale" | "notater" | "bilder" | "hjelp";
const TABS: ReadonlyArray<{ key: PanelTab; label: MessageKey }> = [
  { key: "samtale", label: "capture.panel.tabTranscript" },
  { key: "notater", label: "capture.panel.tabNotes" },
  { key: "bilder", label: "capture.panel.tabImages" },
  { key: "hjelp", label: "capture.panel.tabAssist" },
];

export function PanelView({
  snapshot,
  stale,
  elapsedSeconds,
  t,
  onStop,
  onNote,
  onVisual,
  onCamera,
  onScreenshot,
  onOpenImages,
  onAsk,
  onOpenAssist,
  onHide,
  onShowMain,
  onMoveDisplay,
  onKeyboard,
  onOpenInAssistant,
  onTeam,
}: {
  snapshot: PanelSnapshot | null;
  stale: boolean;
  elapsedSeconds: number;
  t: Translate;
  onStop: () => void;
  onNote: (text: string) => void;
  /** The panel's `sendVisual`: resolves with what became of the photo. */
  onVisual: (bytes: Uint8Array, mime: string, source: VisualSource) => Promise<VisualSendOutcome>;
  /** The panel's `sendCamera`: asks MAIN to open its viewfinder — the button
   *  is in the header (see below). The panel never opens a camera itself —
   *  acquiring one in this webview permanently mutes the mic main holds. */
  onCamera: () => void;
  /** The panel's `sendScreenshot`: asks MAIN to take one; Rust hides the panel for it. */
  onScreenshot: () => void;
  /** The panel's `sendOpenImages`: asks MAIN to open its larger view of every image. */
  onOpenImages: () => void;
  /** The panel's `sendAsk`: an Arvid Help ask for main to forward — a span of
   *  two tap clocks or a typed question; no audio leaves this webview. */
  onAsk: (ask: PanelAsk) => void;
  /** The panel's `sendOpenAssist`: asks MAIN to open Help in its window, where
   *  the answer is read — a `ready` row calls onShowMain first, then this. */
  onOpenAssist: () => void;
  /** The panel's `sendHide`: asks MAIN to hide the panel (the shortcut, when held, is in the label). */
  onHide: () => void;
  onShowMain: () => void;
  onMoveDisplay: () => void;
  /** The panel's `takeKeyboard`: a press on a text field asks Rust for the
   *  keyboard (Windows; a no-op on macOS). */
  onKeyboard: () => void;
  /** The panel's `sendOpenInAssistant`: asks MAIN to open the meeting in the picked assistant. */
  onOpenInAssistant: (app: AssistantKey) => void;
  /** The panel's `pickTeam`: asks MAIN to make the running meeting Team or Private; drawn only while the snapshot has a choice. */
  onTeam?: (v: "team" | "private") => void;
}) {
  const [tab, setTab] = useState<PanelTab>("samtale");
  // Held here rather than in the Notes body so a half-typed note survives a
  // glance at the transcript.
  const [note, setNote] = useState("");
  // And for the Arvid Help ask — armed by one tap, closed by the next — and
  // the question being typed: a glance at the transcript between them must
  // drop neither. Contact lost mid-ask drops the armed one HERE, whichever tab
  // is shown, since its second tap could never reach main.
  const [listening, setListening] = useState<ArmedAsk | null>(null);
  const [askText, setAskText] = useState("");
  useEffect(() => {
    if (stale) setListening(null);
  }, [stale]);
  // Likewise for an image send in flight and its verdict (see usePanelImages).
  const images = usePanelImages(onVisual);

  if (!snapshot) {
    return (
      <div className="flex h-screen flex-col items-center justify-center bg-background px-3 text-foreground">
        <p className="text-center text-xs text-muted-foreground">
          {t("capture.panel.connecting")}
        </p>
      </div>
    );
  }

  const submitNote = () => {
    const text = note.trim();
    if (!text) return;
    onNote(text);
    setNote("");
  };

  const phaseWord = PHASE_WORD[snapshot.phase];
  const stopLabel = STOP_LABEL[snapshot.phase];
  // Dead while stale like the note input: a photo main will never hear is worse
  // than a disabled button. And only while main says it takes one (`imagesOpen`,
  // main's own gate on the wire), so nothing invites a refusal the main strip
  // would not. The camera and the Images + share this exact gate.
  const imagesEnabled = !stale && snapshot.imagesOpen;
  // What main offers, read strictly: no list, or no known key, shows no button.
  const assistants = readAssistants(snapshot.assistants);

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      {stale && (
        // role=status, not a bare paragraph: this appears without any user
        // action and is the one thing that invalidates everything below it.
        <p
          role="status"
          className="shrink-0 bg-warning/10 px-3 py-1 text-xs text-warning"
        >
          {t("capture.panel.lostContact")}
        </p>
      )}

      <header className="shrink-0 space-y-1 border-b border-border/70 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <LegStatusDot
            side="you"
            up={snapshot.legStatus.you}
            degraded={legDegraded(snapshot.degradedLegs, "you")}
            muted={snapshot.micMuted}
          />
          {/* A mono meeting has no them leg; a second dot would invent one. */}
          {snapshot.dual && (
            <LegStatusDot
              side="them"
              up={snapshot.legStatus.them}
              degraded={legDegraded(snapshot.degradedLegs, "them")}
            />
          )}
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {formatElapsed(elapsedSeconds)}
          </span>
          <div className="ml-auto flex items-center gap-0.5">
            {/* Never disabled by `stale`: these go to Rust, not to main, so
                they work when main is unreachable — which is exactly when the
                operator needs "Show Capture". */}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("capture.panel.showMain")}
              title={t("capture.panel.showMain")}
              onClick={onShowMain}
              className="text-muted-foreground"
            >
              <AppWindowIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("capture.panel.moveDisplay")}
              title={t("capture.panel.moveDisplay")}
              onClick={onMoveDisplay}
              className="text-muted-foreground"
            >
              <MonitorIcon />
            </Button>
            {/* In the header, not a tab: stopping must work from either view. */}
            {stopLabel && (
              <Button
                variant="destructive"
                size="xs"
                disabled={stale}
                onClick={onStop}
                className="ml-1"
              >
                {t(stopLabel)}
              </Button>
            )}
          </div>
        </div>
        {/* The name has its own line; Take a photo and Screenshot sit on a row
            under it at every panel width, so two labelled buttons never crowd
            the name at the panel's 240px minimum width (panel.rs MIN_WIDTH).
            Both are disabled, not hidden, when main takes no image, so they
            never move under the cursor. Each only asks main. */}
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate font-display text-sm leading-tight" title={snapshot.name}>
            {snapshot.name}
          </p>
          {/* Takes the panel off the screen without touching the meeting or the call's focus. Asks main, which
              holds the fact that it is hidden, so it waits on `stale` like Stop. */}
          <Button variant="ghost" size="xs" disabled={stale} onClick={onHide} className="shrink-0 text-muted-foreground">
            <EyeOffIcon />
            {snapshot.hideKey ? t("capture.panel.hideKey", { key: snapshot.hideKey }) : t("capture.panel.hide")}
          </Button>
        </div>
        <div className="@container">
          <div className="flex flex-wrap items-center gap-2">
            <ImageButtons panel t={t} disabled={!imagesEnabled} onCamera={onCamera} onScreenshot={onScreenshot} />
            {RECORDING_PHASES.has(snapshot.phase) && assistants.length > 0 && (
              <OpenInMenu panel t={t} assistants={assistants} chosen={chosenOf(snapshot.assistantChosen, assistants)} disabled={stale}
                closeOn={tab} onOpen={onOpenInAssistant} className="h-[34px] basis-full @min-[440px]:basis-auto" />
            )}
          </div>
        </div>
        {snapshot.team != null && onTeam && (
          <div role="group" aria-label={t("capture.team.whoSees")} className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground" aria-hidden="true">{t("capture.team.whoSees")}</span>
            {(["team", "private"] as const).map((c) => (
              <Button key={c} variant={snapshot.team === c ? "default" : "outline"} size="xs" aria-pressed={snapshot.team === c} disabled={stale} onClick={() => onTeam(c)}>
                {t(c === "team" ? "capture.team.team" : "capture.team.private")}
              </Button>
            ))}
          </div>
        )}
        {phaseWord && (
          <p className="text-xs text-muted-foreground">
            {t(phaseWord)}
          </p>
        )}
        {RECORDING_PHASES.has(snapshot.phase) && (
          <p className="text-xs leading-snug text-muted-foreground">
            {t("capture.recordingNotice")}
          </p>
        )}
      </header>

      <div
        role="tabpanel"
        id={`panel-tab-${tab}`}
        aria-labelledby={`panel-tabbtn-${tab}`}
        className="flex min-h-0 flex-1 flex-col"
      >
        {tab === "samtale" ? (
          <PanelTranscript tail={snapshot.tail} interim={snapshot.interim} t={t} />
        ) : tab === "hjelp" ? (
          <PanelAssist
            snapshot={snapshot}
            stale={stale}
            t={t}
            listening={listening}
            setListening={setListening}
            text={askText}
            setText={setAskText}
            onAsk={onAsk}
            onOpenAssist={onOpenAssist}
            onShowMain={onShowMain}
            onKeyboard={onKeyboard}
          />
        ) : tab === "bilder" ? (
          <PanelImages
            visuals={snapshot.visuals}
            total={snapshot.visualsTotal}
            onOpenImages={onOpenImages}
            enabled={imagesEnabled}
            images={images}
            t={t}
            screenshotsRead={snapshot.screenshotsRead}
          />
        ) : (
          <PanelNotes notes={snapshot.notes} sheet={snapshot.sheet ?? null} meeting={snapshot.startedAt} t={t} />
        )}
      </div>

      {/* The quick note sits under every tab, not only Notes: "that was
          important" is the commonest need in a meeting, and it must not cost a
          tab switch and back. ★ adds a timestamped "★ Marked" note through the
          same panel:note as a typed one, so main needs nothing new. */}
      <div className="flex shrink-0 items-center gap-1.5 border-t border-border/70 px-3 py-2">
        <Input
          aria-label={t("capture.panel.quickNote")}
          placeholder={t("capture.panel.quickNotePlaceholder")}
          value={note}
          disabled={stale}
          // pointerdown, not focus: Chromium dispatches focus/blur only
          // while the page has focus, and in a non-activating window it
          // has none until Rust activates it, so focus would never fire.
          // Pointer events arrive regardless, touch and pen included.
          // The release is Rust's (Focused(false)), hence no onBlur.
          // Not while disabled: pointer events reach a disabled field
          // too, and a greyed field must not activate Arvid for nothing.
          onPointerDown={stale ? undefined : onKeyboard}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submitNote();
            }
          }}
          className="min-w-0 flex-1 text-xs"
        />
        {/* A button, not a field: a click here needs no keyboard, so it never
            asks Rust for one (on Windows the meeting app keeps it). */}
        <Button
          variant="outline"
          size="icon-xs"
          disabled={stale}
          aria-label={t("capture.panel.mark")}
          title={t("capture.panel.mark")}
          onClick={() => onNote(t("capture.panel.markNote"))}
          className="shrink-0"
        >
          ★
        </Button>
      </div>

      {/* Bottom tab bar. Deliberately not disabled by `stale`: switching views
          is local, and the operator may want to read notes while main is gone. */}
      <nav role="tablist" aria-label={t("capture.panel.tablist")} className="flex shrink-0">
        {TABS.filter((tab) => ASSIST_TAB || tab.key !== "hjelp").map(({ key, label }) => (
          <button
            key={key}
            id={`panel-tabbtn-${key}`}
            type="button"
            role="tab"
            aria-selected={tab === key}
            aria-controls={`panel-tab-${key}`}
            onClick={() => setTab(key)}
            className={cn(
              "flex-1 border-t-2 py-2 text-xs transition-colors outline-none focus-visible:bg-muted",
              tab === key
                ? "border-foreground text-foreground"
                : "border-border/70 text-muted-foreground hover:text-foreground",
            )}
          >
            {t(label)}
          </button>
        ))}
      </nav>
    </div>
  );
}
