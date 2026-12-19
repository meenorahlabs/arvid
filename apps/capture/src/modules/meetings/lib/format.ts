// Dates, lengths, language names and kind words for the Meetings screen. Dates and names go through `Intl` in the
// app's language; lengths and kinds go through the `meetings.*` keys.
import type { Locale, MessageKey, Translate } from "@/shell/services";
import type { Hit, Kind, MeetingFile } from "./types";
import { pictureNumber } from "@/lib/pictureNumber";

const tag = (locale: Locale) => (locale === "nb" ? "nb-NO" : "en-GB");

const pad = (n: number): string => String(n).padStart(2, "0");

/** The computer's local date and time as `YYYY-MM-DD HH:MM`, 24-hour. */
export function indexTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `HH:MM` when `ms` is on `now`'s local day, else `indexTime(ms)`. */
export function updatedTime(ms: number, now: number): string {
  const d = new Date(ms);
  const n = new Date(now);
  const today = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return today ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : indexTime(ms);
}

export function formatDate(ms: number, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(tag(locale), {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone,
  }).format(ms);
}

// "capture" is a meeting's title from two origins: Arvid's older versions wrote it as the default `name`, and a meeting
// without a name gets it from its folder, `capture_<date>_<time>`; either way the topic says more.
export function shownName(m: { title: string; topic: string | null }): string {
  return m.title === "capture" && m.topic ? m.topic : m.title;
}

export function formatLength(seconds: number | null, t: Translate): string {
  if (seconds === null) return "—";
  const total = Math.round(seconds / 60);
  if (total === 0) return t("meetings.length.underMinute");
  if (total < 60) return t("meetings.length.minutes", { n: total });
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? t("meetings.length.hours", { h }) : t("meetings.length.hoursMinutes", { h, m });
}

export function languageName(code: string, locale: Locale): string {
  try {
    return new Intl.DisplayNames([tag(locale)], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const KIND_KEYS: Record<Kind, MessageKey> = {
  live: "meetings.kind.live",
  upload: "meetings.kind.upload",
  link: "meetings.kind.link",
};
/** An uploaded recording has its own name where recordings can be added. */
export function kindKey(kind: Kind, sounds = false): MessageKey {
  return sounds && kind === "upload" ? "meetings.kind.sound" : KIND_KEYS[kind];
}

/** A whole number written the language's own way: 1,240 or 1 240. */
export function formatNumber(n: number, locale: Locale): string {
  return new Intl.NumberFormat(tag(locale)).format(n);
}

const FILE_KEYS: Record<"transcript" | "notes" | "assistant", MessageKey> = {
  transcript: "meetings.file.transcript",
  notes: "meetings.file.notes",
  assistant: "meetings.file.assistant",
};

/** What a hit says before its snippet: the file in words, the time and the line or lines; never a file name. */
export function hitLabel(hit: Hit, t: Translate, locale: Locale): string {
  const withLang = (key: MessageKey) => (hit.lang ? `${t(key)} · ${languageName(hit.lang, locale)}` : t(key));
  const lines = hit.line_start === hit.line_end
    ? t("meetings.hit.line", { n: hit.line_start })
    : t("meetings.hit.lines", { from: hit.line_start, to: hit.line_end });
  const place = (name: string) => [name, hit.at, lines].filter((p) => p !== null && p !== "").join(", ");
  switch (hit.source) {
    case "title": return t("meetings.file.title");
    case "transcript":
    case "notes":
    case "assistant": return place(t(FILE_KEYS[hit.source]));
    case "translation": return place(withLang("meetings.file.translation"));
    case "summary": return withLang("meetings.file.summary");
    case "visual":
      if (hit.photo) return photoWord(t(hit.visual_kind === "screenshot" ? "meetings.file.screenshot" : "meetings.file.photo"), hit.photo);
      return [t("meetings.file.images"), lines].join(", ");
  }
}

/** A picture in words, "Photo 3" or "Screenshot 3", from the number in its file name; the word alone when there is none. */
export function photoWord(word: string, file: string | null): string {
  const n = pictureNumber(file);
  return n === null ? word : `${word} ${n}`;
}

/** A file's name in words for the meeting page: never the file's own name. */
export function sectionLabel(file: MeetingFile, t: Translate, locale: Locale): string {
  const named = (key: MessageKey) => (file.lang ? `${t(key)} · ${languageName(file.lang, locale)}` : t(key));
  switch (file.source) {
    case "summary": return named("meetings.file.summary");
    case "transcript": return t("meetings.file.transcript");
    case "notes": return t("meetings.file.notes");
    case "assistant": return t("meetings.file.assistant");
    case "visual": return t("meetings.file.images");
    case "translation": return named("meetings.file.translation");
  }
}

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

/** A size in steps of 1000: "512 byte", "41 kB", "4.8 MB" ("4,8 MB" in Norwegian). */
export function formatBytes(bytes: number, locale: Locale): string {
  let value = bytes;
  let step = 0;
  while (value >= 1000 && step < BYTE_UNITS.length - 1) {
    value /= 1000;
    step += 1;
  }
  return new Intl.NumberFormat(tag(locale), { style: "unit", unit: BYTE_UNITS[step], unitDisplay: "short", maximumFractionDigits: 1 }).format(value);
}
