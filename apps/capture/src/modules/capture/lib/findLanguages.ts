// What Other… finds: the start of a name, or of a word in it, in English, in the app's other language or in the
// language's own, with no regard for capitals, accents or spaces around.
import { everyText } from "@/shell/services";
import type { AppLanguage } from "./languages";

const MOST = 5;

/** Small letters without accents; a letter made of two is split, and its accent dropped. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/g, " ");
const isLetter = (ch: string) => /[\p{L}\p{N}]/u.test(ch);

function startsAWord(name: string, typed: string): boolean {
  for (let i = name.indexOf(typed); i !== -1; i = name.indexOf(typed, i + 1)) {
    if (i === 0 || !isLetter(name[i - 1])) return true;
  }
  return false;
}

/** At most five of `offered`, in its order. Nothing typed finds nothing. */
export function findLanguages(typed: string, offered: readonly AppLanguage[]): AppLanguage[] {
  const wanted = plain(typed);
  if (wanted === "") return [];
  return offered
    .filter((l) => [l.name, l.own, ...everyText(l.key)].some((name) => startsAWord(plain(name), wanted)))
    .slice(0, MOST);
}
