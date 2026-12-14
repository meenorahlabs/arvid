// One line of visual.txt as parts: "[HH:MM:SS] name: body", the body split on " ¶ " (the writer's break, with its
// spaces; a ¶ without them is text). Parts are kept as written. The module imports nothing from the capture module.
export interface VisualBlock { time: string | null; name: string | null; lead: string | null; text: string[]; look: string | null }

const HEAD = /^\[(\d{2}:\d{2}:\d{2})\] (\S+?):(?: |$)/;
const BREAK = " ¶ ";

export function parseVisualLine(line: string): VisualBlock {
  const m = HEAD.exec(line);
  const body = m ? line.slice(m[0].length) : line;
  const parts = body === "" ? [] : body.split(BREAK);
  return {
    time: m ? m[1] : null,
    name: m ? m[2] : null,
    lead: parts.length > 0 ? parts[0] : null,
    text: parts.length === 0 ? [] : parts.length === 2 ? [parts[1]] : parts.slice(1, -1),
    look: parts.length >= 3 ? parts[parts.length - 1] : null,
  };
}
