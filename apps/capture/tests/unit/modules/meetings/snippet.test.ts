// The helper's two markers (U+0002 start, U+0003 end; aidxa's MARK_START / MARK_END) turned into segments the screen
// draws as text and <mark> (Ruling 14: the helper never sends markup, and the screen never draws its text as markup).
import { describe, expect, it } from "vitest";
import { MARK_END, MARK_START, splitMarks } from "@/modules/meetings/lib/snippet";

const S = MARK_START;
const E = MARK_END;

describe("splitMarks", () => {
  it("the markers are U+0002 and U+0003, and the text between them is marked", () => {
    expect([S, E]).toEqual(["\u0002", "\u0003"]);
    expect(splitMarks(`the ${S}pricing${E} for next year`)).toEqual([
      { text: "the ", mark: false }, { text: "pricing", mark: true }, { text: " for next year", mark: false },
    ]);
  });
  it("several marks, at the start and at the end", () => {
    expect(splitMarks(`${S}pricing${E} and ${S}plan${E}`)).toEqual([
      { text: "pricing", mark: true }, { text: " and ", mark: false }, { text: "plan", mark: true },
    ]);
  });
  it("no marker is one plain segment; nothing is nothing", () => {
    expect(splitMarks("plain text")).toEqual([{ text: "plain text", mark: false }]);
    expect(splitMarks("")).toEqual([]);
  });
  it("a start without an end marks to the end; a stray end or a second start is dropped; no control character survives", () => {
    expect(splitMarks(`a ${S}b`)).toEqual([{ text: "a ", mark: false }, { text: "b", mark: true }]);
    expect(splitMarks(`a${E}b`)).toEqual([{ text: "ab", mark: false }]);
    expect(splitMarks(`${S}a${S}b${E}`)).toEqual([{ text: "ab", mark: true }]);
    for (const s of [`${E}${S}${S}x${E}${E}y${S}`, `${S}${E}`, `${S}${S}`]) {
      expect(splitMarks(s).map((p) => p.text).join(""), JSON.stringify(s)).not.toMatch(/[\u0002\u0003]/);
      expect(splitMarks(s).every((p) => p.text.length > 0)).toBe(true);
    }
  });
  it("markup in the text stays text", () => {
    expect(splitMarks(`<b>x</b> ${S}y${E}`)).toEqual([{ text: "<b>x</b> ", mark: false }, { text: "y", mark: true }]);
  });
});
