// The person's own languages: which buttons they have the first time and after that, which one leaves for a new one, what
// counts as used, and what is read from a saved value of any age or shape. All of it plain steps, with no window.
import { describe, expect, it } from "vitest";
import { APP_LANGUAGES, offeredLanguages } from "@/modules/capture/lib/languages";
import { myLanguages, savedText, shownButtons, usualToAdd, withPick, withUse, type MyLanguages } from "@/modules/capture/lib/myLanguages";

const NOTHING = { langs: null, your: null, their: null };
const ALL = APP_LANGUAGES;
/** The first language that is not among the six every service takes. */
const NEW = APP_LANGUAGES[6].code;
const times = (code: string, n: number) => Array.from({ length: n }, () => code);
const mine = (buttons: string[], used: string[] = []): MyLanguages => ({ buttons, used });
const pick = (m: MyLanguages, code: string, elsewhere: Array<string | null> = [], offered = ALL) => withPick(m, code, elsewhere, offered).buttons;

describe("the first time", () => {
  it.each([
    ["Norwegian", ["nb-NO", "nb", "no"], ["no", "en"]],
    ["Norwegian, German and one more", ["nb-NO", "de-DE", NEW], ["no", "de", "en"]],
    ["English, whatever the person speaks", ["en-US", "en"], ["en"]],
    ["a language that is not on the list", ["is-IS"], ["en"]],
    ["nothing at all", [], ["en"]],
    ["English in the middle", ["de", "en-GB", "sv", "da"], ["de", "en", "sv"]],
    ["English behind three others", ["de", "sv", "da", "en"], ["de", "sv", "en"]],
    ["Austrian German, Nynorsk and Mandarin", ["de-AT", "nn_NO", "cmn-Hans"], ["de", "no", "en"]],
    ["the same language three times", ["nb", "nn", "no"], ["no", "en"]],
  ])("a computer set to %s", (_what, computer, buttons) => {
    expect(myLanguages(NOTHING, computer)).toEqual({ buttons, used: [] });
  });
});

describe("somebody who already uses Arvid", () => {
  it.each([
    ["what they speak and the other side's last", { your: "no", their: "de" }, ["nb-NO"], ["no", "de", "en"]],
    ["what today's Arvid saves when it opens", { your: "no", their: "en" }, ["nb-NO", "en-US"], ["no", "en"]],
    ["a third from the computer", { your: "da", their: "en" }, ["sv-SE"], ["da", "en", "sv"]],
    ["the same on both sides", { your: "sv", their: "sv" }, ["sv"], ["sv", "en"]],
    ["nb from an old save", { your: "nb", their: "nn" }, [], ["no", "en"]],
    ["a value that is not on the list", { your: "xx", their: "de" }, ["da"], ["de", "da", "en"]],
  ])("%s", (_what, old, computer, buttons) => {
    expect(myLanguages({ langs: null, ...old }, computer)).toEqual({ buttons, used: [] });
  });
});

describe("what is saved", () => {
  it("is the buttons in their order and the languages used, and reads back the same whatever the computer says", () => {
    const m = mine([NEW, "no", "de"], ["no", NEW]);
    expect(JSON.parse(savedText(m))).toEqual({ buttons: [NEW, "no", "de"], used: ["no", NEW] });
    expect(myLanguages({ langs: savedText(m), your: "no", their: "sv" }, ["da", "en"])).toEqual(m);
  });

  it.each(["", "{", "null", "7", '"no"', "[]", '["no","en"]', "{}", '{"buttons":"no"}', '{"buttons":[]}', '{"buttons":[1,null,{}],"used":7}', '{"buttons":["xx"]}'])(
    "a broken value is as if nothing was saved: %s", (langs) => {
      expect(myLanguages({ langs, your: "da", their: "de" }, ["nb"])).toEqual({ buttons: ["da", "de", "en"], used: [] });
    });

  it("keeps what can be read of a half-broken value", () => {
    const read = (value: unknown) => myLanguages({ langs: JSON.stringify(value), your: null, their: null }, ["sv"]);
    expect(read({ buttons: ["nb", "xx", "no", 3, "de-AT"], used: ["nn", "xx", null, "de"] })).toEqual({ buttons: ["no", "de"], used: ["no", "de"] });
    expect(read({ buttons: ["no", "da", "sv", "en", "de"] })).toEqual({ buttons: ["no", "da", "sv"], used: [] });
    expect(read({ buttons: ["no"], used: "no" })).toEqual({ buttons: ["no"], used: [] });
    expect(read({ buttons: [], used: ["da"] })).toEqual({ buttons: ["sv", "en"], used: ["da"] });
    expect(read({ buttons: ["no"], used: [...times("da", 5), ...times("sv", 30)] }).used).toEqual(times("sv", 30));
  });

  it("what they speak is always a button, also when an older Arvid changed it meanwhile", () => {
    const langs = savedText(mine(["no", "en", "de"], ["no", "en", "no", "de", "en"]));
    expect(myLanguages({ langs, your: "sv", their: null }, []).buttons).toEqual(["no", "en", "sv"]);
    expect(myLanguages({ langs: savedText(mine(["no", "en"])), your: "sv", their: null }, []).buttons).toEqual(["no", "en", "sv"]);
    expect(myLanguages({ langs, your: "xx", their: null }, []).buttons).toEqual(["no", "en", "de"]);
  });
});

describe("what counts as used", () => {
  it("both sides of a call, once when they are the same, and the older object is left as it was", () => {
    const m = mine(["no", "en"], ["da"]);
    expect(withUse(m, ["no", "en"]).used).toEqual(["da", "no", "en"]);
    expect(withUse(m, ["no", "no"]).used).toEqual(["da", "no"]);
    expect(withUse(m, ["no", "en"]).buttons).toEqual(["no", "en"]);
    expect(m.used).toEqual(["da"]);
  });

  it("the last 30 and no more", () => {
    const at29 = mine(["no"], ["da", ...times("no", 28)]);
    expect(withUse(at29, ["no"]).used).toEqual(["da", ...times("no", 29)]);
    expect(withUse(withUse(at29, ["no"]), ["no"]).used).toEqual(times("no", 30));
    expect(withUse(at29, ["en", "sv"]).used).toEqual([...times("no", 28), "en", "sv"]);
  });

  it("a use that has fallen out of the 30 no longer holds a button", () => {
    const m = mine(["da", "no", "en"], ["da", "en", ...times("no", 28)]);
    expect(pick(m, "sv"), "da and en once each, da longest ago").toEqual(["sv", "no", "en"]);
    expect(pick(withUse(mine(["en", "da", "no"], ["da", "en", ...times("no", 28)]), ["no"]), "sv"), "da has no use left").toEqual(["en", "sv", "no"]);
  });
});

describe("a language picked in Other…", () => {
  it("takes exactly the place of the one used least, and the others never move", () => {
    const used = [...times("no", 5), ...times("en", 3), "de"];
    expect(pick(mine(["no", "en", "de"], used), NEW)).toEqual(["no", "en", NEW]);
    expect(pick(mine(["de", "no", "en"], used), NEW)).toEqual([NEW, "no", "en"]);
    expect(pick(mine(["no", "de", "en"], used), NEW)).toEqual(["no", NEW, "en"]);
  });

  it("two used equally: the one used longest ago; both never used: the one furthest to the right", () => {
    expect(pick(mine(["no", "en", "de"], ["en", "de", "no", "no", "de", "en"]), NEW)).toEqual([NEW, "en", "de"]);
    expect(pick(mine(["no", "en", "de"]), NEW)).toEqual(["no", "en", NEW]);
    expect(pick(mine(["no", "en", "de"], ["de"]), NEW)).toEqual(["no", NEW, "de"]);
  });

  it("one picked by mistake and never used is the first to go, also while it is pressed in the same row", () => {
    const m = mine(["no", "en", "de"], ["no", "en", "no", "en", "no", "de"]);
    const wrong = withPick(m, "sv", ["no"], ALL);
    expect(wrong.buttons).toEqual(["no", "en", "sv"]);
    expect(pick(wrong, NEW, ["no"])).toEqual(["no", "en", NEW]);
  });

  it("one that is pressed in another row or on the other page is never taken", () => {
    const m = mine(["no", "en", "de"], [...times("no", 9), ...times("en", 5)]);
    expect(pick(m, NEW, ["de"])).toEqual(["no", NEW, "de"]);
    expect(pick(m, NEW, ["de", "en"]), "the rest are in use: the row's own goes").toEqual([NEW, "en", "de"]);
    expect(pick(m, NEW, [null, "de"])).toEqual(["no", NEW, "de"]);
  });

  it("with fewer than three it is added at the end and nothing goes", () => {
    expect(pick(mine(["en"]), "no")).toEqual(["en", "no"]);
    expect(pick(mine(["en", "no"], ["en"]), NEW)).toEqual(["en", "no", NEW]);
  });

  it("one that already has a button changes nothing", () => {
    const m = mine(["no", "en", "de"], ["no"]);
    expect(withPick(m, "de", [], ALL)).toEqual(m);
  });

  it("is not a use, and leaves the older object as it was", () => {
    const m = mine(["no", "en", "de"], ["no"]);
    expect(withPick(m, NEW, [], ALL).used).toEqual(["no"]);
    expect(m.buttons).toEqual(["no", "en", "de"]);
  });
});

describe("a service that takes fewer languages", () => {
  const SIX = offeredLanguages(["no", "da", "sv", "en", "de", "zh"]);

  it("hides a button and does not forget it", () => {
    const m = mine(["no", NEW, "en"], ["no", "en"]);
    expect(shownButtons(m, SIX, null)).toEqual(["no", "en"]);
    expect(shownButtons(m, ALL, null)).toEqual(["no", NEW, "en"]);
    expect(pick(m, "de", ["no"], SIX), "the hidden one stays, though it was never used").toEqual(["no", NEW, "de"]);
    expect(pick(m, "de", ["no", "en"], SIX), "nothing else is free").toEqual(["no", "de", "en"]);
  });

  it("a pressed language is always seen, last when it has no button", () => {
    const m = mine(["no", "en", "de"]);
    expect(shownButtons(m, ALL, "en")).toEqual(["no", "en", "de"]);
    expect(shownButtons(m, ALL, "sv")).toEqual(["no", "en", "de", "sv"]);
    expect(shownButtons(m, SIX, NEW), "never one the service can't take").toEqual(["no", "en", "de"]);
  });
});

describe("what is pressed for a new recording", () => {
  const added = mine(["en", "da"], ["en", "da"]);
  it("is what the person speaks; while nobody has said that, the language of the last recording; the first time nothing", () => {
    expect(usualToAdd(added, "nb")).toBe("no");
    expect(usualToAdd(added, null)).toBe("da");
    expect(usualToAdd(mine(["en"]), null)).toBeNull();
  });
  it("is nothing when what they speak can't be read: the last one used may be the other side's", () => {
    expect(usualToAdd(added, "xx")).toBeNull();
    expect(usualToAdd(added, "")).toBeNull();
  });
});
