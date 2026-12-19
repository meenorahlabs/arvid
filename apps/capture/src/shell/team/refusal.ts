// Rust answers a few fixed refusals in English. The part shows each in the person's language by finding the
// `shell.team.refused*` key whose English text is that sentence; any other sentence shows as Rust gave it.
import { en } from "../i18n/en";
import type { MessageKey, Translate } from "../i18n";

export function refusalText(t: Translate, sentence: string): string {
  const key = (Object.keys(en) as MessageKey[]).find((k) => k.startsWith("shell.team.refused") && en[k] === sentence);
  return key ? t(key) : sentence;
}

export function sentenceOf(e: unknown): string {
  return String(e instanceof Error ? e.message : e);
}
