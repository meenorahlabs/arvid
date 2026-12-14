// src/lib/languages.ts
// Curated language list for the per-event config UI. Codes are forwarded to the
// meeting server, which uses source_lang as the STT (gpt-4o-
// transcribe) language hint and maps codes onward to the active translator.
//
// IMPORTANT — use the SERVER's canonical codes, NOT a vendor's. Norwegian is
// "no" (ISO 639-1 macrolanguage); the server maps "no" -> DeepL "NB" itself.
// Sending a vendor code the server doesn't recognise makes _resolve_source_lang
// silently fall back to Danish — see the meeting server's event_validators.py
// (_VALID_SOURCE_LANGS). This bit Norwegian once (we were sending "nb").
//
// The full list populates the TARGET chips. SOURCE is a strict subset
// (SOURCE_LANGUAGES) — the server only accepts a few source languages today,
// and offering more would silently downgrade them to Danish.

export interface Language {
  code: string;
  name: string;
}

// Display order is load-bearing: every chooser renders in this order (the
// translate-to chips map LANGUAGES, the source chips filter it, SOURCE_LANGUAGES
// is derived from it). Primary languages (English + the Nordics) come first so
// they're one click away; the rest follow. Codes/names are unchanged — order
// only. Membership, not order, is what languages.test.ts pins.
export const LANGUAGES: readonly Language[] = [
  { code: "en", name: "English" },
  { code: "no", name: "Norwegian" },
  { code: "da", name: "Danish" },
  { code: "sv", name: "Swedish" },
  { code: "de", name: "German" },
  { code: "es", name: "Spanish" },
  { code: "fr", name: "French" },
  { code: "it", name: "Italian" },
  { code: "nl", name: "Dutch" },
  { code: "pl", name: "Polish" },
  { code: "zh", name: "Chinese" },
];

/** Default source language when none/unknown — matches the server's
 *  app_config.SOURCE_LANGUAGE fallback. */
export const DEFAULT_SOURCE_LANG = "da";

/** Broadcaster-scope source set — intentionally Nordic-only. This is NOT the
 *  full server-accepted set: the meeting server's `_VALID_SOURCE_LANGS` also
 *  accepts de/pl/zh (via the inline `_` recognizer), which Arvid (apps/capture) offers
 *  through its own local SOURCE_LANGS. Do NOT "resync" this to the server set —
 *  it scopes the broadcaster picker and is pinned by languages.test.ts. */
export const SOURCE_LANGUAGE_CODES = ["no", "da", "sv", "en"] as const;

/** The subset of LANGUAGES eligible as a source (spoken) language. Targets use
 *  the full LANGUAGES list. */
export const SOURCE_LANGUAGES: readonly Language[] = LANGUAGES.filter((l) =>
  (SOURCE_LANGUAGE_CODES as readonly string[]).includes(l.code),
);

/** Normalise a (possibly legacy or invalid) source-language code to one the
 *  server accepts. Migrates the legacy DeepL code "nb" -> "no"; anything not in
 *  SOURCE_LANGUAGE_CODES falls back to DEFAULT_SOURCE_LANG so a stale/persisted
 *  value can never silently downgrade a broadcast to Danish. */
export function normalizeSourceLang(code: string | undefined | null): string {
  const c = (code ?? "").trim().toLowerCase();
  const migrated = c === "nb" ? "no" : c;
  return (SOURCE_LANGUAGE_CODES as readonly string[]).includes(migrated)
    ? migrated
    : DEFAULT_SOURCE_LANG;
}
