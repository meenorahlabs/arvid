// The empty Add page: the one message at the top, the large drop area, and the files Arvid is working on. Also the
// message box itself, which the page with a file shows too.
import { useSyncExternalStore } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@arvid/core/lib/utils";
import { useShell, type Translate } from "@/shell/services";
import type { AddedState } from "@/shell/contract";
import type { DraftPhoto, Message } from "../lib/addDraft";
import { longestWords, type Offer } from "../lib/addedInput";
import type { AddedFiles } from "../lib/addedTypes";

function words(m: Message, t: Translate): string {
  switch (m.k) {
    case "unreadable": return t("capture.add.unreadable", { name: m.name });
    case "video": return t("capture.add.video", { name: m.name });
    case "other": return t("capture.add.other", { name: m.name });
    case "tooLarge": return t("capture.add.tooLarge", { name: m.name });
    case "tooLargeSplit": return t("capture.add.tooLargeSplit", { name: m.name });
    case "tooLong": return t("capture.add.tooLong", { name: m.name, len: m.len, max: m.max });
    case "two": return t("capture.add.two", { b: m.b });
    case "replaced": return t("capture.add.replaced", { a: m.a, b: m.b });
    case "discarded": return t("capture.add.discarded", { name: m.name });
    case "notSaved": return t("capture.add.notSaved");
  }
}

/** What is said at the top until it is closed or the next one comes. Replace and Discard say it plainly; a refusal is a warning. */
export function AddMessage({ message, onUndo, onClose }: { message: Message; onUndo: () => void; onClose: () => void }) {
  const { t } = useShell();
  const plain = message.k === "discarded" || message.k === "replaced" || message.k === "two";
  return (
    <div
      role="status"
      className={cn(
        "flex flex-none flex-wrap items-center gap-x-3 gap-y-1 rounded border px-3 py-2 text-[13px]",
        plain ? "border-border bg-card" : "border-warning/40 bg-warning/[0.07]",
      )}
    >
      <span>{words(message, t)}</span>
      {(message.k === "discarded" || message.k === "replaced") && (
        <Button type="button" variant="outline" size="xs" onClick={onUndo}>{t("capture.add.undo")}</Button>
      )}
      <Button type="button" variant="ghost" size="icon-xs" className="ml-auto" aria-label={t("capture.add.close")} onClick={onClose}>
        <XIcon className="size-4" />
      </Button>
    </div>
  );
}

/** What a file in work says for itself; nothing for a finished one. */
function stateWords(state: AddedState, t: Translate): string | null {
  switch (state.at) {
    case "waiting": return t("capture.add.waiting");
    case "working": return state.step === "sending" ? t("capture.add.sending", { p: state.sent }) : t("capture.add.writing");
    case "stopped": return state.again ? t("capture.add.noYet") : t("capture.add.none");
    default: return null;
  }
}

const label = "block font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground";

/** The drawing: a sound file in front of two sheets. */
function Sheets() {
  return (
    <svg className="h-[104px] w-[190px] overflow-visible" viewBox="0 0 190 104" aria-hidden="true">
      <g>
        <rect x="8" y="26" width="66" height="52" rx="3" fill="color-mix(in oklab,var(--background) 60%,var(--card))" stroke="var(--input)" strokeWidth="1.5" transform="rotate(-8 41 52)" />
        <g transform="rotate(-8 41 52)">
          <path d="M13 72 27 50l12 14 7-7 10 15Z" fill="color-mix(in oklab,var(--foreground) 22%,var(--card))" />
          <circle cx="19" cy="38" r="5" fill="color-mix(in oklab,var(--foreground) 22%,var(--card))" />
        </g>
      </g>
      <g>
        <rect x="116" y="26" width="66" height="52" rx="3" fill="color-mix(in oklab,var(--background) 60%,var(--card))" stroke="var(--input)" strokeWidth="1.5" transform="rotate(8 149 52)" />
        <g transform="rotate(8 149 52)"><path d="M140 71V50l18-14 18 14v21Z" fill="color-mix(in oklab,var(--foreground) 22%,var(--card))" /></g>
      </g>
      <g>
        <path d="M58 6a4 4 0 0 1 4-4h48l22 22v72a4 4 0 0 1-4 4H62a4 4 0 0 1-4-4Z" fill="var(--card)" stroke="var(--foreground)" strokeWidth="2" />
        <path d="M110 2v18a4 4 0 0 0 4 4h18" fill="none" stroke="var(--foreground)" strokeWidth="2" />
        <g stroke="var(--primary)" strokeWidth="4" strokeLinecap="round"><path d="M71 60v6M79 52v22M87 43v40M95 54v18M103 47v32M111 56v14M119 60v6" /></g>
      </g>
    </svg>
  );
}

export function AddStart({ message, offer, photos, coming, bad, added, onUndo, onClose, onChoose, onOpen }: {
  message: Message | null;
  offer: Offer;
  /** Photos that came first and wait for the sound file. */
  photos: DraftPhoto[];
  /** Photos still being taken in, and the first that could not be opened. */
  coming: number;
  bad: string | null;
  added: AddedFiles;
  onUndo: () => void;
  onClose: () => void;
  onChoose: () => void;
  onOpen: (folder: string) => void;
}) {
  const { t, locale } = useShell();
  const jobs = useSyncExternalStore(added.subscribe, added.list).filter((j) => j.state.at !== "done");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-6 pb-[18px] pt-5">
      {message && <AddMessage message={message} onUndo={onUndo} onClose={onClose} />}
      <section className="flex flex-[1_0_268px] flex-col items-center justify-center rounded-lg border-[1.5px] border-dashed border-input bg-card px-6 py-[18px] text-center">
        <Sheets />
        <h2 className="mt-4 font-display text-[25px] font-medium leading-[1.2] tracking-[-0.015em]">
          {photos.length === 0 ? t("capture.add.dropTitle") : photos.length === 1 ? t("capture.add.photosReadyOne") : t("capture.add.photosReady", { n: photos.length })}
        </h2>
        {photos.length === 0 && coming === 0 ? (
          <p className="mt-1.5 max-w-[52ch] text-balance text-sm text-muted-foreground">{t("capture.add.dropText")}</p>
        ) : (
          <div className="mt-3.5 flex flex-wrap justify-center gap-1.5">
            {photos.slice(0, 8).map((p) => <img key={p.id} src={p.url} alt="" className="h-11 w-[58px] rounded-[3px] border border-border object-cover" />)}
            {Array.from({ length: Math.min(coming, Math.max(0, 8 - photos.length)) }, (_, i) => (
              <span key={`coming-${i}`} aria-hidden="true" className="h-11 w-[58px] animate-pulse rounded-[3px] border border-border bg-muted" />
            ))}
          </div>
        )}
        {bad && <p role="status" className="mt-3 max-w-[52ch] text-[12.5px] text-warning">{t("capture.add.badPhoto", { name: bad })}</p>}
        <Button type="button" className="mt-[18px]" onClick={onChoose}>{t("capture.add.choose")}</Button>
        <p className="mt-3 text-[12.5px] text-muted-foreground">
          {t("capture.add.kinds")}
          {offer.offered && <> · {t("capture.add.limit", { max: longestWords(offer.maxMinutes, t, locale) })}</>}
        </p>
      </section>
      {jobs.length > 0 && (
        <section className="flex-none">
          <span className={cn(label, "mb-1")}>{t("capture.add.processing")}</span>
          {jobs.map((j) => (
            <button
              key={j.folder}
              type="button"
              onClick={() => onOpen(j.folder)}
              className="-mx-2 flex w-[calc(100%+1rem)] items-baseline justify-between gap-3 rounded px-2 py-1.5 text-left hover:bg-accent"
            >
              <b className="truncate font-medium">{j.name}</b>
              <span className="shrink-0 text-[12.5px] text-muted-foreground">{stateWords(j.state, t)}</span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
