// The meeting screen's widths. One pure function answers, from the work area's outer width and the width the person
// dragged in this meeting (or none), whether the transcript sheet sits beside the notes or over them, and how wide each
// is. The paddings are inside the outer width, so one outer width always gives one mode, whatever the sheet's state.

export const NOTES_MIN = 520;
export const SHEET_MIN = 300;
export const SHEET_MAX = 560;
export const SHEET_SHARE = 0.4;
export const GAP = 20;
export const PAD = 24;
export const TAB_ROOM = 40;
export const BESIDE_FROM = 904;
export const OVER_SHARE = 0.45;
export const OVER_MIN = 300;
export const OVER_MAX = 380;
export const BAR_HEIGHT = 33;
export const SHEET_STEP = 16;
export const WORDS_FRESH_MS = 3000;
export const SLIDE_MS = 220;

export type SheetMode = "beside" | "over";
export interface SheetLayout { mode: SheetMode; notes: number; sheet: number }

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

/** What the notes and the sheet share beside: the outer width less both paddings and the gap. */
const besideShare = (outerWidth: number) => outerWidth - 2 * PAD - GAP;

/** The beside sheet's limits: never under SHEET_MIN, never over SHEET_MAX, and the notes keep NOTES_MIN. */
export function sheetLimits(outerWidth: number): { min: number; max: number } {
  return { min: SHEET_MIN, max: Math.min(SHEET_MAX, besideShare(outerWidth) - NOTES_MIN) };
}

export function sheetLayout(outerWidth: number, dragged: number | null): SheetLayout {
  if (outerWidth >= BESIDE_FROM) {
    const share = besideShare(outerWidth);
    const { min, max } = sheetLimits(outerWidth);
    const sheet = clamp(Math.round(dragged ?? SHEET_SHARE * share), min, max);
    return { mode: "beside", notes: share - sheet, sheet };
  }
  const inner = outerWidth - PAD - TAB_ROOM;
  return { mode: "over", notes: inner, sheet: clamp(Math.round(OVER_SHARE * inner), OVER_MIN, OVER_MAX) };
}

/** The handle's value: the notes' part of the beside share, in percent. */
export function notesShare(outerWidth: number, sheet: number): number {
  const share = besideShare(outerWidth);
  return Math.round(((share - sheet) / share) * 100);
}
