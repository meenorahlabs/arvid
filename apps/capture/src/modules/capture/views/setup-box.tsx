// The per-meeting setup, idle only, in two parts under one Popover.Root: the line at the top (the trigger, what the
// next meeting will use) and the box (the controls, plus the Start that starts). CaptureView owns what is picked; these
// two only show it.
//
// The first choice is WHERE the meeting is: an online call is `dualMode` (mic and call audio transcribed separately),
// a room is mono. Translation exists only for an online call, so a room hides the row; `translateTo` is not cleared, so
// going back to an online call restores it. Its targets come from the full server list, not from the languages a
// person can speak.
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { Popover } from "radix-ui";
import { ChevronDownIcon, CircleHelpIcon, LaptopIcon, MicIcon, UsersIcon } from "lucide-react";
import { LANGUAGES } from "@arvid/core/lib/languages";
import { cn } from "@arvid/core/lib/utils";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { useShell, type MessageKey } from "@/shell/services";
import { languageLabel, type AppLanguage } from "../lib/languages";
import { shownButtons, type MyLanguages } from "../lib/myLanguages";
import { LanguageButtons } from "./language-buttons";

const sectionLabel =
  "block font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground";
// A row of language buttons is 26 px high, a drop-down 32; the label stands level with what it names.
const buttonsLabel = cn(sectionLabel, "flex h-[26px] items-center");
const selectLabel = cn(sectionLabel, "flex h-8 items-center");

function micLabel(t: ReturnType<typeof useShell>["t"], devices: MediaDeviceInfo[], deviceId: string) {
  const d = devices.find((x) => x.deviceId === deviceId);
  if (d?.label) return d.label;
  return deviceId ? t("capture.setup.micFallback", { id: deviceId.slice(0, 6) }) : "";
}

/** What the box asks for next, in the order it is asked, or `null` when everything is there. */
export type SetupHint = Extract<MessageKey, "capture.setup.pickWhere" | "capture.setup.pickYours" | "capture.setup.pickTheir">;

export function SetupSummary({ pickedWhere, dualMode, youPressed, theirPressed, translateTo, devices, deviceId }: {
  pickedWhere: boolean;
  dualMode: boolean; youPressed: string | null; theirPressed: string | null; translateTo: string | null;
  devices: MediaDeviceInfo[]; deviceId: string;
}) {
  const { t } = useShell();
  const mic = micLabel(t, devices, deviceId);
  // What is not picked reads "?": the line never shows a choice of an earlier meeting as if it were this one's.
  const name = (code: string | null) => (code === null ? "?" : languageLabel(code, t));
  const online = pickedWhere && dualMode;
  const langs = !pickedWhere ? `${name(youPressed)} ⇄ ?`
    : dualMode ? `${name(youPressed)} ⇄ ${name(theirPressed)}` : name(youPressed);
  const summary = langs + (online && translateTo ? ` → ${languageLabel(translateTo, t)}` : "");
  const where = !pickedWhere ? t("capture.setup.where")
    : dualMode ? t("capture.setup.online") : t("capture.setup.room");
  const WhereIcon = !pickedWhere ? CircleHelpIcon : dualMode ? LaptopIcon : UsersIcon;
  return (
    <Popover.Trigger asChild>
      <button
        type="button"
        aria-label={t("capture.setup.edit")}
        title={[where, summary, mic].filter(Boolean).join(" · ")}
        className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-border px-2.5 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground data-[state=open]:text-foreground"
      >
        <WhereIcon className="size-3.5 shrink-0" aria-hidden />
        {/* The names are cut with dots from 260 px. When the line is too wide the microphone takes the shrinking (its
            factor is a million, the languages' one, so their share is far under a pixel) down to 7 characters, dots
            included; a shorter name keeps its own length. Only then are the languages cut. */}
        <span className="max-w-[260px] min-w-0 truncate tracking-[0.12em]">{summary}</span>
        {mic && (
          <>
            <span aria-hidden className="shrink-0 text-muted-foreground/50">·</span>
            <MicIcon className="size-3.5 shrink-0" aria-hidden />
            <span className="flex shrink-[1000000]" style={{ minWidth: `${Math.min(mic.length, 7)}ch` }}>
              <span className="min-w-0 max-w-[180px] truncate">{mic}</span>
            </span>
          </>
        )}
        <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
      </button>
    </Popover.Trigger>
  );
}

const selectClass =
  "h-8 w-full truncate rounded-md border border-input bg-transparent px-2 font-mono text-xs shadow-xs outline-none focus-visible:border-ring";

export function SetupBox({
  pickedWhere, dualMode, setDualMode, youPressed, theirPressed, onYour, onTheir, mine, offered,
  translateTo, setTranslateTo, arvidAccount, devices, deviceId, setDeviceId, canStart, hint, onStart,
}: {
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
        // Focus lands on Start once it can start (reopening after picking);
        // otherwise Radix's default, the first choice to make.
        onOpenAutoFocus={(e) => {
          if (canStart) { e.preventDefault(); startRef.current?.focus(); }
        }}
        onKeyDownCapture={onKeyDownCapture}
        className="z-50 w-[480px] rounded-lg bg-popover p-4 text-popover-foreground shadow-md ring-1 ring-foreground/10"
      >
        <p className="mb-2 text-sm font-medium">{t("capture.setup.where")}</p>
        <WhereChips value={pickedWhere ? dualMode : null} onChange={setDualMode} />

        <div className="mt-4 grid grid-cols-[112px_1fr] items-start gap-x-3 gap-y-3">
          {!pickedWhere ? null : dualMode ? (
            <>
              <Label className={buttonsLabel}>{t("capture.setup.youSpeak")}</Label>
              <LanguageButtons label={t("capture.setup.youSpeak")} value={youPressed} buttons={shownButtons(mine, offered, youPressed)} offered={offered} onChange={onYour} />
              <Label className={buttonsLabel}>{t("capture.setup.theySpeak")}</Label>
              <LanguageButtons label={t("capture.setup.theySpeak")} value={theirPressed} buttons={shownButtons(mine, offered, theirPressed)} offered={offered} onChange={onTheir} />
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

        <Button
          ref={startRef}
          className="mt-5 w-full bg-go text-white hover:bg-go/90"
          disabled={!canStart}
          aria-describedby={hint !== null ? hintId : undefined}
          onClick={onStart}
        >
          {t("capture.setup.start")}
        </Button>
        {hint !== null && (
          <p id={hintId} className="mt-2 text-center text-[11px] text-muted-foreground">{t(hint)}</p>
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
