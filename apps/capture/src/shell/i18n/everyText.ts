// One key's text in every table that has one, English first. A screen that finds things by name needs the names of
// every language the app is written in. It is a file of its own, outside index.ts, so that a window which never
// searches does not carry the Norwegian table.
import { en, type MessageKey } from "./en";
import { nb } from "./nb";

export function everyText(key: MessageKey): string[] {
  return [en[key], nb[key]].filter((text): text is string => typeof text === "string");
}
