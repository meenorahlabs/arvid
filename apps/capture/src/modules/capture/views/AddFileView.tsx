// The page for adding a recording. Empty, it is a drop area; with a file it is the player on top with its language in a
// line of its own below, the notes page (name, date, people, topic, notes) on the left, a place for photos on the right, and the price with Discard
// and Add in the foot. The draft is the Activity's, so leaving and coming back loses nothing.
import { useEffect, useRef, useState } from "react";
import { CalendarIcon, ChevronLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SoundPlayer } from "@/components/blocks/sound-player";
import { useShell } from "@/shell/services";
import type { AddDraft } from "../hooks/useAddDraft";
import { photosFrom } from "../lib/addDraft";
import type { AddedFiles } from "../lib/addedTypes";
import { APP_LANGUAGES } from "../lib/languages";
import { BylineField } from "./notes";
import { AddFoot } from "./add-foot";
import { LanguageButtons } from "./language-buttons";
import { AddPhotoLarge } from "./add-photo-large";
import { AddPhotos, DropCover, useHeldOver } from "./add-photos";
import { AddMessage, AddStart } from "./add-start";
import { ConnectStep } from "./connect-step";

const pad = (n: number) => String(n).padStart(2, "0");
const dayValue = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeValue = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function AddFileView({ draft, added, buttons, onLanguage, onBack, onAdded, onOpen }: {
  draft: AddDraft;
  added: AddedFiles;
  /** The codes that have a button. */
  buttons: readonly string[];
  /** A press or a pick of the recording's language. */
  onLanguage: (code: string) => void;
  onBack: () => void;
  /** After a save: the meeting is opened, or the page stays. */
  onAdded: (folder: string) => void;
  /** A file in work was pressed. */
  onOpen: (folder: string) => void;
}) {
  const { t, locale } = useShell();
  const { draft: d, offer, saving, language } = draft;
  const nameRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const control = useRef<{ toggle: () => void } | null>(null);
  const picks = { all: useRef<HTMLInputElement>(null), sound: useRef<HTMLInputElement>(null), photos: useRef<HTMLInputElement>(null) };
  const [editing, setEditing] = useState(false);
  const dateButton = useRef<HTMLButtonElement>(null);
  const sound = d.sound;
  const [large, setLarge] = useState<number | null>(null);
  const over = useHeldOver();
  const photoDay = photosFrom(d);

  useEffect(() => { void draft.askOffer(); }, [draft.askOffer]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page says it is shown, so a drop on any part of the window is taken here.
  useEffect(() => draft.attach(), [draft.attach]); // eslint-disable-line react-hooks/exhaustive-deps

  // A paste that carries files is taken while no photo is large; a paste of text is the field's.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length === 0 || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      void draftRef.current.take(files, "paste");
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // A new file puts the cursor in Name, with the name marked when nobody has typed one.
  const seen = useRef(d.focus);
  useEffect(() => {
    if (d.focus === seen.current) return;
    seen.current = d.focus;
    nameRef.current?.focus();
    if (d.name === d.autoName) nameRef.current?.select();
  }, [d.focus, d.name, d.autoName]);

  const submit = async () => {
    const r = await draft.add();
    if (r.ok) onAdded(r.folder);
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const hasSound = sound !== null;
  // While the language field is open its Enter picks, so ⌘↩ adds nothing; a held one adds once at most, by its first press.
  const fieldOpen = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || document.querySelector('[aria-modal="true"]')) return;
      if (e.key === "Enter") { e.preventDefault(); if (!e.repeat && !fieldOpen.current) void submitRef.current(); }
      else if (e.key.toLowerCase() === "p" && hasSound) { e.preventDefault(); control.current?.toggle(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [hasSound]);

  const toNotes = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    notesRef.current?.focus();
  };
  const take = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    void draft.take(files, "choose");
  };

  const when = d.date ?? new Date();
  const whenText = `${when.toLocaleDateString(locale === "nb" ? "nb-NO" : "en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${timeValue(when)}`;
  const setDay = (value: string) => {
    const [y, m, day] = value.split("-").map(Number);
    const next = new Date(y, m - 1, day, when.getHours(), when.getMinutes());
    if (value && !Number.isNaN(+next) && y > 1900) draft.setDate(next);
  };
  const setTime = (value: string) => {
    const [h, m] = value.split(":").map(Number);
    if (value && !Number.isNaN(h + m)) draft.setDate(new Date(when.getFullYear(), when.getMonth(), when.getDate(), h, m));
  };
  const closeDate = () => { setEditing(false); queueMicrotask(() => dateButton.current?.focus()); };
  const dateKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); closeDate(); }
  };
  const guess = sound !== null && (d.dateHow === "saved" || d.dateHow === "none");
  const sameDay = photoDay !== null && photoDay.toDateString() === when.toDateString();
  const dateText = (x: Date) => `${x.toLocaleDateString(locale === "nb" ? "nb-NO" : "en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${timeValue(x)}`;
  const hint = guess && !sameDay && !photoDay ? (d.dateHow === "saved" ? t("capture.add.dateSaved") : t("capture.add.dateNone")) : null;
  const offerPhotoDate = guess && photoDay !== null && !sameDay;
  const dateInput = "h-[26px] rounded border border-input bg-background px-1.5 text-[12.5px]";

  return (
    <div className="relative flex h-full flex-col bg-background text-sm text-foreground">
      <header className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/70 px-6 py-2.5">
        <Button type="button" variant="ghost" size="sm" className="-ml-2 pl-1 text-muted-foreground hover:text-foreground" onClick={onBack}>
          <ChevronLeftIcon />{t("capture.add.back")}
        </Button>
        <h1 className="border-l border-border pl-3.5 font-display text-xl font-medium leading-[34px] tracking-[-0.02em]">{t("capture.add.title")}</h1>
      </header>
      <ConnectStep className="mx-6 mt-4 flex-none" />

      <fieldset disabled={saving} className="m-0 flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0">
        {!sound || !d.date ? (
          <AddStart message={d.message} offer={offer} photos={d.photos} coming={draft.coming} bad={d.badPhoto} added={added} onUndo={draft.undo} onClose={draft.closeMessage} onChoose={() => picks.all.current?.click()} onOpen={onOpen} />
        ) : (
          <>
            <section className="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-border/70 px-6 py-[11px]" aria-label={sound.file.name}>
              <SoundPlayer
                src={sound.url}
                title={sound.file.name}
                seconds={sound.seconds}
                off={saving}
                control={control}
                words={{ play: t("capture.add.play"), pause: t("capture.add.pause"), place: t("capture.add.place"), noLength: t("capture.add.noLength") }}
              />
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => picks.sound.current?.click()}>{t("capture.add.replace")}</Button>
              <div className="flex basis-full items-start gap-3">
                <span aria-hidden className="flex h-[26px] w-[158px] flex-none items-center text-xs text-muted-foreground">{t("capture.add.language")}</span>
                <LanguageButtons
                  label={t("capture.add.language")}
                  value={language}
                  buttons={buttons}
                  offered={APP_LANGUAGES}
                  onChange={onLanguage}
                  onOpen={(open) => { fieldOpen.current = open; }}
                />
              </div>
              <p className="basis-full text-xs text-muted-foreground">{t("capture.add.stored")}</p>
            </section>
            {d.message && (
              <div className="flex-none px-6 pt-2.5">
                <AddMessage message={d.message} onUndo={draft.undo} onClose={draft.closeMessage} />
              </div>
            )}
            <div className="grid min-h-0 flex-1 grid-cols-[1.45fr_1fr] gap-5 px-6 py-4">
              <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-sm">
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-7 pb-2.5 pt-5 min-[1100px]:px-9 min-[1100px]:pb-3 min-[1100px]:pt-[26px]">
                  <input
                    ref={nameRef}
                    aria-label={t("capture.add.name")}
                    value={d.name}
                    maxLength={300}
                    disabled={saving}
                    placeholder={t("capture.add.namePlaceholder")}
                    onChange={(e) => draft.set({ name: e.target.value })}
                    onKeyDown={toNotes}
                    className="w-full flex-none rounded-sm border-none bg-transparent p-0 font-display text-[25px] leading-tight tracking-tight outline-none placeholder:italic placeholder:text-muted-foreground/70 focus-visible:ring-0"
                  />
                  <div className="mt-2 flex flex-none flex-wrap items-center gap-x-4 gap-y-[3px] text-[12.5px]">
                    {editing ? (
                      <span className="inline-flex gap-1.5" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEditing(false); }}>
                        <input type="date" autoFocus aria-label={t("capture.add.day")} value={dayValue(when)} onChange={(e) => setDay(e.target.value)} onKeyDown={dateKey} className={dateInput} />
                        <input type="time" aria-label={t("capture.add.time")} value={timeValue(when)} onChange={(e) => setTime(e.target.value)} onKeyDown={dateKey} className={dateInput} />
                      </span>
                    ) : (
                      <button
                        ref={dateButton}
                        type="button"
                        aria-label={`${t("capture.add.date")}: ${whenText}`}
                        onClick={() => setEditing(true)}
                        className="inline-flex items-center gap-[5px] rounded-sm py-px text-foreground/80 hover:underline hover:decoration-dotted hover:underline-offset-4"
                      >
                        <CalendarIcon className="size-[13px] text-muted-foreground" />{whenText}
                      </button>
                    )}
                    <div className="contents" onKeyDown={toNotes}>
                      <span className="inline-flex max-w-full flex-wrap items-baseline gap-x-2">
                        <BylineField label={t("capture.add.people")} prompt={t("capture.add.peoplePrompt")} value={d.participants} onChange={(v) => draft.set({ participants: v })} describedBy="add-names-why" />
                        <span id="add-names-why" className="text-xs text-muted-foreground">{t("capture.add.namesWhy")}</span>
                      </span>
                      <BylineField label={t("capture.add.topic")} prompt={t("capture.add.topicPrompt")} value={d.topic} onChange={(v) => draft.set({ topic: v })} />
                    </div>
                  </div>
                  {hint && <p className="mt-[5px] flex-none text-xs text-warning">{hint}</p>}
                  {offerPhotoDate && (
                    <p className="mt-[5px] flex-none text-xs text-warning">
                      {t("capture.add.datePhotos", { date: dateText(photoDay!) })}
                      <button type="button" className="ml-1 text-foreground underline underline-offset-2" onClick={() => draft.setDate(photoDay!)}>{t("capture.add.datePhotosUse")}</button>
                    </p>
                  )}
                  <div className="mb-2.5 mt-3.5 h-px flex-none bg-border" />
                  <textarea
                    ref={notesRef}
                    aria-label={t("capture.add.notes")}
                    value={d.notes}
                    disabled={saving}
                    placeholder={t("capture.add.notesPlaceholder")}
                    onChange={(e) => draft.set({ notes: e.target.value })}
                    className="min-h-[60px] w-full flex-1 resize-none border-none bg-transparent p-0 text-[15px] leading-[1.8] outline-none placeholder:text-muted-foreground"
                  />
                </div>
                <footer className="flex-none border-t border-border px-7 py-[7px] text-xs text-muted-foreground min-[1100px]:px-9">
                  {t("capture.add.sentAlong")} {t("capture.add.noSpeakers")}
                </footer>
              </section>
              <AddPhotos
                photos={d.photos}
                coming={draft.coming}
                undone={d.undoPhoto}
                bad={d.badPhoto}
                disabled={saving}
                onOpen={setLarge}
                onRemove={(id) => { setLarge(null); draft.removePhoto(id); }}
                onUndo={draft.undoPhoto}
                onChoose={() => picks.photos.current?.click()}
              />
            </div>
            <AddFoot draft={d} language={language} coming={draft.coming} offer={offer} saving={saving} onDiscard={draft.discard} onAdd={() => void submit()} />
          </>
        )}
      </fieldset>

      {over && sound && offer.offered && !saving && <DropCover />}
      {large !== null && (
        <AddPhotoLarge
          photos={d.photos}
          id={large}
          onShow={setLarge}
          onClose={() => { const id = large; setLarge(null); queueMicrotask(() => document.querySelector<HTMLElement>(`[data-photo="${id}"]`)?.focus()); }}
          onRemove={(id) => { setLarge(null); draft.removePhoto(id); }}
        />
      )}
      <input ref={picks.all} data-pick="all" type="file" multiple hidden onChange={take} />
      <input ref={picks.sound} data-pick="sound" type="file" hidden accept={offer.offered ? [...offer.kinds.map((k) => `.${k}`), "audio/*"].join(",") : undefined} onChange={take} />
      <input ref={picks.photos} data-pick="photos" type="file" multiple hidden accept="image/*,.heic,.heif" onChange={take} />
    </div>
  );
}
