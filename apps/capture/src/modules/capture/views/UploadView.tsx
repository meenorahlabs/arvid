// apps/capture/src/modules/capture/views/UploadView.tsx
//
// MEE-146: audio off the user's own disk is the user's OWN recording — a
// MEETING (a voice note is a meeting with one participant), never library
// material. External material (podcasts, YouTube) belongs on the From-a-link
// tab, which stays library/untrusted.
//
// Layout: the Live tab's grammar, verbatim. A machine strip across the top
// (file control, language chips, Transcribe pinned right so it never moves —
// the MEE-138 rule: exactly two children, sections left, actions right), the
// paper below-left (the document card, framed exactly like the notes page:
// rounded-lg border bg-card shadow-sm — the white notes background falls out
// of the `bg-card` TOKEN, never a literal white), and the jobs rail on the
// right. Everything the paper captures — title, participants, date, topic,
// notes — is written AT SUBMIT, because the first sync fires when the
// transcript lands and for a short file that window is near-zero.
//
// The one-shot warning ("can't be changed after") lives in the paper's status
// footer, NOT in the notes placeholder: a placeholder vanishes on the first
// keystroke, which is exactly when the warning still matters. The footer
// mirrors the Live page's "notes.txt · saved" line and persists.
//
// Accessibility (same rule as notes.tsx): a borderless input with no visible
// label is invisible to a screen reader without an accessible name, so every
// field carries an aria-label, and resting placeholder colour stays at the
// `muted-foreground` token for contrast.
import { useRef, useState } from "react";
import { openPath } from "@tauri-apps/plugin-opener";       // matches App.tsx's Open-folder
import { mkdir, BaseDirectory } from "@tauri-apps/plugin-fs";
import { documentDir } from "@tauri-apps/api/path";
import { Button } from "@/components/ui/button";
import { cn } from "@arvid/core/lib/utils";
import type { UploadJob } from "@/modules/capture/lib/uploadJobs";
import { UPLOAD_ROOT } from "@/modules/capture/lib/saveUploadResult";
import { REASON_KEY } from "@/modules/capture/lib/failReasonKeys";
import type { UseUploadJobs } from "@/modules/capture/hooks/useUploadJobs";
import { BylineField } from "@/modules/capture/views/notes";
import {
  formatUploadDate, parseUploadDate, type UploadMeetingDetails,
} from "@/modules/capture/lib/uploadMeeting";
import { useShell } from "@/shell/services";

// The transcription source language. "auto" (auto-detect) stays first as the
// default; then primary languages (English + the Nordics), then the rest.
// This tab has NO translate control: an upload is transcribed, full stop.
const SOURCE_OPTS = ["auto", "en", "no", "da", "sv", "de", "zh"];

// Same label voice as the Live setup bar's sectionLabel — the strip should
// read as the same machine.
const stripLabel =
  "block font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground";

function Chip({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className={cn(
        "rounded-md border px-2 py-1 font-mono text-[11px] uppercase tracking-[0.12em] transition-colors",
        active ? "border-primary bg-primary text-primary-foreground"
               : "border-border text-muted-foreground hover:text-foreground")}>
      {label}
    </button>
  );
}

export function UploadView({
  jobs,
  submit,
  configured,
  openSettings,
}: {
  jobs: UploadJob[];
  submit: UseUploadJobs["submit"];
  /** Server URL and token are both set. Without them a submit can only fail
   *  (MEE-207: it used to fail silently), so Transcribe waits for Settings. */
  configured: boolean;
  openSettings: () => void;
}) {
  const { t } = useShell();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sourceLang, setSourceLang] = useState("auto");
  const [sending, setSending] = useState(false);

  // Document header (MEE-146). Title and date are PREFILLED from the picked
  // file — the filename at the moment the user is most likely to correct it,
  // the mtime because a voice memo's mtime is usually its recording time (and
  // corpus.date_of prefers startedAt, so this gives the meeting its real date
  // rather than its upload date). A field the user has edited is never
  // overwritten by picking another file; the refs remember the last prefill so
  // "untouched" is detectable.
  const [title, setTitle] = useState("");
  const [participants, setParticipants] = useState("");
  const [dateText, setDateText] = useState("");
  const [topic, setTopic] = useState("");
  const [notesText, setNotesText] = useState("");
  const prefillTitleRef = useRef("");
  const prefillDateRef = useRef("");

  const pickFile = (f: File | null) => {
    setFile(f);
    if (!f) return;
    const base = f.name.replace(/\.[^.]+$/, "");
    if (title === prefillTitleRef.current) {
      setTitle(base);
      prefillTitleRef.current = base;
    }
    const d = formatUploadDate(f.lastModified);
    if (dateText === prefillDateRef.current) {
      setDateText(d);
      prefillDateRef.current = d;
    }
  };

  // The filename chip's ×. Lifts the file back off the paper: untouched
  // prefills (title, date) go back to their ghosts; anything the user TYPED
  // is kept — same "never destroy an edited field" rule as pickFile.
  const removeFile = () => {
    setFile(null);
    if (inputRef.current) inputRef.current.value = "";
    if (title === prefillTitleRef.current) {
      setTitle("");
      prefillTitleRef.current = "";
    }
    if (dateText === prefillDateRef.current) {
      setDateText("");
      prefillDateRef.current = "";
    }
  };

  const clearForm = () => {
    setFile(null);
    if (inputRef.current) inputRef.current.value = "";
    setTitle(""); setParticipants(""); setDateText(""); setTopic(""); setNotesText("");
    prefillTitleRef.current = "";
    prefillDateRef.current = "";
  };

  const canSubmit = file !== null && configured && !sending;

  // Open the PARENT transcription folder (~/Documents/arvid-capture/events) so
  // the user can browse every session themselves. mkdir is idempotent — keeps
  // the button working before the first upload has created the folder.
  const openEventsFolder = async () => {
    await mkdir(UPLOAD_ROOT, { baseDir: BaseDirectory.Document, recursive: true });
    const docDir = await documentDir();
    const sep = docDir.endsWith("/") ? "" : "/";
    await openPath(`${docDir}${sep}${UPLOAD_ROOT}`);
  };

  const onTranscribe = async () => {
    if (!file || !configured || sending) return;
    // MEE-146: an upload is the user's own recording — file it as a MEETING.
    // The details are captured here, at submit, and useUploadJobs writes
    // meeting.json + notes.txt once the server has accepted the job. A blank
    // title falls back to the filename in the writer; an unparseable date
    // falls back to the file's mtime.
    const meeting: UploadMeetingDetails = {
      title,
      participants,
      topic,
      startedAt: parseUploadDate(dateText, file.lastModified),
      notes: notesText,
    };
    // No translation from this tab: an upload is transcribed, nothing else.
    // The empty list is what the batch API means by "transcript only".
    // Awaited (MEE-207): the form is cleared only once the recording and its
    // details are on disk — a refused submit keeps what the user typed.
    setSending(true);
    try {
      if (await submit(file, [], sourceLang, undefined, meeting)) clearForm();
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col">
      <input ref={inputRef} type="file" accept="audio/*" className="hidden"
        onChange={e => pickFile(e.currentTarget.files?.[0] ?? null)} />

      {/* ── MACHINE STRIP ──────────────────────────────────────────────
          Mirrors the Live setup bar, MEE-138 rule included: EXACTLY TWO
          children — the growable sections on the left, the primary action
          pinned right, so nothing that appears or disappears (the filename
          chip, a wrapping language row) can ever move Transcribe. */}
      <div className="shrink-0 border-b border-border/70 px-6 py-3">
        <div className="flex items-start justify-between gap-x-6">
          <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-6 gap-y-3">
            <section className="space-y-1.5">
              <span className={stripLabel}>{t("capture.upload.audioFile")}</span>
              {file ? (
                /* The filled moment: the button becomes a filename chip with
                   an ×. The chip re-opens the picker; the × lifts the file. */
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title={t("capture.upload.changeFile")}
                    onClick={() => inputRef.current?.click()}
                    className="inline-flex max-w-[240px] items-center rounded-md border border-border
                               bg-card px-2.5 py-1.5 font-mono text-xs shadow-xs transition-colors
                               hover:border-ring"
                  >
                    <span className="truncate">{file.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={t("capture.upload.removeFile")}
                    onClick={removeFile}
                    className="rounded-md px-1.5 py-1 text-sm leading-none text-muted-foreground
                               transition-colors hover:text-foreground"
                  >
                    ×
                  </button>
                </div>
              ) : (
                <Button variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
                  {t("capture.upload.chooseFile")}
                </Button>
              )}
              {/* Guard sentence: a micro-caption under the file control, not a
                  floating paragraph — provenance guidance belongs to the
                  control that sets provenance. */}
              <p className="max-w-[36ch] text-[11px] leading-snug text-muted-foreground">
                {t("capture.upload.provenanceHint")}
              </p>
            </section>

            <section className="space-y-1.5">
              <span className={stripLabel}>{t("capture.upload.spokenLanguage")}</span>
              <div className="flex flex-wrap gap-1.5">
                {SOURCE_OPTS.map(code => (
                  <Chip key={code} label={code} active={sourceLang === code} onClick={() => setSourceLang(code)} />
                ))}
              </div>
            </section>
          </div>

          {/* Pinned right and LAST. The tooltip lives on the SPAN, not the
              Button — the Button base class carries disabled:pointer-events-none,
              so a disabled Transcribe receives no hover and its own title could
              never render (same trick as Start's wrapper in App.tsx). Amber
              `primary`, deliberately NOT Start's green: green means "recording
              begins", and processing a file is not going live. */}
          <div className="flex shrink-0 items-center self-start gap-2">
            {!configured && (
              <Button variant="outline" size="sm" onClick={openSettings}>
                {t("capture.setup.settings")}
              </Button>
            )}
            <span
              className="inline-flex"
              title={!configured ? t("capture.upload.configureFirst")
                : !file ? t("capture.upload.chooseFirst") : undefined}
            >
              <Button disabled={!canSubmit} onClick={onTranscribe}>
                {sending ? t("capture.upload.sending") : t("capture.upload.transcribe")}
              </Button>
            </span>
          </div>
        </div>
      </div>

      {/* ── WORK AREA — the paper left, files rail right ─────────────── */}
      <div className="grid min-h-0 flex-1 grid-cols-[1.45fr_1fr] gap-5 px-6 py-5">
        {/* The document card — notes.tsx's frame verbatim. The card's edge
            does the containing, so the borderless fields inside stay
            borderless; `bg-card` is what gives the notes field its white
            background. */}
        <section className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-sm">
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-9 pt-8 pb-6">
            {/* ── document header (notes-page pattern: the placeholders ARE
                   the prompts — no boxes, no labels) ─────────────── */}
            <input
              aria-label={t("capture.upload.title")}
              value={title}
              placeholder={t("capture.upload.titlePlaceholder")}
              onChange={e => setTitle(e.target.value)}
              className="w-full border-none bg-transparent p-0 font-display text-[25px] leading-tight
                         tracking-tight outline-none placeholder:text-muted-foreground/70 placeholder:italic
                         focus-visible:ring-0"
            />
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-0.5">
              <BylineField label={t("capture.upload.participants")} prompt={t("capture.upload.participantsPrompt")}
                value={participants} onChange={setParticipants} />
              <BylineField label={t("capture.upload.date")} prompt={t("capture.upload.datePrompt")}
                value={dateText} onChange={setDateText} />
              <BylineField label={t("capture.upload.topic")} prompt={t("capture.upload.topicPrompt")}
                value={topic} onChange={setTopic} />
            </div>
            <div className="mt-4 mb-3 h-px bg-border" />
            <textarea
              aria-label={t("capture.upload.notes")}
              rows={3}
              value={notesText}
              onChange={e => setNotesText(e.target.value)}
              placeholder={t("capture.upload.notesPlaceholder")}
              className="w-full flex-1 resize-none border-none bg-transparent p-0 text-[15px] leading-[1.85]
                         outline-none placeholder:text-muted-foreground focus-visible:ring-0"
            />
          </div>

          {/* Persistent status footer, mirroring Live's "notes.txt · saved"
              line. This is where the one-shot warning lives — a placeholder
              vanishes on the first keystroke; this does not. */}
          <div className="flex shrink-0 items-center justify-between gap-4 border-t border-border px-9 py-2
                          font-mono text-[10px] uppercase tracking-[0.09em] text-muted-foreground">
            {file ? (
              <>
                <span>{t("capture.upload.filedAtTranscribe")}</span>
                <span>{t("capture.upload.oneShot")}</span>
              </>
            ) : (
              <span>{t("capture.upload.notFiled")}</span>
            )}
          </div>
        </section>

        {/* Files rail — the jobs list. */}
        <section className="min-w-0">
          <div className="mb-2 flex items-center justify-between">
            <span className={stripLabel}>{t("capture.upload.files")}</span>
            <Button variant="ghost" size="sm" onClick={openEventsFolder}>{t("capture.upload.openFolder")}</Button>
          </div>
          <div className="space-y-2">
            {jobs.length === 0 && <div className="text-sm text-muted-foreground">{t("capture.upload.noUploads")}</div>}
            {jobs.map(job => (
              <div key={job.id} className="flex items-center justify-between rounded-md border border-border bg-card px-3 py-2 shadow-xs">
                <div className="min-w-0">
                  <div className="truncate font-mono text-xs">{job.filename}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    {job.status === "failed"
                      ? job.reason ? t(REASON_KEY[job.reason]) : t("capture.upload.failed")
                      : job.progress || job.status}
                  </div>
                </div>
                {job.status === "done" && (
                  <Button variant="ghost" size="sm"
                    onClick={async () => {
                      const docDir = await documentDir();        // absolute $DOCUMENT path
                      const sep = docDir.endsWith("/") ? "" : "/";
                      await openPath(`${docDir}${sep}${UPLOAD_ROOT}/${job.folderName}`);
                    }}>
                    {t("capture.upload.openFolder")}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
