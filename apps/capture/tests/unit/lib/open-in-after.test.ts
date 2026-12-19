// The message "Open in…" fills in for a finished meeting, from the meeting's page under Meetings (lib/assistantLink.ts,
// afterMessage): it gives the assistant the meeting and says that with the build's plugin it can read the meeting's
// notes, transcript and summary, in Arvid's language; the person types the ask. It names the meeting by the name the
// Meetings screen shows, or, without one, by
// its weekday, day, month and start. The day carries the year when the meeting is not from the computer's current year,
// both years read on the computer's own clock (meetingDate); every date here is made with the local Date constructor,
// so the tests read the same in every time zone. The page hands in the shown name; a shown name that is still
// "capture", or empty once cleaned, is no name. The name is cleaned as the running meeting's title is, and the message
// carries nothing else of the meeting. The during-meeting form has no year: it is built while the meeting runs.
import { describe, expect, it } from "vitest";
import { ASSISTANT_KEYS, TITLE_MAX, afterMessage, firstMessage, meetingDate } from "@/lib/assistantLink";
import { makeT } from "@/shell/services";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const EN = { t: makeT("en"), locale: "en" } as const;
const NB = { t: makeT("nb"), locale: "nb" } as const;
const START = new Date(2026, 11, 17, 10, 30);
const NOW = new Date(2026, 11, 18, 12, 0);
const LAST_YEAR = new Date(2025, 11, 18, 10, 30);
const TAIL_EN = "with the Arvid plugin you can read my notes, the transcript and the summary.";
const TAIL_NB = "med Arvid-tillegget kan du lese notatene mine, transkripsjonen og oppsummeringen.";

/** Rust's byte rule (`src-tauri/src/assistant_link.rs`), as the moved assistantLink test counts it. */
const STARTS = { claude: 25, cowork: 22, codex: 27 } as const;
function addressBytes(start: number, text: string): number {
  let n = start;
  for (const b of new TextEncoder().encode(text)) n += b < 0x80 && /[A-Za-z0-9\-._~]/.test(String.fromCharCode(b)) ? 1 : 3;
  return n;
}
const codePoints = (s: string) => Array.from(s).length;

describe("the message for a finished meeting", () => {
  it("names the meeting by its shown name, its day and its start, in English and Norwegian", () => {
    expect(afterMessage(EN, "Weekly planning", START, NOW))
      .toBe(`About my meeting "Weekly planning" (Thursday 17 December, 10:30): ${TAIL_EN}`);
    expect(afterMessage(NB, "Ukeplanlegging", START, NOW))
      .toBe(`Om møtet mitt «Ukeplanlegging» (torsdag 17. desember, 10:30): ${TAIL_NB}`);
  });

  it("without a name it is named by its day and start: an empty name, one empty once cleaned, and a shown name still capture", () => {
    for (const shown of ["", "   ", '"«»"', "capture", " capture "]) {
      expect(afterMessage(EN, shown, START, NOW), JSON.stringify(shown))
        .toBe(`About my meeting from Thursday 17 December, 10:30: ${TAIL_EN}`);
      expect(afterMessage(NB, shown, START, NOW), JSON.stringify(shown))
        .toBe(`Om møtet mitt fra torsdag 17. desember, 10:30: ${TAIL_NB}`);
    }
    expect(afterMessage(EN, "Capture", START, NOW)).toBe(`About my meeting "Capture" (Thursday 17 December, 10:30): ${TAIL_EN}`);
  });

  it("the year: none for a meeting of this year, the year for one of last year, in both languages", () => {
    expect(meetingDate(START, "en", NOW)).toBe("Thursday 17 December");
    expect(meetingDate(LAST_YEAR, "en", NOW)).toBe("Thursday 18 December 2025");
    expect(meetingDate(LAST_YEAR, "nb", NOW)).toBe("torsdag 18. desember 2025");
    expect(afterMessage(EN, "Weekly planning", LAST_YEAR, NOW))
      .toBe(`About my meeting "Weekly planning" (Thursday 18 December 2025, 10:30): ${TAIL_EN}`);
    expect(afterMessage(NB, "", LAST_YEAR, NOW)).toBe(`Om møtet mitt fra torsdag 18. desember 2025, 10:30: ${TAIL_NB}`);
    expect(meetingDate(START, "en", new Date(2025, 0, 1, 9, 0)), "a clock set back: the meeting's year differs").toBe("Thursday 17 December 2026");
  });

  it("across New Year the computer's own year counts: a meeting on 31 December opened on 1 January shows its year, one of 1 January does not", () => {
    const eve = new Date(2026, 11, 31, 23, 30);
    expect(meetingDate(eve, "en", new Date(2026, 11, 31, 23, 59, 59))).toBe("Thursday 31 December");
    expect(meetingDate(eve, "en", new Date(2027, 0, 1, 0, 0, 0))).toBe("Thursday 31 December 2026");
    expect(meetingDate(new Date(2027, 0, 1, 0, 10), "nb", new Date(2027, 0, 1, 0, 20))).toBe("fredag 1. januar");
    expect(afterMessage(EN, "Nyttårsmøte", eve, new Date(2027, 0, 1, 0, 10)))
      .toBe(`About my meeting "Nyttårsmøte" (Thursday 31 December 2026, 23:30): ${TAIL_EN}`);
  });

  it("the name is cleaned as the running meeting's title is: line breaks and control characters, the quote marks, a cut after 120 code points", () => {
    expect(afterMessage(EN, 'Weekly\nplanning "Q4"\u0007', START, NOW))
      .toBe(`About my meeting "Weekly planning Q4" (Thursday 17 December, 10:30): ${TAIL_EN}`);
    expect(TITLE_MAX).toBe(120);
    const e120 = "🎉".repeat(120);
    expect(afterMessage(EN, e120, START, NOW)).toContain(`"${e120}" (`);
    expect(afterMessage(EN, `${e120}🎉`, START, NOW)).toContain(`"${e120}…" (`);
  });

  it("carries the shown name, the day and the start only", () => {
    const m = afterMessage(EN, "zqxmerke", START, NOW);
    expect(m.replace("zqxmerke", "")).toBe(`About my meeting "" (Thursday 17 December, 10:30): ${TAIL_EN}`);
    expect(afterMessage.length).toBe(4);
  });

  it("the two forms are in both tables with the same placeholders, and no message says index, door, tool or MCP", () => {
    for (const k of ["capture.assistant.after", "capture.assistant.afterNoTitle"] as const) {
      expect(en[k], k).toBeTruthy();
      expect(nb[k], k).toBeTruthy();
      expect(nb[k].match(/\{\w+\}/g)?.sort(), k).toEqual(en[k].match(/\{\w+\}/g)?.sort());
    }
    const all = [
      afterMessage(EN, "Weekly planning", START, NOW), afterMessage(NB, "", START, NOW),
      firstMessage(EN, "Weekly planning", START), firstMessage(NB, "", START),
    ];
    for (const m of all) expect(m, m).not.toMatch(/\b(index|indeks|door|tools?|verktøy|MCP)\b/i);
  });

  it("the longest message for a finished meeting stays within Rust's 600 code points and, in every row, its address within 2,000 bytes", () => {
    for (const lang of [EN, NB]) {
      for (const title of ["🎉".repeat(150), "ø".repeat(400)]) {
        const m = afterMessage(lang, title, LAST_YEAR, NOW);
        expect(codePoints(m)).toBeLessThanOrEqual(600);
        for (const key of ASSISTANT_KEYS) expect(addressBytes(STARTS[key], m), key).toBeLessThanOrEqual(2000);
      }
    }
    expect(codePoints(afterMessage(EN, "🎉".repeat(121), LAST_YEAR, NOW))).toBe(253);
    expect(codePoints(afterMessage(NB, "🎉".repeat(121), LAST_YEAR, NOW))).toBe(255);
    expect(addressBytes(0, afterMessage(EN, "🎉".repeat(121), LAST_YEAR, NOW))).toBe(1641);
    expect(addressBytes(0, afterMessage(NB, "🎉".repeat(121), LAST_YEAR, NOW))).toBe(1646);
  });
});
