// The language name the AI prompts are written with ("Norwegian"), from the
// meeting's language code ("no", or a tagged one such as "no-NB"). It is the
// app's list, then core's; a language neither knows reads as English, the
// prompts' own default.
import { languageInEnglish } from "../../lib/languages";

export function langName(code: string): string {
  return languageInEnglish(code) ?? "English";
}
