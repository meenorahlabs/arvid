// Shell i18n. One locale ships (`en`, plan D2); a typed record plus `Intl`
// for dates is the whole need — no library. Deliberately NO Tauri import
// anywhere under src/shell/i18n (i18n.test.ts scans for it): the panel webview
// reaches `makeT` too (P3b, via the re-export in ../services.tsx), under its
// own import guard (tests/unit/shell/panel-imports.test.ts), and its
// capability is events-only — a Tauri call from here would fail silently.
import { en, type MessageKey } from "./en";

export type { MessageKey };

export const LOCALES = ["en", "nb"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

/** localStorage key. New shell keys use `arvid.<name>` (§5.2). */
export const LOCALE_STORAGE_KEY = "arvid.locale";

type Messages = Readonly<Record<MessageKey, string>>;

// The shipped tables: `en` alone. nb.ts exists and is deliberately NOT here —
// the locale comes from `navigator.language` with no opt-in and no picker, so
// a partial `nb` would give every Norwegian-system user an English app with
// scattered Norwegian (nb.ts's header says when to register it). A missing
// table — or a missing key in a present table — falls back to `en` per key,
// so a half-translated locale never shows a raw key.
const MESSAGES: Partial<Record<Locale, Partial<Messages>>> = { en };

export type TParams = Record<string, string | number>;
export type Translate = (key: MessageKey, params?: TParams) => string;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** Plan D8: `nb-*` / `nn-*` / `no` → `nb`; `en-*` → `en`; anything else → `en`. */
export function detectLocale(tag: string | null | undefined): Locale {
  const language = (tag ?? "").trim().toLowerCase().split(/[-_]/)[0];
  if (language === "nb" || language === "nn" || language === "no") return "nb";
  return DEFAULT_LOCALE;
}

/** The persisted choice, or null when none (or when storage is unavailable —
 *  a thumbnail capture, a private window — or holds garbage). */
export function readStoredLocale(): Locale | null {
  try {
    const value = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY);
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

export function persistLocale(locale: Locale): void {
  try {
    globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Best-effort: a locale that does not persist is still the locale.
  }
}

/** The persisted choice first, else the OS/browser language via
 *  `navigator.language` (WKWebView reports the system language; no Tauri
 *  plugin needed — plan D8). */
export function resolveInitialLocale(): Locale {
  return readStoredLocale() ?? detectLocale(globalThis.navigator?.language);
}

export function translate(locale: Locale, key: MessageKey, params?: TParams): string {
  const template = MESSAGES[locale]?.[key] ?? en[key] ?? key;
  return params ? interpolate(template, params) : template;
}

/** `{name}` placeholders; an unknown placeholder is left as written so a
 *  mismatch is visible rather than silently blank. */
function interpolate(template: string, params: TParams): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

export function makeT(locale: Locale): Translate {
  return (key, params) => translate(locale, key, params);
}
