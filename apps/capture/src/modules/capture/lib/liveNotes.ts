// The reader of a meeting's assistant notes: it turns the text Rust's notes read answers into entries
// for the "Assistant notes" tab. The door writes each note as a first line `HH:MM · <assistant> · <heading>` (or
// `HH:MM · <heading>`, with the day first for a meeting that is not running), the text's lines, an optional last line
// `Sources: …`, then a line with nothing on it. The reader only splits text: nothing in it is markup or a link.

export interface LiveNote {
  day: string | null;
  time: string | null;
  assistant: "Claude" | "Codex" | null;
  heading: string | null;
  text: string;
  sources: string | null;
}

const FIRST = /^(?:(\d{4}-\d{2}-\d{2}) )?(\d{2}:\d{2}) · (.+)$/;
const SEP = " · ";

function entryOf(lines: string[]): LiveNote {
  const first = FIRST.exec(lines[0]);
  if (!first) return { day: null, time: null, assistant: null, heading: null, text: lines.join("\n"), sources: null };
  const rest = first[3];
  const cut = rest.indexOf(SEP);
  const name = cut > 0 ? rest.slice(0, cut) : "";
  const named = (name === "Claude" || name === "Codex") && cut + SEP.length < rest.length;
  const body = lines.slice(1);
  let sources: string | null = null;
  if (body.length > 0 && body[body.length - 1].startsWith("Sources: ")) {
    sources = body[body.length - 1].slice("Sources: ".length);
    body.pop();
  }
  return {
    day: first[1] ?? null,
    time: first[2],
    assistant: named ? (name as "Claude" | "Codex") : null,
    heading: named ? rest.slice(cut + SEP.length) : rest,
    text: body.join("\n"),
    sources,
  };
}

/** The entries of the file's text, oldest first, as in the file. */
export function readLiveNotes(file: string): LiveNote[] {
  const entries: LiveNote[] = [];
  let part: string[] = [];
  const flush = () => {
    if (part.length > 0) entries.push(entryOf(part));
    part = [];
  };
  for (const line of file.split(/\r?\n/)) {
    if (line === "") flush();
    else part.push(line);
  }
  flush();
  return entries;
}
