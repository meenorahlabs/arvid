// The languages Arvid listens to, in one list, and the one way any code for a language is read. The names on the screen
// are in the two text tables under `capture.lang.<code>`; what a service takes is cut from this list, never added to it.
import { LANGUAGES } from "@arvid/core/lib/languages";
import type { MessageKey, Translate } from "@/shell/services";

export interface AppLanguage {
  /** Our code: two small letters. */
  code: string;
  /** The English name, which is also what a model is asked for. */
  name: string;
  /** The language's own name. */
  own: string;
  /** The name in the text tables. */
  key: MessageKey;
}

/** The six first, then the rest. One row is one line. */
export const APP_LANGUAGES: readonly AppLanguage[] = [
  { code: "no", name: "Norwegian", own: "Norsk", key: "capture.lang.no" },
  { code: "da", name: "Danish", own: "Dansk", key: "capture.lang.da" },
  { code: "sv", name: "Swedish", own: "Svenska", key: "capture.lang.sv" },
  { code: "en", name: "English", own: "English", key: "capture.lang.en" },
  { code: "de", name: "German", own: "Deutsch", key: "capture.lang.de" },
  { code: "zh", name: "Chinese", own: "中文", key: "capture.lang.zh" },
  { code: "fi", name: "Finnish", own: "Suomi", key: "capture.lang.fi" },
  { code: "nl", name: "Dutch", own: "Nederlands", key: "capture.lang.nl" },
  { code: "fr", name: "French", own: "Français", key: "capture.lang.fr" },
  { code: "es", name: "Spanish", own: "Español", key: "capture.lang.es" },
  { code: "pt", name: "Portuguese", own: "Português", key: "capture.lang.pt" },
  { code: "it", name: "Italian", own: "Italiano", key: "capture.lang.it" },
  { code: "pl", name: "Polish", own: "Polski", key: "capture.lang.pl" },
  { code: "cs", name: "Czech", own: "Čeština", key: "capture.lang.cs" },
  { code: "ro", name: "Romanian", own: "Română", key: "capture.lang.ro" },
  { code: "lt", name: "Lithuanian", own: "Lietuvių", key: "capture.lang.lt" },
  { code: "el", name: "Greek", own: "Ελληνικά", key: "capture.lang.el" },
  { code: "uk", name: "Ukrainian", own: "Українська", key: "capture.lang.uk" },
  { code: "ru", name: "Russian", own: "Русский", key: "capture.lang.ru" },
  { code: "tr", name: "Turkish", own: "Türkçe", key: "capture.lang.tr" },
  { code: "ar", name: "Arabic", own: "العربية", key: "capture.lang.ar" },
  { code: "hi", name: "Hindi", own: "हिन्दी", key: "capture.lang.hi" },
  { code: "ja", name: "Japanese", own: "日本語", key: "capture.lang.ja" },
  { code: "ko", name: "Korean", own: "한국어", key: "capture.lang.ko" },
];

/** Other codes for a language on the list. */
const SAME: ReadonlyMap<string, string> = new Map([["nb", "no"], ["nn", "no"], ["cmn", "zh"]]);

/** Any code as ours (`nb-NO`, `ZH_Hant`, ` en `), or `null` when it is not on the list or not a text. */
export function readLanguage(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const head = raw.trim().toLowerCase().split(/[-_]/)[0];
  const code = SAME.get(head) ?? head;
  return APP_LANGUAGES.find((l) => l.code === code)?.code ?? null;
}

/** The list cut by the codes a service takes, in the list's order; `null` is the whole list. */
export function offeredLanguages(taken: readonly string[] | null): readonly AppLanguage[] {
  if (taken === null) return APP_LANGUAGES;
  const set = new Set(taken);
  return APP_LANGUAGES.filter((l) => set.has(l.code));
}

function row(code: string): AppLanguage | undefined {
  const own = readLanguage(code);
  return APP_LANGUAGES.find((l) => l.code === own);
}

function coreName(code: string): string | undefined {
  return LANGUAGES.find((l) => l.code === code)?.name;
}

/** A language's name for the screen, in the app's language. */
export function languageLabel(code: string, t: Translate): string {
  const found = row(code);
  return found ? t(found.key) : (coreName(code) ?? code);
}

/** A language's English name, for what is asked of a model; `null` when Arvid does not know it. */
export function languageInEnglish(code: string): string | null {
  return row(code)?.name ?? coreName(code) ?? null;
}
