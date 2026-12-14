// The languages a person uses, held for the window's life. It reads the saved choices once, when the app opens, writes
// nothing then, and is the only place that reads or writes them: a press saves, a meeting that went live counts.
import { useCallback, useMemo, useRef, useState } from "react";
import { offeredLanguages, readLanguage } from "../lib/languages";
import { LANGS_KEY, myLanguages, savedText, usualToAdd, withPick, withUse, type MyLanguages, type SavedLanguages } from "../lib/myLanguages";
import type { AppLanguage } from "../lib/languages";

const YOUR_KEY = "arvid-capture.yourLang";
const THEIR_KEY = "arvid-capture.theirLang";
const OLD_KEY = "arvid-capture.myLang";

/** Which row a pick is for: the two of the box, or the Add page's. */
export type LanguageRow = "your" | "their" | "added";

// Storage can refuse a read or a write; a failed read is nothing saved, and a failed write never stops a press.
const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, text: string) => { try { localStorage.setItem(key, text); } catch { /* the choice still holds for this run */ } };

function readSaved(): SavedLanguages {
  return { langs: read(LANGS_KEY), your: read(YOUR_KEY) ?? read(OLD_KEY), their: read(THEIR_KEY) };
}

export interface MyLanguagesApi {
  mine: MyLanguages;
  /** What Other… may find: the list cut by what the service takes. */
  offered: readonly AppLanguage[];
  /** What the person speaks and what the other side spoke last, as chosen, not cut by the service. */
  yourLang: string | null;
  theirLang: string | null;
  /** What is pressed for a new recording, or `null`. */
  usual: string | null;
  /** A press or a pick in a row; `elsewhere` is what is pressed in the other rows and on the other page. */
  choose: (row: LanguageRow, code: string, elsewhere: ReadonlyArray<string | null>, offered: readonly AppLanguage[]) => void;
  /** A meeting that went live or a recording that was added used these. */
  used: (codes: readonly string[]) => void;
}

/** `taken` is the codes the service takes, or `null` for the whole list. */
export function useMyLanguages(taken: readonly string[] | null): MyLanguagesApi {
  const [first] = useState(() => {
    const saved = readSaved();
    return { mine: myLanguages(saved, navigator.languages ?? []), your: saved.your, their: saved.their };
  });
  const [mine, setMine] = useState(first.mine);
  const [your, setYour] = useState(first.your);
  const [their, setTheir] = useState(first.their);
  const latest = useRef(mine);

  // The service's answer is a new array each time; the list stays the same array while its codes do.
  const key = taken === null ? null : taken.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const offered = useMemo(() => offeredLanguages(taken), [key]);

  const keep = useCallback((next: MyLanguages) => {
    latest.current = next;
    setMine(next);
    write(LANGS_KEY, savedText(next));
  }, []);

  const choose = useCallback<MyLanguagesApi["choose"]>((row, code, elsewhere, shown) => {
    keep(withPick(latest.current, code, elsewhere, shown));
    if (row === "your") { setYour(code); write(YOUR_KEY, code); }
    if (row === "their") { setTheir(code); write(THEIR_KEY, code); }
  }, [keep]);

  const used = useCallback((codes: readonly string[]) => keep(withUse(latest.current, codes)), [keep]);

  return { mine, offered, yourLang: readLanguage(your), theirLang: readLanguage(their), usual: usualToAdd(mine, your), choose, used };
}
