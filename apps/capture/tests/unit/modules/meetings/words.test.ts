// Every word of the Meetings screen in Norwegian too (Ruling 20; authored, not registered: index.ts ships en alone):
// each meetings.* key of en.ts has its nb text, with the same placeholders, different from the English unless it is
// the same word in both languages (listed here).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

type Table = Record<string, string | undefined>;
const EN = en as Table;
const NB = nb as Table;
const KEYS = Object.keys(en).filter((k) => k.startsWith("meetings."));
/** Written the same in both languages. */
const SAME = ["meetings.length.underMinute", "meetings.length.minutes", "meetings.whose.mine"];
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("the Meetings screen's words", () => {
  it("every meetings key has its Norwegian, different from the English unless it is the same word", () => {
    expect(KEYS.length).toBeGreaterThanOrEqual(70);
    for (const k of SAME) expect(KEYS, k).toContain(k);
    for (const k of KEYS) {
      expect(NB[k], k).toBeTruthy();
      if (SAME.includes(k)) expect(NB[k], k).toBe(EN[k]);
      else expect(NB[k], k).not.toBe(EN[k]);
    }
  });

  it("the placeholders are the same in both", () => {
    for (const k of KEYS) expect(holes(NB[k] ?? ""), k).toEqual(holes(EN[k] ?? ""));
  });

  it("Norwegian has no meetings key that English lacks, and the Person filter's words are gone from both", () => {
    expect(Object.keys(NB).filter((k) => k.startsWith("meetings.") && !(k in EN))).toEqual([]);
    expect("meetings.filters.person" in EN).toBe(false);
    expect("meetings.filters.person" in NB).toBe(false);
  });

  it("the main words", () => {
    const keys = ["meetings.title", "meetings.hits.none", "meetings.near.title", "meetings.index.rebuild", "meetings.index.indexing", "meetings.page.changed", "meetings.state.refused"];
    expect(keys.map((k) => NB[k])).toEqual([
      "Møter",
      "Ingen treff",
      "Nære treff",
      "Bygg indeksen på nytt",
      "Indekserer {done} av {total}…",
      "Denne filen er endret siden søket",
      "Arvid får ikke lese møtemappen din. På en Mac gir du lov i Systeminnstillinger > Personvern og sikkerhet > Filer og mapper ved å slå på Arvid der.",
    ]);
  });

  it("the words for meeting folders that couldn't be read: plain, no code, no system word, the log's English", () => {
    const keys = [
      "meetings.index.unreadable", "meetings.index.showWhy", "meetings.index.hideWhy", "meetings.unreadable.label",
      "meetings.unreadable.denied", "meetings.unreadable.missing", "meetings.unreadable.readError", "meetings.unreadable.open",
    ];
    expect(keys.map((k) => EN[k])).toEqual([
      "{n} couldn't be read",
      "Show why",
      "Hide why",
      "Meetings that couldn't be read",
      "Arvid isn't allowed to open this folder or a file in it.",
      "A file disappeared while Arvid was reading it.",
      "Arvid couldn't read a file in this folder.",
      "Open the folder",
    ]);
    expect(keys.map((k) => NB[k])).toEqual([
      "{n} kunne ikke leses",
      "Vis hvorfor",
      "Skjul hvorfor",
      "Møter som ikke kunne leses",
      "Arvid har ikke lov til å åpne denne mappen eller en fil i den.",
      "En fil forsvant mens Arvid leste den.",
      "Arvid klarte ikke å lese en fil i denne mappen.",
      "Åpne mappen",
    ]);
    for (const k of keys) {
      for (const s of [EN[k] ?? "", NB[k] ?? ""]) {
        expect(s, k).not.toMatch(/index|indeks|error|feil|I\/O|denied|missing|read_error|code|kode/i);
      }
    }
    // The screen's English sentence for each counted code is the one the helper writes in its log (outcomes.rs).
    const here = path.dirname(fileURLToPath(import.meta.url));
    const helper = fs.readFileSync(path.resolve(here, "../../../../index-helper/src/outcomes.rs"), "utf8");
    for (const k of ["meetings.unreadable.denied", "meetings.unreadable.missing", "meetings.unreadable.readError"]) {
      expect(helper, k).toContain(`"${EN[k]}"`);
    }
  });

  it("the picture words", () => {
    const keys = ["meetings.page.pictureOpen", "meetings.page.pictureClose", "meetings.page.pictureMissing"];
    expect(keys.map((k) => EN[k])).toEqual(["Show {name} at full size", "Close", "This picture could not be read from the meeting folder."]);
    expect(keys.map((k) => NB[k])).toEqual(["Vis {name} i full størrelse", "Lukk", "Dette bildet kunne ikke leses fra møtemappen."]);
  });
});
