// The languages a person uses: the buttons they have, the languages they used last, and which button makes room for a
// new one. Plain steps over saved texts, with no window; the hook that holds them is the only place that reads or writes.
import { APP_LANGUAGES, readLanguage, type AppLanguage } from "@/modules/capture/lib/languages";

export interface MyLanguages {
  /** Our codes, at most three, in their order. */
  buttons: string[];
  /** Our codes, at most 30, the oldest first. */
  used: string[];
}

/** The saved buttons and uses, as one text (see `savedText`). */
export const LANGS_KEY = "arvid-capture.langs";

const MOST_BUTTONS = 3;
const MOST_USED = 30;

/** The saved texts as they stand, `null` for none. `your` is `yourLang`, or `myLang` where that key is not there. */
export interface SavedLanguages {
  langs: string | null;
  your: string | null;
  their: string | null;
}

/** Our codes for a list of anything, each once; what is not on the list is left out. */
function readEach(raw: unknown): string[] {
  const codes = Array.isArray(raw) ? raw.map(readLanguage) : [];
  return codes.filter((code, i): code is string => code !== null && codes.indexOf(code) === i);
}

/** What `langs` holds, as far as it can be read; `null` when it is not an object of ours. */
function readSaved(text: string | null): MyLanguages | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { buttons, used } = value as { buttons?: unknown; used?: unknown };
  const usedCodes = Array.isArray(used) ? used.map(readLanguage).filter((code): code is string => code !== null) : [];
  return { buttons: readEach(buttons).slice(0, MOST_BUTTONS), used: usedCodes.slice(-MOST_USED) };
}

/** The first time: what they speak, what the other side spoke last, then the computer's, with English always there. */
function firstButtons(saved: SavedLanguages, computer: readonly string[]): string[] {
  const first = readEach([saved.your, saved.their, ...computer]).slice(0, MOST_BUTTONS);
  if (first.includes("en")) return first;
  if (first.length < MOST_BUTTONS) return [...first, "en"];
  return [...first.slice(0, -1), "en"];
}

/** The person's languages from what is saved, whatever its age or shape. `computer` is `navigator.languages`. */
export function myLanguages(saved: SavedLanguages, computer: readonly string[]): MyLanguages {
  const read = readSaved(saved.langs);
  if (read === null || read.buttons.length === 0) {
    return { buttons: firstButtons(saved, computer), used: read?.used ?? [] };
  }
  const your = readLanguage(saved.your);
  return your === null ? read : withPick(read, your, [], APP_LANGUAGES);
}

export function savedText(mine: MyLanguages): string {
  return JSON.stringify({ buttons: mine.buttons, used: mine.used });
}

/** The languages of a call, a room or a recording that has been used; the last 30 are kept. */
export function withUse(mine: MyLanguages, codes: readonly string[]): MyLanguages {
  const added = readEach(codes);
  return { buttons: [...mine.buttons], used: [...mine.used, ...added].slice(-MOST_USED) };
}

/**
 * A language picked in Other…. `elsewhere` is what is pressed in the other rows and on the other page (`null` for
 * nothing). With three buttons, the one that goes is the one not pressed elsewhere that has the fewest uses, then the
 * one used longest ago, then the one furthest to the right; a button the service does not take goes only when no other
 * is free.
 */
export function withPick(mine: MyLanguages, code: string, elsewhere: ReadonlyArray<string | null>, offered: readonly AppLanguage[]): MyLanguages {
  const picked = readLanguage(code);
  if (picked === null || mine.buttons.includes(picked)) return mine;
  if (mine.buttons.length < MOST_BUTTONS) return { buttons: [...mine.buttons, picked], used: mine.used };

  const pressed = new Set(elsewhere.map(readLanguage));
  const taken = new Set(offered.map((l) => l.code));
  const rank = (button: string, place: number) => [
    pressed.has(button) ? 1 : 0,
    taken.has(button) ? 0 : 1,
    mine.used.filter((u) => u === button).length,
    mine.used.lastIndexOf(button),
    -place,
  ];
  const goes = mine.buttons
    .map((button, place) => ({ place, rank: rank(button, place) }))
    .reduce((best, next) => (before(next.rank, best.rank) ? next : best)).place;
  return { buttons: mine.buttons.map((button, place) => (place === goes ? picked : button)), used: mine.used };
}

function before(a: number[], b: number[]): boolean {
  const at = a.findIndex((n, i) => n !== b[i]);
  return at !== -1 && a[at] < b[at];
}

/** The buttons the service takes; a pressed language without a button comes last, so nobody has one pressed they can't see. */
export function shownButtons(mine: MyLanguages, offered: readonly AppLanguage[], pressed: string | null): string[] {
  const taken = new Set(offered.map((l) => l.code));
  const shown = mine.buttons.filter((code) => taken.has(code));
  const also = readLanguage(pressed);
  return also !== null && taken.has(also) && !shown.includes(also) ? [...shown, also] : shown;
}

/** What is pressed for a new recording; `your` is the saved text of what they speak. */
export function usualToAdd(mine: MyLanguages, your: string | null): string | null {
  if (your === null) return mine.used[mine.used.length - 1] ?? null;
  return readLanguage(your);
}
