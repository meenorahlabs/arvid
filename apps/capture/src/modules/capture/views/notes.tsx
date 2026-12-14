// The notes page — the centre of the Live view and the thing the app is for.
//
// A page you write on, not a chat box: every block is editable at any time,
// live included. The meeting's metadata lives here too, as a document header —
// the name is the title, and participants/topic/references are faint prompts on
// a byline underneath. No boxes, no labels; the placeholders ARE the prompts.
//
// Accessibility is a requirement here, not polish. A borderless input with no
// visible label is invisible to a screen reader without an accessible name, and
// a prompt the user cannot read is not a prompt — so every field carries an
// aria-label and the resting colour is the app's `muted-foreground` token
// (comfortably past 4.5:1 on the white page) rather than a ghost grey.

import { useEffect, useLayoutEffect, useRef } from "react";
import { cn } from "@arvid/core/lib/utils";
import { useShell, type MessageKey } from "@/shell/services";
import type { NoteEntry } from "../activity/context";

/** Meeting metadata, rendered as the page's title + byline. Lives here because
 *  the notes page is now its only consumer. */
export interface MeetingDetailsValue {
  name: string;
  participants: string;
  topic: string;
  references: string;
}

const BYLINE: {
  key: keyof Omit<MeetingDetailsValue, "name">;
  label: MessageKey;
  prompt: MessageKey;
}[] = [
  { key: "participants", label: "capture.notes.participants", prompt: "capture.notes.participantsPrompt" },
  { key: "topic", label: "capture.notes.topic", prompt: "capture.notes.topicPrompt" },
  { key: "references", label: "capture.notes.references", prompt: "capture.notes.referencesPrompt" },
];

function pad(n: number): string { return n.toString().padStart(2, "0"); }

export function NotesSection({
  details,
  onDetails,
  titleLocked,
  notes,
  onNotes,
  onFlush,
  statusLine,
}: {
  details: MeetingDetailsValue;
  onDetails: (patch: Partial<MeetingDetailsValue>) => void;
  /** True between the end of a meeting and Clear: the header then belongs to
   *  the next meeting, so a name typed there would not reach the finished one.
   *  Before that the title is editable, while the meeting runs too (the folder
   *  keeps its name, `meeting.json` takes the new one). */
  titleLocked: boolean;
  notes: NoteEntry[];
  onNotes: (updater: (prev: NoteEntry[]) => NoteEntry[]) => void;
  onFlush: () => void;
  statusLine: string;
}) {
  const { t } = useShell();
  // id of a block to focus once it has rendered (after Enter / Backspace-merge).
  const focusRef = useRef<string | null>(null);
  const blockRefs = useRef(new Map<string, HTMLTextAreaElement>());

  useEffect(() => {
    const id = focusRef.current;
    if (!id) return;
    focusRef.current = null;
    const el = blockRefs.current.get(id);
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [notes]);

  const setText = (id: string, text: string) =>
    onNotes((prev) => prev.map((n) => (n.id === id ? { ...n, text } : n)));

  /** Enter starts a new block, stamped now. */
  const splitAfter = (id: string) => {
    const fresh: NoteEntry = { id: crypto.randomUUID(), at: new Date(), text: "" };
    focusRef.current = fresh.id;
    onNotes((prev) => {
      const i = prev.findIndex((n) => n.id === id);
      if (i < 0) return [...prev, fresh];
      return [...prev.slice(0, i + 1), fresh, ...prev.slice(i + 1)];
    });
  };

  /** Backspace in an empty block removes it and puts the caret in the one above. */
  const removeBlock = (id: string) => {
    onNotes((prev) => {
      const i = prev.findIndex((n) => n.id === id);
      if (i < 0) return prev;
      focusRef.current = i > 0 ? prev[i - 1].id : null;
      return prev.filter((n) => n.id !== id);
    });
  };

  /** First keystroke on the empty page creates block one. */
  const startFirstBlock = (text: string) => {
    const fresh: NoteEntry = { id: crypto.randomUUID(), at: new Date(), text };
    focusRef.current = fresh.id;
    onNotes(() => [fresh]);
  };

  return (
    // onBlur here catches every field on the page — React's onBlur is focusout,
    // which bubbles — so one handler settles the debounced write whenever focus
    // leaves anything the user was typing in.
    <section
      onBlur={onFlush}
      className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-sm"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-9 pt-8 pb-6">
        {/* ── document header ─────────────────────────────────── */}
        <input
          aria-label={t("capture.notes.title")}
          value={details.name}
          readOnly={titleLocked}
          placeholder={t("capture.notes.titlePlaceholder")}
          onChange={(e) => onDetails({ name: e.target.value })}
          className={cn(
            "w-full border-none bg-transparent p-0 font-display text-[25px] leading-tight",
            "tracking-tight outline-none placeholder:text-muted-foreground/70 placeholder:italic",
            "focus-visible:ring-0",
            titleLocked && "cursor-default",
          )}
        />

        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-0.5">
          {BYLINE.map(({ key, label, prompt }) => (
            <BylineField
              key={key}
              label={t(label)}
              prompt={t(prompt)}
              value={details[key]}
              onChange={(v) => onDetails({ [key]: v } as Partial<MeetingDetailsValue>)}
            />
          ))}
        </div>

        <div className="mt-5 mb-4 h-px bg-border" />

        {/* ── body ────────────────────────────────────────────── */}
        {notes.length === 0 ? (
          <div className="flex">
            <span className="w-12 shrink-0" aria-hidden="true" />
            <textarea
              aria-label={t("capture.notes.body")}
              rows={1}
              value=""
              onChange={(e) => startFirstBlock(e.target.value)}
              placeholder={t("capture.notes.bodyPlaceholder")}
              className="flex-1 resize-none border-none bg-transparent p-0 text-[15px]
                         leading-[1.85] outline-none placeholder:text-muted-foreground"
            />
          </div>
        ) : (
          notes.map((n) => (
            <NoteBlock
              key={n.id}
              entry={n}
              register={(el) => {
                if (el) blockRefs.current.set(n.id, el);
                else blockRefs.current.delete(n.id);
              }}
              onText={(t) => setText(n.id, t)}
              onSplit={() => splitAfter(n.id)}
              onRemove={() => removeBlock(n.id)}
            />
          ))
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between border-t border-border px-9 py-2
                      font-mono text-[10px] uppercase tracking-[0.09em] text-muted-foreground">
        <span>{statusLine}</span>
      </div>
    </section>
  );
}

/** One inline byline field. Sized in `ch` so a filled value sits inline like a
 *  byline instead of stretching to a form-width box. Exported for the Upload
 *  tab's document header (MEE-146), which adopts this page's pattern. */
export function BylineField({
  label, prompt, value, onChange, describedBy,
}: {
  label: string;
  prompt: string;
  value: string;
  onChange: (v: string) => void;
  /** The id of a line that explains the field. */
  describedBy?: string;
}) {
  return (
    <input
      aria-label={label}
      aria-describedby={describedBy}
      value={value}
      placeholder={prompt}
      onChange={(e) => onChange(e.target.value)}
      size={Math.max(prompt.length, value.length + 1)}
      className="max-w-full border-none bg-transparent p-0 text-[12.5px] leading-relaxed
                 text-foreground/75 outline-none placeholder:text-muted-foreground
                 focus-visible:ring-0 focus-visible:underline focus-visible:decoration-dotted
                 focus-visible:underline-offset-4"
    />
  );
}

/** One note block: an auto-growing textarea with its timestamp in the margin.
 *  The stamp is display-only (HH:MM) — the file keeps the full [HH:MM:SS] via
 *  formatNoteLine. */
function NoteBlock({
  entry, register, onText, onSplit, onRemove,
}: {
  entry: NoteEntry;
  register: (el: HTMLTextAreaElement | null) => void;
  onText: (t: string) => void;
  onSplit: () => void;
  onRemove: () => void;
}) {
  const { t } = useShell();
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [entry.text]);

  const stamp = `${pad(entry.at.getHours())}:${pad(entry.at.getMinutes())}`;

  return (
    <div className="flex">
      <span
        aria-hidden="true"
        className="w-12 shrink-0 select-none pt-[3px] font-mono text-[10.5px] leading-[1.85] text-muted-foreground/45"
      >
        {stamp}
      </span>
      <textarea
        ref={(el) => { ref.current = el; register(el); }}
        aria-label={t("capture.notes.blockLabel", { time: stamp })}
        rows={1}
        value={entry.text}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onSplit();
          } else if (e.key === "Backspace" && entry.text === "") {
            e.preventDefault();
            onRemove();
          }
        }}
        className="mb-3 flex-1 resize-none overflow-hidden border-none bg-transparent p-0
                   text-[15px] leading-[1.85] outline-none focus-visible:ring-0"
      />
    </div>
  );
}
