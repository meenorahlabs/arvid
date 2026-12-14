// src/lib/transcript.ts
// Pure helpers for transcript persistence — no Tauri, no DOM. Fully
// unit-testable. The useTranscriptSave hook drives these and owns the I/O.

/** Slugify a session name for use in a filename. Whitespace/punctuation-only
 *  input falls back to "arvid-broadcast" (the default event name). */
export function slugifySessionName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "arvid-broadcast";
}

/** Zero-pad to two digits. */
function pad(n: number): string {
  return n.toString().padStart(2, "0");
}

/** Per-event folder name: "<slug>_<YYYY-MM-DD_HHMMSS>" in local time. Used as
 *  the directory under ~/Documents/arvid-broadcaster/events/ for both the
 *  transcript and the per-language summaries from a single broadcast.
 *
 *  Seconds are part of the identity, not decoration (MEE-117): the name was
 *  minute-granular, so a Stop followed by a Start inside the same minute
 *  resolved to the SAME folder — the second recording overwrote the first
 *  one's files on disk and inherited its already-finalized sync marker, which
 *  strands it (planFolderSync is keyed on file name). Folders written before
 *  this change keep their old 4-digit names; nothing migrates them. */
export function eventFolderName(sessionName: string, startedAt: Date): string {
  const slug = slugifySessionName(sessionName);
  const date =
    `${startedAt.getFullYear()}-${pad(startedAt.getMonth() + 1)}-` +
    `${pad(startedAt.getDate())}`;
  const time =
    `${pad(startedAt.getHours())}${pad(startedAt.getMinutes())}` +
    `${pad(startedAt.getSeconds())}`;
  return `${slug}_${date}_${time}`;
}

/** Human-readable broadcast length: "mm:ss" under an hour, "h:mm:ss" at or
 *  past one. Fractional input is floored; negatives clamp to zero. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

/** Per-language summary filename written inside an event folder. */
export function summaryFileName(lang: string): string {
  return `summary_${lang.toLowerCase()}.txt`;
}

/** One transcript line: "[HH:MM:SS] text\n" in local time. A dual-capture
 *  speaker tag (you/them) is prefixed as "YOU: " / "THEM: " when given;
 *  omitted → identical to the single-stream format. */
export function formatTranscriptLine(
  text: string,
  at: Date,
  speaker?: "you" | "them",
): string {
  const time =
    `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  const who = speaker ? `${speaker.toUpperCase()}: ` : "";
  return `[${time}] ${who}${text.trim()}\n`;
}

/** Per-language translation filename written inside an event folder. Mirrors
 *  summaryFileName. Translations live in their OWN file per language and are
 *  NEVER interleaved into transcript.txt, which stays strictly as-spoken.
 *
 *  `translated_`, not `translation_`: batch upload already writes
 *  `translated_<lang>.txt` into this same events layout
 *  (apps/capture/src/lib/saveUploadResult.ts), and one artifact class should
 *  not have two spellings a single letter-group apart sitting in one folder.
 *  It is also the spelling the shipped server contract already uses, so if
 *  these files are ever added to the sync whitelist there is nothing to
 *  rename. */
export function translationFileName(lang: string): string {
  return `translated_${lang.toLowerCase()}.txt`;
}

/** One translation line: "[HH:MM:SS] text\n", with an optional provenance
 *  marker "[src 3,4] " between the stamp and the text naming the STT final ids
 *  this chunk covers. Ids are written comma-joined in the order given (no
 *  ranges, no sorting) so the file mirrors the wire exactly. Absent or empty
 *  ids → stamp + text only: a translation chunk with no server-supplied
 *  pairing must not get one invented for it. */
export function formatTranslationLine(
  text: string,
  at: Date,
  sourceIds?: readonly number[],
): string {
  const marker =
    sourceIds && sourceIds.length > 0 ? `[src ${sourceIds.join(",")}] ` : "";
  return formatTranscriptLine(`${marker}${text.trim()}`, at);
}

/** A note scratchpad line: "[HH:MM:SS] text\n" (local time, no speaker).
 *  Same format as a transcript line without the speaker tag. */
export function formatNoteLine(text: string, at: Date): string {
  return formatTranscriptLine(text, at);
}

/** The whole notes body, rendered from the block array — one formatNoteLine per
 *  non-blank block, in order. Blank blocks are skipped (an empty trailing block
 *  is normal while typing). Returns "" when there is nothing to write, which is
 *  what useNotesSave's never-empty guard keys on.
 *
 *  The output is byte-identical to what the old append-per-line writer produced,
 *  which is deliberate: notes.txt keeps both its name and its format, so it stays
 *  inside meeting-sync's NAME_RE whitelist and readable by everything downstream. */
export function serializeNotes(entries: readonly { at: Date; text: string }[]): string {
  let out = "";
  for (const e of entries) {
    if (!e.text.trim()) continue;
    out += formatNoteLine(e.text, e.at);
  }
  return out;
}

const NOTE_LINE_RE = /^\[(\d{2}):(\d{2}):(\d{2})\] (.*)$/;

/** Pure inverse of serializeNotes — parses a notes body (the holding-file
 *  draft, at launch) back into entries. A line matching the format becomes an
 *  entry stamped at that time-of-day on `day` (the on-disk format carries no
 *  date component, so the caller supplies one; the stamp's job is
 *  intra-meeting ordering, not date recovery). A non-matching line folds into
 *  the previous entry's text (multi-line safety — a stray newline saved
 *  inside a note round-trips instead of vanishing or misparsing). Leading
 *  garbage before the first stamp is dropped, since there is no entry yet to
 *  fold it into. */
export function parseNotesFile(text: string, day: Date): { at: Date; text: string }[] {
  const entries: { at: Date; text: string }[] = [];
  const lines = text.split("\n");
  // A trailing newline (the normal case — every serialized line ends in \n)
  // produces one spurious empty element at the end of the split; drop it so
  // it can't fold onto the last entry as a blank continuation line.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const m = NOTE_LINE_RE.exec(line);
    if (m) {
      const [, hh, mm, ss, rest] = m;
      entries.push({
        at: new Date(
          day.getFullYear(), day.getMonth(), day.getDate(),
          Number(hh), Number(mm), Number(ss),
        ),
        text: rest,
      });
    } else if (entries.length > 0) {
      entries[entries.length - 1].text += "\n" + line;
    }
  }
  return entries;
}
