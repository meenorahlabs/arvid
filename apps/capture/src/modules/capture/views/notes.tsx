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

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { cn } from "@arvid/core/lib/utils";
import { useShell, type MessageKey } from "@/shell/services";
import type { NoteEntry } from "../activity/context";
import { weave, type SheetEntry } from "../lib/noteSheet";
import { SheetEntryView, entryName, useArrivals } from "./sheet-entry";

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
  barEnd,
  sheet,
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
  /** What sits at the right end of the bottom bar (the Open in… button and its words). */
  barEnd?: ReactNode;
  /** What other writers saved for this meeting, shown between the lines as boxes: an array (an empty one too) turns
   *  the boxes on; null or absent, the card as it was. */
  sheet?: SheetEntry[] | null;
}) {
  const { t } = useShell();
  const areaRef = useRef<HTMLDivElement>(null);
  const on = sheet !== null && sheet !== undefined;
  const arrivals = useArrivals(sheet);
  const woven = useMemo(() => weave(notes, sheet ?? []), [notes, sheet]);
  const fresh = on ? sheet.filter((e) => arrivals.has(e.key)) : [];
  const polite = fresh.length === 0 ? "" : fresh.length === 1 ? t("capture.sheet.arrived", { name: entryName(fresh[0], t) }) : t("capture.sheet.arrivedMany");

  // When the boxes change, read before they are drawn where the page stands: at its bottom (within 4 px), else the
  // element to hold (the focused line when it is in view, else the first line or box in view) and its top. After the
  // draw, keep the bottom in sight or move the scroll by what that element moved.
  const keysNow = on ? sheet.map((e) => e.key).join("|") : "";
  const keysSeen = useRef(keysNow);
  const hold = useRef<{ bottom: boolean; el: Element | null; top: number } | null>(null);
  if (keysNow !== keysSeen.current) {
    keysSeen.current = keysNow;
    const area = areaRef.current;
    if (area) {
      if (area.scrollHeight - area.clientHeight - area.scrollTop <= 4) hold.current = { bottom: true, el: null, top: 0 };
      else {
        const box = area.getBoundingClientRect();
        const inView = (el: Element) => { const r = el.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; };
        const focused = document.activeElement;
        const el = focused instanceof HTMLTextAreaElement && area.contains(focused) && inView(focused)
          ? focused
          : Array.from(area.querySelectorAll("textarea, [role='note']")).find(inView) ?? null;
        hold.current = el ? { bottom: false, el, top: el.getBoundingClientRect().top } : null;
      }
    }
  }
  useLayoutEffect(() => {
    const h = hold.current;
    hold.current = null;
    const area = areaRef.current;
    if (!h || !area) return;
    if (h.bottom) area.scrollTop = area.scrollHeight;
    else if (h.el && h.el.isConnected) area.scrollTop += h.el.getBoundingClientRect().top - h.top;
  }, [keysNow]);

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
      className="relative flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-sm"
    >
      <div
        ref={areaRef}
        style={on ? { overflowAnchor: "none" } : undefined}
        className="min-h-0 flex-1 overflow-y-auto px-9 pb-6 pt-8"
      >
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
        {woven.head.map((e) => (
          <SheetEntryView key={e.key} entry={e} size="page" arrived={arrivals.get(e.key) ?? null} t={t} />
        ))}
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
            <Fragment key={n.id}>
              <NoteBlock
                entry={n}
                register={(el) => {
                  if (el) blockRefs.current.set(n.id, el);
                  else blockRefs.current.delete(n.id);
                }}
                onText={(t) => setText(n.id, t)}
                onSplit={() => splitAfter(n.id)}
                onRemove={() => removeBlock(n.id)}
              />
              {(woven.after[n.id] ?? []).map((e) => (
                <SheetEntryView key={e.key} entry={e} size="page" arrived={arrivals.get(e.key) ?? null} t={t} />
              ))}
            </Fragment>
          ))
        )}
      </div>

      {on && <p aria-live="polite" className="sr-only">{polite}</p>}

      <div className="flex h-[33px] shrink-0 items-center justify-between gap-3 border-t border-border px-9 text-xs text-muted-foreground">
        <span className="shrink-0 whitespace-nowrap">{statusLine}</span>
        {barEnd && <div className="flex min-w-0 flex-1 items-center justify-end gap-3">{barEnd}</div>}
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

  // The height follows the width too: a narrower column wraps the text into more rows.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const stamp = `${pad(entry.at.getHours())}:${pad(entry.at.getMinutes())}`;

  return (
    <div className="flex">
      <span
        aria-hidden="true"
        className="w-12 shrink-0 select-none pt-[3px] font-mono text-xs leading-[1.85] text-muted-foreground/45"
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
