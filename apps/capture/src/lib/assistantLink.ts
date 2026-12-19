// What "Open in…" shares between the panel and main: the three assistants' keys and labels, the panel's event name,
// the strict readers of Rust's answer and the panel's request, and the first message an assistant gets. The message
// is built from the meeting's title and start only, in Arvid's language, in two forms: with the title first, or
// without one, named instead by its weekday, day, month and start.
import { PLUGIN } from "@/components/blocks/plugin-page";
import type { Locale, Translate } from "@/shell/services";

export const ASSISTANT_KEYS = ["claude", "cowork", "codex"] as const;
export type AssistantKey = (typeof ASSISTANT_KEYS)[number];

export const ASSISTANT_LABELS: Record<AssistantKey, string> = {
  claude: "Claude",
  cowork: "Cowork",
  codex: "Codex",
};

/** Where main remembers the assistant the person picked last (the window's own storage). */
export const OPEN_IN_STORE_KEY = "arvid-capture.openIn";

/** The remembered choice counts only while it is a known key and this meeting offers it. */
export function chosenOf(stored: unknown, offered: readonly AssistantKey[]): AssistantKey | null {
  return isAssistantKey(stored) && offered.includes(stored) ? stored : null;
}

export const OPEN_IN_ASSISTANT_EVENT = "panel:open-in-assistant";

/** The most code points of a title the message carries. */
export const TITLE_MAX = 120;

export function isAssistantKey(v: unknown): v is AssistantKey {
  return typeof v === "string" && (ASSISTANT_KEYS as readonly string[]).includes(v);
}

/** Rust's answer: the known keys it holds, each once, in the table's order; anything but an array is no list. */
export function readAssistants(answer: unknown): AssistantKey[] {
  if (!Array.isArray(answer)) return [];
  return ASSISTANT_KEYS.filter((k) => answer.includes(k));
}

/** The panel's request: a plain object whose `app` is a known key; every other field is ignored. */
export function decodeOpenInAssistant(payload: unknown): AssistantKey | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const app = (payload as { app?: unknown }).app;
  return isAssistantKey(app) ? app : null;
}

// Control characters and the line and paragraph separators, written as escapes in a string so the source holds
// no invisible character.
const SEPARATORS = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+", "g");

/** A title that may come from someone else's invite: control characters and the line and paragraph separators
 *  become one space, the quote marks the message puts around it are removed, the ends are trimmed, and a title over
 *  TITLE_MAX code points is cut after that many with "…", never inside a code point. */
export function cleanTitle(title: string): string {
  const clean = title.replace(SEPARATORS, " ").replace(/["«»]/g, "").trim();
  const points = Array.from(clean);
  return points.length > TITLE_MAX ? `${points.slice(0, TITLE_MAX).join("")}…` : clean;
}

/** The computer's own hours and minutes, two digits each. */
export function startTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The computer's own weekday, day and month, in the UI language. */
export function startDate(d: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "nb" ? "nb-NO" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(d);
}

/** The day of a finished meeting: `startDate`, and the year after it when it is not the computer's current year. */
export function meetingDate(d: Date, locale: Locale, now: Date): string {
  const day = startDate(d, locale);
  return d.getFullYear() === now.getFullYear() ? day : `${day} ${d.getFullYear()}`;
}

export type MessageLanguage = { t: Translate; locale: Locale };

/** The first message for a finished meeting, from its page: `shown` is the name the Meetings screen shows. */
export function afterMessage(lang: MessageLanguage, shown: string, startedAt: Date, now: Date): string {
  const clean = cleanTitle(shown);
  const date = meetingDate(startedAt, lang.locale, now);
  const time = startTime(startedAt);
  if (clean === "" || clean === "capture") {
    return lang.t("capture.assistant.afterNoTitle", { date, time, plugin: PLUGIN.name });
  }
  return lang.t("capture.assistant.after", { title: clean, date, time, plugin: PLUGIN.name });
}

export function firstMessage(lang: MessageLanguage, title: string, startedAt: Date): string {
  const clean = cleanTitle(title);
  const time = startTime(startedAt);
  if (clean === "") {
    return lang.t("capture.assistant.messageNoTitle", { date: startDate(startedAt, lang.locale), time, plugin: PLUGIN.name });
  }
  return lang.t("capture.assistant.message", { title: clean, time, plugin: PLUGIN.name });
}
