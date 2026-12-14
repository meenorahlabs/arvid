// src/components/blocks/path-text.tsx
// A text that holds a folder path, with a break place (`<wbr>`) after each `/` and `\`: the line breaks after a
// folder separator or at a space, and inside a name only when the name alone is too long (the parent sets
// `[overflow-wrap:anywhere]`). No character is added, so copied text is the same.
import { Fragment } from "react";

export function PathText({ text }: { text: string }) {
  // The capture group keeps each separator as its own piece.
  return (
    <>
      {text.split(/([/\\])/).map((piece, i) => (
        <Fragment key={i}>
          {piece}
          {piece === "/" || piece === "\\" ? <wbr /> : null}
        </Fragment>
      ))}
    </>
  );
}
