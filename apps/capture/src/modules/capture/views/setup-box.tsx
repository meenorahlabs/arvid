// The per-meeting setup, idle only, in two parts under one Popover.Root: the line at the top (the trigger, what the
// next meeting will use) and the box (the controls, plus the Start that starts). CaptureView owns what is picked; these
// two only show it.
//
// The box opens with the meeting's title and people (from the calendar, or typed) and with where the meeting is and what
// the other side speaks already picked when there is something to go by (useSetupPicks); a picked choice says where it
// came from, and a click changes it. Its button is "Start recording": the one button that starts.
//
// The first choice is WHERE the meeting is: an online call is `dualMode` (mic and call audio transcribed separately),
// a room is mono. Translation exists only for an online call, so a room hides the row; `translateTo` is not cleared, so
// going back to an online call restores it. Its targets come from the full server list, not from the languages a
// person can speak.
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { Popover } from "radix-ui";
import { LaptopIcon, MicIcon, UsersIcon } from "lucide-react";
import { LANGUAGES } from "@arvid/core/lib/languages";
import { cn } from "@arvid/core/lib/utils";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useShell } from "@/shell/services";
import { languageLabel, type AppLanguage } from "../lib/languages";
import { shownButtons, type MyLanguages } from "../lib/myLanguages";
import { LanguageButtons } from "./language-buttons";
import type { PickFrom } from "../hooks/useSetupPicks";
import { ConnectStep, StepNumber, useNeedsConnect } from "./connect-step";
import { TeamLine } from "./team-line";
import type { Visibility } from "@/lib/meeting-metadata";
import { micLabel, type SetupHint } from "../lib/setupPlan";

const sectionLabel =
  "block text-xs font-medium text-muted-foreground";
// A row of language buttons is 26 px high, a drop-down 32; the label stands level with what it names.
const buttonsLabel = cn(sectionLabel, "flex h-[26px] items-center");
const selectLabel = cn(sectionLabel, "flex h-8 items-center");

export function SetupSummary({ pickedWhere, dualMode, youPressed, theirPressed, translateTo, devices, deviceId, hint, ready }: {
  pickedWhere: boolean;
  dualMode: boolean; youPressed: string | null; theirPressed: string | null; translateTo: string | null;
  devices: MediaDeviceInfo[]; deviceId: string;
  /** The first thing still missing; while there is one, the line asks for the choices (or the connect) instead. */
  hint: SetupHint | null;
  /** Whether Start can start. While it cannot, the line beside it ("Not connected") is the one to act on, so a missing
   *  choice stays grey instead of amber. */
  ready: boolean;
}) {
  const { t } = useShell();
  const mic = micLabel(t, devices, deviceId);
  // Quiet words in front of Start, no frame and no signs: what the next meeting will use, or what it still needs. It
  // never shows a choice of an earlier meeting as if it were this one's: until everything is picked it says what is
  // missing.
  const missing = hint !== null || !pickedWhere;
  const you = youPressed === null ? "" : languageLabel(youPressed, t);
  const them = theirPressed === null ? "" : languageLabel(theirPressed, t);
  const langs = dualMode && them !== you ? t("capture.setup.and", { you, them }) : you;
  const translated = dualMode && translateTo ? t("capture.setup.translatedTo", { lang: languageLabel(translateTo, t) }) : "";
  const where = t(dualMode ? "capture.setup.online" : "capture.setup.room");
  const summary = [where, langs, translated].filter(Boolean).join(" · ");
  const WhereIcon = dualMode ? LaptopIcon : UsersIcon;
  return (
    <Popover.Trigger asChild>
      <button
        type="button"
        data-slot="setup-summary"
        title={missing ? undefined : [summary, mic].filter(Boolean).join(" · ")}
        className={cn(
          "flex h-8 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors hover:text-foreground data-[state=open]:text-foreground",
          missing && ready ? "text-amber-700" : "text-muted-foreground",
        )}
      >
        {missing ? (
          <span className="min-w-0 truncate">{t(hint === "capture.setup.connectFirst" ? hint : "capture.setup.choose")}</span>
        ) : (
          <>
            <WhereIcon className="size-3.5 shrink-0" aria-hidden />
            {/* When the line is too wide the microphone takes the shrinking (its factor is a million, the choices' one,
                so their share is far under a pixel) down to 7 characters, dots included; a shorter name keeps its own
                length. Only then are the choices cut. */}
            <span className="max-w-[320px] min-w-0 truncate">{summary}</span>
            {mic && (
              <>
                <span aria-hidden className="shrink-0 text-muted-foreground/50">·</span>
                <MicIcon className="size-3.5 shrink-0" aria-hidden />
                <span className="flex shrink-[1000000]" style={{ minWidth: `${Math.min(mic.length, 7)}ch` }}>
                  <span className="min-w-0 max-w-[180px] truncate">{mic}</span>
                </span>
              </>
            )}
          </>
        )}
      </button>
    </Popover.Trigger>
  );
}

const selectClass =
  "h-8 w-full truncate rounded-md border border-input bg-transparent px-2 font-mono text-xs shadow-xs outline-none focus-visible:border-ring";

/** The quiet word beside a choice the box made before the person looked. */
function FromMark({ from }: { from: PickFrom | null | undefined }) {
  const { t } = useShell();
  if (from !== "calendar" && from !== "last") return null;
  return (
    <span data-slot="pick-from" className="ml-2 rounded bg-muted px-1.5 py-px text-xs font-normal text-muted-foreground">
      {t(from === "calendar" ? "capture.setup.fromCalendar" : "capture.setup.fromLast")}
    </span>
  );
}

export function SetupBox({
  pickedWhere, dualMode, setDualMode, youPressed, theirPressed, onYour, onTheir, mine, offered,
  translateTo, setTranslateTo, arvidAccount, devices, deviceId, setDeviceId, canStart, hint, onStart,
  whereFrom, theirFrom, title, onTitle, participants, team,
}: {
  /** Who sees the meeting: the line above Start, drawn only with a value (team meetings connected). */
  team?: { value: Visibility | null; onChange: (v: Visibility) => void };
  /** Where each preset came from; a choice made in the box is `you` and has no mark. */
  whereFrom?: PickFrom | null; theirFrom?: PickFrom | null;
  /** The meeting's name and people, from the calendar or typed; the name can be changed here. */
  title?: string; onTitle?: (name: string) => void; participants?: string;
  pickedWhere: boolean;
  dualMode: boolean; setDualMode: (dual: boolean) => void;
  /** What is pressed in each row: the choice, if the service takes it. */
  youPressed: string | null; theirPressed: string | null;
  onYour: (code: string) => void; onTheir: (code: string) => void;
  mine: MyLanguages; offered: readonly AppLanguage[];
  translateTo: string | null; setTranslateTo: (code: string | null) => void;
  arvidAccount: boolean;
  devices: MediaDeviceInfo[]; deviceId: string; setDeviceId: (id: string) => void;
  canStart: boolean; hint: SetupHint | null; onStart: () => void;
}) {
  const { t } = useShell();
  const hintId = useId();
  const startRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // Not connected yet: "Connect this computer" is step 1 at the top, and the rest is numbered from 2.
  const needsConnect = useNeedsConnect();
  const mic = micLabel(t, devices, deviceId);
  // The moment the last choice is made, Start takes focus: the next Enter starts. Only from a button inside the box, never
  // out of a drop-down or the field of Other… that the person is in, nor from outside the box (a failed start flipping
  // `starting` back).
  useEffect(() => {
    const el = document.activeElement;
    const box = startRef.current?.closest("[role=dialog]");
    if (canStart && box?.contains(el) && el?.tagName !== "SELECT" && el?.tagName !== "INPUT") startRef.current?.focus();
  }, [canStart]);
  // An Enter held down comes again and again. In the box it is used up before anything sees it, so the one that picked a
  // language, held, never presses the Start it has just handed the cursor to.
  const onKeyDownCapture = (e: KeyboardEvent) => {
    if (e.key === "Enter" && e.nativeEvent.repeat) { e.preventDefault(); e.stopPropagation(); }
  };
  return (
    <Popover.Portal>
      <Popover.Content
        aria-label={t("capture.setup.edit")}
        align="end"
        sideOffset={6}
        // Focus lands on Start once it can start (opening with every choice made);
        // otherwise on the first choice, never in the title field above it.
        ref={contentRef}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          if (canStart) startRef.current?.focus();
          else contentRef.current?.querySelector<HTMLElement>('[data-slot="connect-step"] button, button[aria-pressed]')?.focus();
        }}
        onKeyDownCapture={onKeyDownCapture}
        // The arrow beside Start opens and closes the box itself; a press on it is not a press outside.
        onInteractOutside={(e) => { if ((e.target as Element | null)?.closest?.("[data-setup-toggle]")) e.preventDefault(); }}
        className="z-50 w-[480px] rounded-lg bg-popover p-4 text-popover-foreground shadow-md ring-1 ring-foreground/10"
      >
        <ConnectStep numbered className="mb-4" />
        {onTitle && (
          <div className="mb-4">
            <Input
              aria-label={t("capture.setup.title")}
              placeholder={t("capture.notes.titlePlaceholder")}
              value={title ?? ""}
              onChange={(e) => onTitle(e.target.value)}
              className="h-9 font-display text-base"
            />
            {participants && participants.trim() !== "" && (
              <p className="mt-1 truncate text-xs text-muted-foreground" title={participants}>{t("capture.setup.with", { people: participants })}</p>
            )}
          </div>
        )}
        <p className="mb-2 flex items-center text-sm font-medium">{needsConnect && <StepNumber n={2} />}{t("capture.setup.where")}<FromMark from={pickedWhere ? whereFrom : null} /></p>
        <WhereChips value={pickedWhere ? dualMode : null} onChange={setDualMode} />

        <div className="mt-4 grid grid-cols-[112px_1fr] items-start gap-x-3 gap-y-3">
          {!pickedWhere ? null : dualMode ? (
            <>
              <Label className={buttonsLabel}>{t("capture.setup.youSpeak")}</Label>
              <LanguageButtons label={t("capture.setup.youSpeak")} value={youPressed} buttons={shownButtons(mine, offered, youPressed)} offered={offered} onChange={onYour} />
              <Label className={buttonsLabel}>{t("capture.setup.theySpeak")}</Label>
              <LanguageButtons label={t("capture.setup.theySpeak")} value={theirPressed} buttons={shownButtons(mine, offered, theirPressed)} offered={offered} onChange={onTheir} />
              {theirPressed !== null && (theirFrom === "last" || theirFrom === "calendar") && (
                <><span /><span className="-mt-2"><FromMark from={theirFrom} /></span></>
              )}
              {!arvidAccount && (
                <>
                  <Label className={selectLabel}>{t("capture.setup.translation")}</Label>
                  <select
                    className={selectClass}
                    aria-label={t("capture.setup.translation")}
                    title={t("capture.setup.translationTitle")}
                    value={translateTo ?? ""}
                    onChange={(e) => setTranslateTo(e.target.value || null)}
                  >
                    <option value="" className="bg-background">{t("capture.setup.translateOff")}</option>
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code} className="bg-background">{l.name}</option>
                    ))}
                  </select>
                </>
              )}
            </>
          ) : (
            <>
              <Label className={buttonsLabel}>{t("capture.setup.language")}</Label>
              <LanguageButtons label={t("capture.setup.language")} value={youPressed} buttons={shownButtons(mine, offered, youPressed)} offered={offered} onChange={onYour} />
            </>
          )}

          {/* Device names run long, so the name clips at the box edge
              (WebKit does not reliably ellipsize a <select>) and the tooltip
              carries it in full. aria-label keeps the accessible NAME
              "Microphone" rather than the device's title. */}
          <Label className={selectLabel}>{t("capture.setup.microphone")}</Label>
          <select
            className={selectClass}
            aria-label={t("capture.setup.microphone")}
            title={mic || undefined}
            value={deviceId}
            onChange={(e) => setDeviceId(e.target.value)}
          >
            {devices.map((d) => (
              <option key={d.deviceId} value={d.deviceId} className="bg-background">
                {d.label || t("capture.setup.micFallback", { id: d.deviceId.slice(0, 6) })}
              </option>
            ))}
          </select>
        </div>

        {pickedWhere && dualMode && (
          <p className="mt-4 text-xs text-muted-foreground">{t("capture.setup.headphones")}</p>
        )}

        {team && <TeamLine value={team.value} onChange={team.onChange} />}

        <Button
          ref={startRef}
          className="mt-5 w-full bg-go text-white hover:bg-go/90"
          disabled={!canStart}
          aria-describedby={hint !== null ? hintId : undefined}
          onClick={onStart}
        >
          {t("capture.setup.startRecording")}
        </Button>
        {hint !== null && (
          <p id={hintId} className="mt-2 text-center text-xs text-muted-foreground">{t(hint)}</p>
        )}
      </Popover.Content>
    </Popover.Portal>
  );
}

// Online call (dual: mic + call audio, per speaker) vs in the room (mono mix).
// Dual only takes effect when the server's meeting config has dual_capture on;
// otherwise the meeting is mono regardless of this choice.
function WhereChips({ value, onChange }: { value: boolean | null; onChange: (dual: boolean) => void }) {
  const { t } = useShell();
  const opts = [
    { dual: true, label: t("capture.setup.online"), title: t("capture.setup.onlineTitle"), Icon: LaptopIcon },
    { dual: false, label: t("capture.setup.room"), title: t("capture.setup.roomTitle"), Icon: UsersIcon },
  ];
  return (
    <div className="grid grid-cols-2 gap-2">
      {opts.map((o) => (
        <button
          key={o.label}
          type="button"
          title={o.title}
          aria-pressed={value === o.dual}
          onClick={() => onChange(o.dual)}
          className={cn(
            "flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors",
            value === o.dual
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border text-muted-foreground hover:text-foreground",
          )}
        >
          <o.Icon className="size-4" aria-hidden />
          {o.label}
        </button>
      ))}
    </div>
  );
}
