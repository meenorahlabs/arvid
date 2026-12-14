// apps/capture/src/modules/capture/lib/captions.ts
/** Pure VTT caption parsing — no Tauri, no fs, no network. Turns a .vtt
 *  file's text (bytes are read elsewhere) into the app's transcript format.
 *  Offsets are video-relative, not wall-clock — deliberately not
 *  formatTranscriptLine from @arvid/core (that one takes a wall-clock Date). */

export interface CaptionCue {
  startS: number;
  text: string;
}

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

function decodeEntities(s: string): string {
  return s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m);
}

/** Strip markup tags: inline word-timing (<00:00:01.234><c>...</c>) and
 *  voice (<v Name>...</v>) tags. Keeps the text between tags. */
function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, "");
}

/** Parse one VTT timestamp: "HH:MM:SS.mmm" or hourless "MM:SS.mmm" (both
 *  legal VTT). Returns null if it doesn't look like a timestamp. */
function parseTimestamp(ts: string): number | null {
  const m = /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/.exec(ts.trim());
  if (!m) return null;
  const [, h, min, sec, ms] = m;
  return (h ? Number(h) : 0) * 3600 + Number(min) * 60 + Number(sec) + Number(ms) / 1000;
}

/** A cue-timing line looks like "start --> end [settings...]" — settings
 *  (e.g. "align:start position:0%") and the end timestamp are discarded;
 *  CaptionCue only needs the start offset. */
function parseTimingLine(line: string): number | null {
  const arrow = line.indexOf("-->");
  if (arrow < 0) return null;
  return parseTimestamp(line.slice(0, arrow));
}

/** Parse a .vtt file's text into caption cues. Pure, never throws — empty or
 *  garbage input yields []. Handles cue-timing settings suffixes, inline
 *  word-timing/<c>/<v> tags, HTML entities, NOTE/STYLE/REGION blocks, and
 *  hourless MM:SS.mmm timestamps. */
export function parseVtt(vtt: string): CaptionCue[] {
  if (!vtt || !vtt.trim()) return [];

  const blocks = vtt.replace(/\r\n/g, "\n").split(/\n{2,}/);
  const cues: CaptionCue[] = [];

  for (const block of blocks) {
    const lines = block.split("\n");
    const first = lines[0]?.trim() ?? "";
    if (!first) continue;
    if (first.startsWith("WEBVTT")) continue;
    if (/^(NOTE|STYLE|REGION)(\s|$)/.test(first)) continue;

    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx < 0) continue;
    const startS = parseTimingLine(lines[timingIdx]);
    if (startS === null) continue;

    const textLines = lines
      .slice(timingIdx + 1)
      .map((l) => decodeEntities(stripTags(l)).trim())
      .filter((l) => l.length > 0);
    if (textLines.length === 0) continue;

    cues.push({ startS, text: textLines.join("\n") });
  }

  return cues;
}

/** Rolling-window dedupe for YouTube auto-captions, which repeat the
 *  previous cue's trailing line as the lead-in to the next one. Compares
 *  each cue against the immediately preceding (raw) cue: a duplicate leading
 *  line in a multi-line cue is dropped, keeping only the new line; a
 *  single-line cue that exactly repeats or extends the previous trailing
 *  line is reduced to just its new suffix (or dropped if there is none).
 *  Conservative — when the overlap isn't a clean match, the cue is kept
 *  unchanged: duplicates beat lost words. No-op on clean creator captions
 *  (no repeated lines to find). */
export function dedupeAutoCues(cues: CaptionCue[]): CaptionCue[] {
  const out: CaptionCue[] = [];

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const prev = i > 0 ? cues[i - 1] : undefined;
    if (!prev) {
      out.push(cue);
      continue;
    }

    const lines = cue.text.split("\n");
    const prevLines = prev.text.split("\n");
    const prevTrailing = prevLines[prevLines.length - 1];

    if (lines.length > 1 && lines[0] === prevTrailing) {
      const rest = lines.slice(1).join("\n").trim();
      if (rest) out.push({ startS: cue.startS, text: rest });
      continue;
    }
    if (lines.length === 1 && lines[0] === prevTrailing) {
      // Whole cue duplicates the previous trailing line exactly — nothing new.
      continue;
    }
    if (lines.length === 1 && prevTrailing && lines[0].startsWith(prevTrailing + " ")) {
      const rest = lines[0].slice(prevTrailing.length).trim();
      if (rest) out.push({ startS: cue.startS, text: rest });
      continue;
    }

    // Unsure — keep the cue unchanged.
    out.push(cue);
  }

  return out;
}

function pad(n: number): string {
  return n.toString().padStart(2, "0");
}

/** Video-relative offset as "HH:MM:SS", always zero-padded to two hour
 *  digits (even for cues parsed from hourless VTT timestamps). */
function formatOffset(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/** Render cues as transcript lines: "[HH:MM:SS] text\n" per cue, video-
 *  relative offsets. Multi-line cue text is joined with spaces — caption
 *  line-wraps are display formatting, not sentence breaks. */
export function cuesToTranscript(cues: CaptionCue[]): string {
  return cues
    .map((cue) => `[${formatOffset(cue.startS)}] ${cue.text.replace(/\n/g, " ").trim()}\n`)
    .join("");
}
