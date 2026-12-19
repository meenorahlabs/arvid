// The meeting screen's widths (lib/sheetLayout.ts). One pure function answers, from the work area's outer width (its
// border box: the main area beside the sidebar) and the width the person dragged in this meeting (or none), whether
// the transcript sheet sits beside the notes or over them, and how wide each is. The paddings are inside it, so one
// outer width always gives one mode, whatever the sheet's state. Beside, the notes never go under 520 px and notes,
// gap and sheet fill the inner width exactly; over, the notes keep their whole width and the sheet lies over them.
import { describe, expect, it } from "vitest";
import {
  BAR_HEIGHT, BESIDE_FROM, GAP, NOTES_MIN, OVER_MAX, OVER_MIN, OVER_SHARE, PAD, SHEET_MAX, SHEET_MIN, SHEET_SHARE,
  SHEET_STEP, SLIDE_MS, TAB_ROOM, WORDS_FRESH_MS, notesShare, sheetLayout, sheetLimits,
} from "@/modules/capture/lib/sheetLayout";

const DRAGGED = [null, 0, 120, 299, 300, 301, 361, 450, 559, 560, 561, 900, 5000];

describe("the constants", () => {
  it("are the screen's rules, in one place", () => {
    expect({ NOTES_MIN, SHEET_MIN, SHEET_MAX, SHEET_SHARE, GAP, PAD, TAB_ROOM, BESIDE_FROM, OVER_SHARE, OVER_MIN, OVER_MAX, BAR_HEIGHT, SHEET_STEP, WORDS_FRESH_MS, SLIDE_MS })
      .toEqual({ NOTES_MIN: 520, SHEET_MIN: 300, SHEET_MAX: 560, SHEET_SHARE: 0.4, GAP: 20, PAD: 24, TAB_ROOM: 40, BESIDE_FROM: 904, OVER_SHARE: 0.45, OVER_MIN: 300, OVER_MAX: 380, BAR_HEIGHT: 33, SHEET_STEP: 16, WORDS_FRESH_MS: 3000, SLIDE_MS: 220 });
  });

  it("beside starts exactly where the left padding, the smallest notes, the gap, the smallest sheet and the tab's room fit", () => {
    expect(BESIDE_FROM).toBe(PAD + NOTES_MIN + GAP + SHEET_MIN + TAB_ROOM);
  });
});

describe("beside or over, by the outer width alone", () => {
  it("903 is over; 904 and 905 are beside", () => {
    expect(sheetLayout(903, null).mode).toBe("over");
    expect(sheetLayout(904, null).mode).toBe("beside");
    expect(sheetLayout(905, null).mode).toBe("beside");
  });

  it("one outer width gives one mode whatever was dragged: closed, open beside and open over all ask with the same width", () => {
    for (const outer of [600, 752, 880, 903, 904, 905, 972, 1180, 1400, 1600]) {
      const modes = new Set(DRAGGED.map((d) => sheetLayout(outer, d).mode));
      expect([...modes], `outer ${outer}`).toEqual([outer >= 904 ? "beside" : "over"]);
    }
  });

  it("takes no third argument: the sheet's open state cannot reach the mode", () => {
    expect(sheetLayout.length).toBe(2);
  });
});

describe("beside", () => {
  it("at the usual window (a main area of 972): the sheet is 40% of what is left after the gap, rounded; the notes the rest", () => {
    expect(sheetLayout(972, null)).toEqual({ mode: "beside", notes: 542, sheet: 362 });
  });

  it("at the edge (904, 905) the notes keep 520 and the sheet takes what is left", () => {
    expect(sheetLayout(904, null)).toEqual({ mode: "beside", notes: 520, sheet: 316 });
    expect(sheetLayout(905, null)).toEqual({ mode: "beside", notes: 520, sheet: 317 });
  });

  it("at 1400 the default share; at 1600 the largest sheet", () => {
    expect(sheetLayout(1400, null)).toEqual({ mode: "beside", notes: 799, sheet: 533 });
    expect(sheetLayout(1600, null)).toEqual({ mode: "beside", notes: 972, sheet: 560 });
  });

  it("a dragged width is held between 300 and 560 (299 and 300, 560 and 561)", () => {
    expect(sheetLayout(1400, 299).sheet).toBe(300);
    expect(sheetLayout(1400, 300).sheet).toBe(300);
    expect(sheetLayout(1400, 560).sheet).toBe(560);
    expect(sheetLayout(1400, 561).sheet).toBe(560);
    expect(sheetLayout(1400, 120).sheet).toBe(300);
  });

  it("a dragged width that would leave the notes 519 is held so they keep 520", () => {
    expect(sheetLayout(972, 384)).toEqual({ mode: "beside", notes: 520, sheet: 384 });
    expect(sheetLayout(972, 385)).toEqual({ mode: "beside", notes: 520, sheet: 384 });
    expect(sheetLayout(972, 5000)).toEqual({ mode: "beside", notes: 520, sheet: 384 });
  });

  it("a dragged width in between is kept, rounded to a whole pixel", () => {
    expect(sheetLayout(1400, 450).sheet).toBe(450);
    expect(sheetLayout(1400, 450.6).sheet).toBe(451);
  });

  it("notes + gap + sheet is the inner width exactly, the notes never under 520, the sheet within its limits, in whole pixels", () => {
    for (let outer = 904; outer <= 1700; outer += 7) {
      for (const d of DRAGGED) {
        const { notes, sheet } = sheetLayout(outer, d);
        expect(notes + GAP + sheet, `outer ${outer}, dragged ${d}`).toBe(outer - 2 * PAD);
        expect(notes, `outer ${outer}, dragged ${d}`).toBeGreaterThanOrEqual(NOTES_MIN);
        expect(sheet).toBeGreaterThanOrEqual(SHEET_MIN);
        expect(sheet).toBeLessThanOrEqual(SHEET_MAX);
        expect([Number.isInteger(notes), Number.isInteger(sheet)]).toEqual([true, true]);
      }
    }
  });
});

describe("over", () => {
  it("at the smallest window (752): the notes keep the whole inner width; the sheet is 45% of it", () => {
    expect(sheetLayout(752, null)).toEqual({ mode: "over", notes: 688, sheet: 310 });
  });

  it("at 880 and at 903, the widest over", () => {
    expect(sheetLayout(880, null)).toEqual({ mode: "over", notes: 816, sheet: 367 });
    expect(sheetLayout(903, null)).toEqual({ mode: "over", notes: 839, sheet: 378 });
  });

  it("the over sheet is never under 300: 45% of 664 (298.8) and of 667 (300.15) give 300, of 668 (300.6) gives 301", () => {
    expect(sheetLayout(728, null).sheet).toBe(300);
    expect(sheetLayout(731, null).sheet).toBe(300);
    expect(sheetLayout(732, null).sheet).toBe(301);
  });

  it("everywhere under 904: the notes are the inner width, the sheet between 300 and 380, and a dragged width changes nothing", () => {
    for (let outer = 500; outer < 904; outer += 3) {
      for (const d of DRAGGED) {
        const l = sheetLayout(outer, d);
        expect(l.notes, `outer ${outer}`).toBe(outer - PAD - TAB_ROOM);
        expect(l.sheet >= OVER_MIN && l.sheet <= OVER_MAX, `outer ${outer}: ${l.sheet}`).toBe(true);
        expect(l.sheet).toBe(sheetLayout(outer, null).sheet);
      }
    }
  });
});

describe("the handle's limits and its value", () => {
  it("the beside sheet's limits at 972 and at 1600", () => {
    expect(sheetLimits(972)).toEqual({ min: 300, max: 384 });
    expect(sheetLimits(1600)).toEqual({ min: 300, max: 560 });
  });

  it("the notes' share in percent of what notes and sheet share: now, with the largest sheet, with the smallest", () => {
    expect(notesShare(972, 362)).toBe(60);
    expect(notesShare(972, 384)).toBe(58);
    expect(notesShare(972, 300)).toBe(67);
  });
});
