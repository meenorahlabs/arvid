// The index helper marks the words that matched with two control characters; the screen turns them into segments it
// draws as text and <mark>. The helper never sends markup and the screen never draws its text as markup.
export const MARK_START = "\u0002";
export const MARK_END = "\u0003";

export interface Segment {
  text: string;
  mark: boolean;
}

/** The text between a start and the next end is marked; a start without an end marks to the end; a second start
 *  inside a mark and a stray end are dropped. No segment holds either character; neighbours of one kind are joined. */
export function splitMarks(snippet: string): Segment[] {
  const out: Segment[] = [];
  let mark = false;
  let text = "";
  const push = () => {
    if (text === "") return;
    const last = out[out.length - 1];
    if (last && last.mark === mark) last.text += text;
    else out.push({ text, mark });
    text = "";
  };
  for (const ch of snippet) {
    if (ch === MARK_START) {
      if (!mark) { push(); mark = true; }
    } else if (ch === MARK_END) {
      if (mark) { push(); mark = false; }
    } else text += ch;
  }
  push();
  return out;
}
