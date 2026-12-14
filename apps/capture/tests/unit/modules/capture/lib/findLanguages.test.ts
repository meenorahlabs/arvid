// What Other… finds: the start of a word in the English name, the Norwegian name or the language's own, without accents.
import { describe, expect, it } from "vitest";
import { findLanguages } from "@/modules/capture/lib/findLanguages";
import { APP_LANGUAGES, offeredLanguages, type AppLanguage } from "@/modules/capture/lib/languages";
import { nb } from "@/shell/i18n/nb";

const codes = (typed: string, offered: readonly AppLanguage[] = APP_LANGUAGES) => findLanguages(typed, offered).map((l) => l.code);
const namesOf = (l: AppLanguage) => [l.name, nb[l.key]!, l.own];
const bare = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "");

describe("findLanguages", () => {
  it("finds every language of the list by its English, Norwegian and own name, whole or the first three letters", () => {
    for (const l of APP_LANGUAGES) for (const name of namesOf(l)) {
      expect(codes(name), name).toEqual([l.code]);
      expect(codes(`  ${name.toUpperCase()} `), name).toEqual([l.code]);
      expect(codes(bare(name)), `${name} without accents`).toEqual([l.code]);
      expect(codes([...name].slice(0, 3).join("")), `the start of ${name}`).toContain(l.code);
    }
  });

  it("finds accents typed where the name has none, and letters that are made of two", () => {
    expect(codes("dänish")).toEqual(["da"]);
    expect(codes("svénska")).toEqual(["sv"]);
  });

  it("looks at the start of every word, never inside one", () => {
    const two: AppLanguage = { ...APP_LANGUAGES[0], code: "two", name: "Upper Sorbian", own: "Hornja serbšćina" };
    expect(codes("sorb", [two])).toEqual(["two"]);
    expect(codes("upper s", [two])).toEqual(["two"]);
    expect(codes("serbsc", [two])).toEqual(["two"]);
    expect(codes("orbian", [two])).toEqual([]);
    expect(codes("wegian")).toEqual([]);
  });

  it("gives at most five, in the list's order, and nothing before a letter is typed", () => {
    const many = Array.from({ length: 7 }, (_, i): AppLanguage => ({ ...APP_LANGUAGES[0], code: `c${i}`, name: `Same ${i}` }));
    expect(codes("same", many)).toEqual(["c0", "c1", "c2", "c3", "c4"]);
    expect(codes("same", many.slice(0, 5))).toHaveLength(5);
    for (const empty of ["", "   ", "́"]) expect(codes(empty)).toEqual([]);
  });

  it("finds only what the service takes, and nothing for a language Arvid doesn't have", () => {
    const l = APP_LANGUAGES[6];
    expect(codes(l.name, offeredLanguages(["no", "en"]))).toEqual([]);
    expect(codes("Norw", offeredLanguages(["no", "en"]))).toEqual(["no"]);
    expect(codes("klingon")).toEqual([]);
    expect(codes("(")).toEqual([]);
  });
});
