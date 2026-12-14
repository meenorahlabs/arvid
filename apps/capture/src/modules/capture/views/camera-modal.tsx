// src/modules/capture/views/camera-modal.tsx
// The viewfinder sheet (MEE-226): aim, Take, then Keep or Retake; Keep goes
// back to aiming and the sheet closes on Done (or Escape). Pure display
// over useCamera's value — it holds no stream, writes nothing and decides
// nothing; every button is one of the hook's actions, and the hook's state
// machine (lib/cameraCapture.ts) is what makes Keep reachable only from a
// frozen frame.
//
// RENDERED BY THE ACTIVITY, not the View (CaptureSession.tsx, beside the recap
// and the countdown): the View is unmounted whenever the user is on Hjem, and
// the button that opens this lives in the floating panel — a sheet owned by
// the View would render nowhere visible, the MEE-212 hang shape.
//
// THE <video> STAYS MOUNTED IN EVERY OPEN PHASE, hidden only while the camera
// failed; under a frozen frame it stays visible with the JPEG laid over it.
// Freezing is a GRAB, not a pause: the stream keeps running underneath, which
// is what makes Retake instant. Unmounting the element would detach it and
// cost a re-attach — and a re-attach is a black viewfinder for as long as the
// camera takes to come back.
//
// ONE LAYOUT FOR EVERY OPEN PHASE (2026-09-18: "the menu moved around each
// time" on Take and Retake). The sheet is centred, so a row that comes or goes
// with the phase moves the buttons: the picker block existed only while
// aiming, and the media box took its height from whichever of the video or the
// JPEG was showing — the JPEG decodes asynchronously, so the box could collapse
// and re-expand on top of that. Now the dialog has the same four rows in every
// open phase and only their content varies: the box is a fixed 16:9 that the
// video and the frozen frame fill as overlays, the starting and failure lines
// are laid over the blank box instead of taking a row, the picker is disabled
// rather than absent, and the notice line keeps its height when empty.
//
// A click on the backdrop does NOT cancel, unlike the recap and the countdown:
// dismissing those loses a notice, dismissing this loses an aimed shot.
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useShell, type MessageKey } from "@/shell/services";
import type { CameraNotice, CameraValue } from "@/modules/capture/hooks/useCamera";
import type { CameraFailure } from "@/modules/capture/lib/cameraCapture";

const FAILURE_KEY: Record<CameraFailure, MessageKey> = {
  denied: "capture.camera.denied",
  notFound: "capture.camera.notFound",
  busy: "capture.camera.busy",
  gone: "capture.camera.gone",
  unknown: "capture.camera.unknown",
};

/** `refused` is addImage's verdict, so it borrows the strip's own word — the
 *  same refusal, from the same call, must not read as two different things. */
const NOTICE_KEY: Record<CameraNotice, MessageKey> = {
  defaultCamera: "capture.camera.defaultCamera",
  grabFailed: "capture.camera.grabFailed",
  refused: "capture.visual.refused",
};

/** The key a button answers to, the way a macOS menu shows it. Inside the
 *  button (no row, no layout change), dimmed from the button's own colour so
 *  it reads on every variant and greys with a disabled one; hidden from the
 *  accessible name, which `aria-keyshortcuts` on the button replaces. */
function Key({ label }: { label: string }) {
  return <kbd aria-hidden="true" className="ml-1.5 font-sans text-[10px] font-normal opacity-60">{label}</kbd>;
}

export function CameraModal({ camera }: { camera: CameraValue }) {
  const { t } = useShell();
  const { state, cancel, shutter, keep, retake } = camera;
  const open = state.phase !== "closed";

  const phase = state.phase;
  const held = state.phase === "aiming" && state.waitingFor !== undefined;

  // Take the focus off whatever main had (a note, the Arvid Help field), or
  // Space and R would type into a field hidden behind the sheet.
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) dialogRef.current?.focus(); }, [open]);

  // Escape is the keyboard's Done (the recap's idiom). Space is the primary
  // action of the phase (Take / Keep), R is Retake. The listener lives only
  // while the sheet does, so an idle app never sees it.
  useEffect(() => {
    if (!open) return;
    // A key typed in the camera picker (or any field) is that control's own;
    // Escape is exempt, it must always get out.
    const inField = (e: KeyboardEvent) =>
      e.target instanceof HTMLElement && /^(SELECT|INPUT|TEXTAREA)$/.test(e.target.tagName);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { cancel(); return; }
      if (inField(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === " ") {
        // preventDefault on every Space, held or not, so a focused button does
        // not also "click"; `repeat` so holding the bar takes ONE photo.
        e.preventDefault();
        if (e.repeat) return;
        if (phase === "aiming" && !held) shutter();
        else if (phase === "frozen") keep();
      } else if (e.key.toLowerCase() === "r" && !e.repeat && phase === "frozen") {
        retake();
      }
    };
    // A button's click fires on Space's keyup, which keydown's preventDefault
    // does not always stop (WebKit).
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === " " && !inField(e)) e.preventDefault(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [open, phase, held, cancel, shutter, keep, retake]);

  if (!open) return null;

  const opening = state.phase === "opening";
  const aiming = state.phase === "aiming";
  const frozen = state.phase === "frozen";
  const failed = state.phase === "failed";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 backdrop-blur-sm">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("capture.camera.title")}
        className="mx-4 w-full max-w-xl space-y-4 rounded-xl border border-border/70 bg-background p-6 shadow-xl"
      >
        <h2 className="text-base font-medium text-foreground">{t("capture.camera.title")}</h2>

        {/* A fixed 16:9 box that nothing inside may size (`relative`, or the
            overlays would fill the backdrop): the video and the frozen frame
            fill it, and the phase's own line — starting, or what failed — sits
            over the blank box rather than in a row of its own. `object-contain`
            on both, so the JPEG, grabbed at the video's own resolution, lands
            exactly on the live picture, and a camera that is not 16:9
            letterboxes instead of hiding part of what Keep would send. The
            phase line paints its own background: Try again stops the old
            tracks but leaves them on the element until the new stream
            attaches, and WebKit can keep showing their last frame meanwhile. */}
        <div className="relative aspect-video overflow-hidden rounded-lg bg-muted">
          <video
            ref={camera.videoRef}
            autoPlay
            muted
            playsInline
            hidden={failed}
            className="absolute inset-0 h-full w-full object-contain"
          />
          {frozen && (
            <img src={camera.frozenUrl ?? undefined} alt="" className="absolute inset-0 h-full w-full object-contain" />
          )}
          {(opening || failed) && (
            <p className={`absolute inset-0 flex items-center justify-center bg-muted px-6 text-center text-sm ${failed ? "text-amber-700" : "text-muted-foreground"}`}>
              {failed ? t(FAILURE_KEY[state.failure]) : t("capture.camera.starting")}
            </p>
          )}
        </div>

        {/* In every open phase — disabled rather than absent when it cannot be
            used: a picked camera reopens the shot (the hook's pickDevice), so
            only `aiming` may pick (and not while the last photo is still
            being described), and a frozen frame shows the picker greyed
            instead of taking it away. The notice keeps its one line when empty
            for the same reason; a live region that exists before it has text is
            also the shape screen readers announce reliably. */}
        <div className="space-y-1">
          <select
            aria-label={t("capture.camera.device")}
            value={camera.deviceId ?? ""}
            disabled={!aiming || held}
            onChange={(e) => {
              // The empty option is "whatever the platform picks", not a
              // device — there is nothing to remember and nothing to reopen.
              // `disabled` stops the pointer; the phase check stops a change
              // event dispatched at the control regardless (jsdom delivers
              // one), so the rule does not rest on the attribute.
              const id = e.currentTarget.value;
              if (aiming && !held && id !== "") camera.pickDevice(id);
            }}
            className="h-7 w-full rounded-md border border-border bg-background px-2 text-[0.8rem] text-foreground disabled:opacity-50"
          >
            <option value="">{t("capture.camera.defaultDevice")}</option>
            {camera.devices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>{d.label || d.deviceId}</option>
            ))}
          </select>
          <p className="font-mono text-[10px] text-muted-foreground">{t("capture.camera.continuity")}</p>
          <p role="status" className="min-h-[1lh] font-mono text-[10px] text-amber-700">
            {camera.notice && t(NOTICE_KEY[camera.notice])}
          </p>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" aria-keyshortcuts="Escape" onClick={camera.cancel}>
            {t("capture.camera.done")}<Key label={t("capture.camera.keyDone")} />
          </Button>
          {aiming && (
            <Button variant="default" size="sm" disabled={held} aria-keyshortcuts="Space" onClick={camera.shutter}>
              {t(held ? "capture.camera.describing" : "capture.camera.shutter")}<Key label={t("capture.camera.keySpace")} />
            </Button>
          )}
          {frozen && (
            <Button variant="outline" size="sm" aria-keyshortcuts="R" onClick={camera.retake}>
              {t("capture.camera.retake")}<Key label={t("capture.camera.keyRetake")} />
            </Button>
          )}
          {frozen && (
            <Button variant="default" size="sm" aria-keyshortcuts="Space" onClick={camera.keep}>
              {t("capture.camera.keep")}<Key label={t("capture.camera.keySpace")} />
            </Button>
          )}
          {failed && (
            <Button variant="outline" size="sm" onClick={camera.retry}>
              {t("capture.camera.tryAgain")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
