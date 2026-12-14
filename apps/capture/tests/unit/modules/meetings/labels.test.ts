// What a hit says before its snippet (Ruling 20): the file in words, the time, the line or lines, a summary's or a
// translation's language in the app's language, an image by its kind and file, the title passage as "Meeting
// details"; never a file name or a source's machine word. Norwegian from the authored nb table.
import { describe, expect, it } from "vitest";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { makeT, type Translate } from "@/shell/services";
import { hitLabel } from "@/modules/meetings/lib/format";

type Table = Record<string, string | undefined>;
const tNb = ((key: string, params: Record<string, string | number> = {}) =>
  Object.entries(params).reduce((s, [k, v]) => s.split(`{${k}}`).join(String(v)), (nb as Table)[key] ?? (en as Table)[key] ?? key)) as Translate;
const tEn = makeT("en");
const BASE = { passage: 1, source: "transcript", file: "transcript.txt", lang: null, line_start: 1, line_end: 1, at: null, speaker: null, photo: null, visual_kind: null, snippet: "", fp: null };
const h = (over: Record<string, unknown>) => ({ ...BASE, ...over }) as Parameters<typeof hitLabel>[0];

const TRANSCRIPT = h({ line_start: 212, line_end: 215, at: "00:14:05" });
const ONE_LINE = h({ line_start: 212, line_end: 212, at: "00:14:05" });
const NO_TIME = h({ line_start: 3, line_end: 3 });
const NOTES = h({ source: "notes", file: "notes.txt", line_start: 4, line_end: 4, at: "00:20:11" });
const TRANSLATION = h({ source: "translation", file: "translated_nb.txt", lang: "nb", line_start: 3, line_end: 3, at: "00:14:05" });
const SCREENSHOT = h({ source: "visual", file: "visual.txt", photo: "photo_03.png", visual_kind: "screenshot", line_start: 3, line_end: 3, at: "00:31:10" });
const PHOTO = h({ source: "visual", file: "visual.txt", photo: "photo_01.jpg", visual_kind: "photo", line_start: 1, line_end: 1 });
const IMAGES = h({ source: "visual", file: "visual.txt", line_start: 2, line_end: 2 });
const SUMMARY = h({ source: "summary", file: "summary_en.txt", lang: "en", line_start: 1, line_end: 2 });
const SUMMARY_NO_LANG = h({ source: "summary", file: "summary.txt", line_start: 1, line_end: 1 });
const TITLE = h({ source: "title", file: "", line_start: 0, line_end: 0 });
const ALL = [TRANSCRIPT, ONE_LINE, NO_TIME, NOTES, TRANSLATION, SCREENSHOT, PHOTO, IMAGES, SUMMARY, SUMMARY_NO_LANG, TITLE];

describe("hitLabel", () => {
  it("the transcript, the notes and a translation: the file in words, the time, the line or lines", () => {
    expect([TRANSCRIPT, ONE_LINE, NO_TIME, NOTES, TRANSLATION].map((x) => hitLabel(x, tEn, "en"))).toEqual([
      "Transcript, 00:14:05, lines 212–215",
      "Transcript, 00:14:05, line 212",
      "Transcript, line 3",
      "Notes, 00:20:11, line 4",
      "Translation · Norwegian Bokmål, 00:14:05, line 3",
    ]);
  });
  it("an image by its kind and file, a summary by its language, the title passage", () => {
    expect([SCREENSHOT, PHOTO, IMAGES, SUMMARY, SUMMARY_NO_LANG, TITLE].map((x) => hitLabel(x, tEn, "en"))).toEqual([
      "Screenshot photo_03.png", "Photo photo_01.jpg", "Images, line 2", "Summary · English", "Summary", "Meeting details",
    ]);
  });
  it("in Norwegian", () => {
    expect([TRANSCRIPT, NOTES, TRANSLATION, SCREENSHOT, PHOTO, SUMMARY, TITLE].map((x) => hitLabel(x, tNb, "nb"))).toEqual([
      "Transkripsjon, 00:14:05, linje 212–215",
      "Notater, 00:20:11, linje 4",
      "Oversettelse · norsk bokmål, 00:14:05, linje 3",
      "Skjermbilde photo_03.png",
      "Bilde photo_01.jpg",
      "Sammendrag · engelsk",
      "Møtedetaljer",
    ]);
  });
  it("never a file's name or a source's machine word", () => {
    for (const x of ALL) {
      expect(hitLabel(x, tEn, "en"), x.source).not.toMatch(/\.txt|\btranscript\b|\bnotes\b|\bvisual\b|\bsummary\b|\btranslation\b|\btitle\b/);
    }
  });
});
