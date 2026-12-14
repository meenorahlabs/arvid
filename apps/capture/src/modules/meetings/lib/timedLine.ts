// A line of an added recording's transcript or notes, as the page shows it: the leading "[HH:MM:SS] " is the line's own time
// of day, so the page takes it off the text and, for the transcript, shows it as plain text beside the words.
const STAMP = /^\[(\d{2}):(\d{2}):(\d{2})\] ?/;

export interface Timed { time: string; text: string }

/** The line's time and its text, or null when it does not begin with a time. */
export function timedLine(line: string): Timed | null {
  const m = STAMP.exec(line);
  if (!m) return null;
  return { time: `${m[1]}:${m[2]}:${m[3]}`, text: line.slice(m[0].length) };
}

const HEAD = /^\[\d{2}:\d{2}:\d{2}\] ?(?:\[src [^\]]*\] ?)?(?:(?:YOU|THEM): )?/;

/** A line split into what stands before the words (its time, a translation's `[src …]`, YOU or THEM) and the words; `head + words` is the line. */
export function spokenLine(line: string): { head: string; words: string } {
  const head = HEAD.exec(line)?.[0] ?? "";
  return { head, words: line.slice(head.length) };
}

/** The same line without its time. */
export const withoutTime = (line: string): string => timedLine(line)?.text ?? line;

/** The lines before the first timed one that are the file's own head (`# …` and a rule of dashes), which the page leaves out. */
export function isHead(lines: readonly string[], i: number): boolean {
  if (!/^#|^-{3,}$/.test(lines[i])) return false;
  for (let k = 0; k < i; k += 1) if (STAMP.test(lines[k])) return false;
  return true;
}
