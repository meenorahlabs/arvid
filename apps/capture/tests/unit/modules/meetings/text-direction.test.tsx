// @vitest-environment jsdom
// The same on the Meetings screen: a meeting's page, the lines of an added recording and the search hits. A line of the
// page that begins with a time, and YOU or THEM, keeps those where they are: only the words after them find their own
// direction. What a line says is the same, letter for letter, except that YOU or THEM before the words is shown as the
// speaker mark ("You", "Them"), the one the live text uses.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup } from "@testing-library/react";
import { TimedRow } from "@/modules/meetings/views/AddedSound";
import { Hits } from "@/modules/meetings/views/Hits";
import { MeetingPage } from "@/modules/meetings/views/MeetingPage";
import { makeT } from "@/shell/services";
import { renderInShell } from "../../../helpers/renderInShell";
import { FJORDLYS, FJORDLYS_ID, FP, fakeIndex, found, hit, linesOf, meetingPage } from "./fakeIndex";

const ARABIC = "اتفقنا على 3 عقود مع Acme.";
/** Each file's lines: what stands before the words, and the words. */
const FILES: Record<string, Array<[string, string]>> = {
  "summary_en.txt": [["", ARABIC], ["", `- ${ARABIC}`], ["", "YOU: is a word here"]],
  "transcript.txt": [
    ["", "# Meeting: Weekly"],
    ["[10:02:04] THEM: ", ARABIC],
    ["[10:02:09] YOU: ", `Yes. ${ARABIC}`],
    ["[10:02:15] ", ARABIC],
    ["[10:02:20] YOU: ", "THEM: was what he said"],
    ["[10:02:25] ", "At [10:00:00] YOU: spoke"],
    ["[10:02:30] ", `NB: ${ARABIC}`],
  ],
  "notes.txt": [["[10:05:00] ", ARABIC], ["", "The east side is worse."]],
  "translated_nb.txt": [["[10:02:04] [src 3,4] ", ARABIC]],
};
const directions = (root: Element) =>
  [root, ...root.querySelectorAll("*")].filter((e) => e.hasAttribute("dir")).map((e) => [e.getAttribute("dir"), e.textContent]);

const realScroll = Element.prototype.scrollIntoView;
beforeEach(() => { Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { cleanup(); Element.prototype.scrollIntoView = realScroll; });

async function page(target: { file: string; line_start: number; line_end: number; fp: string } | null) {
  const f = fakeIndex();
  const whole = meetingPage();
  f.answers.meeting = () => ({ ...whole, files: whole.files.filter((x: { name: string }) => x.name in FILES) });
  f.answers.lines = (p: { file: string }) => {
    const lines = FILES[p.file].map(([head, words]) => head + words);
    return linesOf(p.file, { lines, to: lines.length, total: lines.length });
  };
  renderInShell(<MeetingPage client={f.client} id={FJORDLYS_ID} target={target} onBack={() => {}} openFolder={() => {}} />);
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
/** The line as the page shows it: YOU or THEM before the words is the speaker mark's word. */
const asShown = (head: string) => head.replace(/(YOU|THEM): $/, (_m, who: string) => (who === "YOU" ? "You" : "Them"));
const lineOf = (file: string, n: number) => document.querySelector(`[data-file="${file}"] [data-line="${n}"]`)!;

describe("the direction of the meeting's words in Meetings", () => {
  it("a meeting's page: the words of every line, never its time, its YOU or THEM or its number, and every line as it was", async () => {
    await page(null);
    let lines = 0;
    for (const [file, rows] of Object.entries(FILES)) {
      rows.forEach(([head, words], i) => {
        const line = lineOf(file, i + 1);
        expect(line.textContent, `${file} ${i + 1}`).toBe(asShown(head) + words);
        expect(directions(line), `${file} ${i + 1}`).toEqual([["auto", words]]);
        lines += 1;
      });
    }
    expect(directions(document.body), "nothing else on the page has a direction").toHaveLength(lines);
  });

  it("a line marked from a search: the same, and the whole line is marked", async () => {
    await page({ file: "transcript.txt", line_start: 2, line_end: 2, fp: FP["transcript.txt"] });
    const line = lineOf("transcript.txt", 2);
    expect([...line.querySelectorAll("mark")].map((m) => m.textContent)).toEqual([`[10:02:04] Them${ARABIC}`]);
    expect(directions(line)).toEqual([["auto", ARABIC]]);
  });

  it("a line of an added recording: the words, not the time", () => {
    for (const on of [false, true]) {
      const { container } = renderInShell(<TimedRow n={1} time="10:02:04" text={ARABIC} on={on} />);
      expect(directions(container)).toEqual([["auto", ARABIC]]);
      cleanup();
    }
  });

  it("the search hits and the near matches: the words that were found, with their marks, and nothing around them", () => {
    const passage = hit({ snippet: "… على 3 \u0002عقود\u0003 مع Acme …" });
    const result = found({ hits: [{ meeting: FJORDLYS, passages: [passage], more: 0 }], hit_count: 1, meeting_count: 1, near: [{ meeting: FJORDLYS, passage }] });
    const { container } = renderInShell(<Hits result={result as never} t={makeT("en")} locale="en" onOpen={() => {}} />);
    const words = "… على 3 عقود مع Acme …";
    expect(directions(container)).toEqual([["auto", words], ["auto", words]]);
    expect([...container.querySelectorAll("[dir] mark")].map((m) => m.textContent)).toEqual(["عقود", "عقود"]);
  });
});
