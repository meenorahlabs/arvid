// The one list of languages Arvid listens to: which they are, their names, how any code is read, and the list cut by what
// a service takes. LIST is the only place in the app's tests that pins the languages: one that is taken off loses its line
// here, its row in the list and its line in each text table. Every other test reads them from the list.
import { describe, expect, it, vi } from "vitest";

// Core's list ("Translate to") with one language that Arvid's own list does not have.
vi.mock("@arvid/core/lib/languages", async (original) => {
  const core = await original<typeof import("@arvid/core/lib/languages")>();
  return { ...core, LANGUAGES: [...core.LANGUAGES, { code: "xx", name: "Testish" }] };
});

import { APP_LANGUAGES, languageInEnglish, languageLabel, offeredLanguages, readLanguage } from "@/modules/capture/lib/languages";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import type { Translate } from "@/shell/services";

/** Our code, and the name in English, in Norwegian and in the language itself. */
const LIST = [
  ["no", "Norwegian", "Norsk", "Norsk"],
  ["da", "Danish", "Dansk", "Dansk"],
  ["sv", "Swedish", "Svensk", "Svenska"],
  ["en", "English", "Engelsk", "English"],
  ["de", "German", "Tysk", "Deutsch"],
  ["zh", "Chinese", "Kinesisk", "中文"],
  ["fi", "Finnish", "Finsk", "Suomi"],
  ["nl", "Dutch", "Nederlandsk", "Nederlands"],
  ["fr", "French", "Fransk", "Français"],
  ["es", "Spanish", "Spansk", "Español"],
  ["pt", "Portuguese", "Portugisisk", "Português"],
  ["it", "Italian", "Italiensk", "Italiano"],
  ["pl", "Polish", "Polsk", "Polski"],
  ["cs", "Czech", "Tsjekkisk", "Čeština"],
  ["ro", "Romanian", "Rumensk", "Română"],
  ["lt", "Lithuanian", "Litauisk", "Lietuvių"],
  ["el", "Greek", "Gresk", "Ελληνικά"],
  ["uk", "Ukrainian", "Ukrainsk", "Українська"],
  ["ru", "Russian", "Russisk", "Русский"],
  ["tr", "Turkish", "Tyrkisk", "Türkçe"],
  ["ar", "Arabic", "Arabisk", "العربية"],
  ["hi", "Hindi", "Hindi", "हिन्दी"],
  ["ja", "Japanese", "Japansk", "日本語"],
  ["ko", "Korean", "Koreansk", "한국어"],
];

const EN = ((key: string) => (en as Record<string, string>)[key]) as Translate;
const NB = ((key: string) => (nb as Record<string, string>)[key]) as Translate;

describe("the list", () => {
  it("holds these languages, in this order, each with its three names", () => {
    expect(APP_LANGUAGES.map((l) => [l.code, l.name, NB(l.key), l.own])).toEqual(LIST);
  });

  it("has its names in both text tables under one key form, the English one the same as in the list, and no name is left over", () => {
    expect(APP_LANGUAGES.map((l) => [l.key, EN(l.key)])).toEqual(APP_LANGUAGES.map((l) => [`capture.lang.${l.code}`, l.name]));
    const names = (table: object) => Object.keys(table).filter((k) => /^capture\.(add\.)?lang\./.test(k)).sort();
    const keys = APP_LANGUAGES.map((l) => l.key as string).sort();
    expect(names(en)).toEqual(keys);
    expect(names(nb)).toEqual(keys);
  });
});

describe("reading a code", () => {
  it("every language of the list: as it is, with a region or a script, in capitals, with spaces around it", () => {
    for (const { code } of APP_LANGUAGES) {
      for (const raw of [code, `${code}-XX`, `${code}_XX`, `${code}-Abcd-XX`, code.toUpperCase(), ` ${code}\n`]) expect(readLanguage(raw), raw).toBe(code);
    }
  });

  it("the two written forms of Norwegian are no, Mandarin is zh, and a region is cut off", () => {
    for (const raw of ["nb", "nn", "nb-NO", "nn_NO", "NB-no", "no-NB", "no-NO"]) expect(readLanguage(raw), raw).toBe("no");
    for (const raw of ["cmn", "cmn-CN", "cmn-Hans-CN", "zh-Hant-TW"]) expect(readLanguage(raw), raw).toBe("zh");
    expect([readLanguage("de-AT"), readLanguage("en-US")]).toEqual(["de", "en"]);
  });

  it("reads nothing else: another language, a name, a broken saved value or something that is not a text", () => {
    const nothing = ["", " ", "-", "_", "-no", "is", "is-IS", "n", "nob", "noo", "norwegian", "Norsk", "auto", "multi", "0", "1", "null", "undefined",
      "constructor", "toString", "__proto__", "[object Object]", null, undefined, 0, 7, true, {}, [], ["no"], { code: "no" }];
    for (const raw of nothing) expect(readLanguage(raw), JSON.stringify(raw)).toBeNull();
  });
});

describe("what is offered", () => {
  const codes = (taken: readonly string[] | null) => offeredLanguages(taken).map((l) => l.code);

  it("the whole list when there is nothing to cut by", () => {
    expect(offeredLanguages(null)).toEqual(APP_LANGUAGES);
  });

  it("else what both the list and the service have, in the list's order", () => {
    const some = APP_LANGUAGES.filter((_, i) => i % 3 === 0).map((l) => l.code);
    expect(codes([...some].reverse())).toEqual(some);
    expect(codes(["xx", "nb-NO", ...some, some[0]])).toEqual(some);
    expect(codes([])).toEqual([]);
  });
});

describe("a language's name", () => {
  it("on the screen it is in the app's language, also for an older code", () => {
    for (const l of APP_LANGUAGES) expect([languageLabel(l.code, EN), languageLabel(l.code, NB)]).toEqual([EN(l.key), NB(l.key)]);
    expect([languageLabel("nb", EN), languageLabel("de-AT", NB)]).toEqual(["Norwegian", "Tysk"]);
  });

  it("for a model it is in English, and nothing when Arvid does not know the language", () => {
    for (const l of APP_LANGUAGES) expect(languageInEnglish(l.code)).toBe(l.name);
    expect([languageInEnglish("nn-NO"), languageInEnglish("is"), languageInEnglish("")]).toEqual(["Norwegian", null, null]);
  });

  it("a language of core's own list keeps its name when Arvid's list does not have it; any other is shown as its code", () => {
    expect([languageLabel("xx", EN), languageLabel("xx", NB), languageInEnglish("xx")]).toEqual(["Testish", "Testish", "Testish"]);
    expect([languageLabel("is", EN), languageLabel("is", NB)]).toEqual(["is", "is"]);
  });
});
