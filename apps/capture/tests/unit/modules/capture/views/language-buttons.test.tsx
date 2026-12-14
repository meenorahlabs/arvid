// @vitest-environment jsdom
// The row of languages both pages use: the buttons, Other… with its field, the keyboard, and what a screen reader is told.
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { APP_LANGUAGES, offeredLanguages } from "@/modules/capture/lib/languages";
import { LanguageButtons } from "@/modules/capture/views/language-buttons";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { NB } from "../../../../helpers/addFakes";
import { pressKey } from "../../../../helpers/keys";
import { findLang, hits, langButtons, langField, other, pressLang, pressed, typeLang } from "../../../../helpers/languages";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";

const NEW = APP_LANGUAGES[6];
const SIX = ["no", "da", "sv", "en", "de", "zh"];
const status = () => screen.getByRole("status").textContent;
const cursor = () => document.activeElement?.textContent;

/** One or two rows with the same three buttons; a language without a button gets the last place. */
function mount({ rows = ["They speak"], value = null as string | null, norwegian = false } = {}) {
  const chosen: string[] = [];
  let offer: (codes: string[] | null) => void = () => {};
  function Rows() {
    const [buttons, setButtons] = useState(["no", "en", "de"]);
    const [values, setValues] = useState<Record<string, string | null>>({});
    const [taken, setTaken] = useState<string[] | null>(null);
    offer = setTaken;
    return rows.map((name) => (
      <LanguageButtons key={name} label={name} value={values[name] ?? value} buttons={buttons} offered={offeredLanguages(taken)}
        onChange={(code) => { chosen.push(code); setValues((v) => ({ ...v, [name]: code })); if (!buttons.includes(code)) setButtons([...buttons.slice(0, 2), code]); }} />
    ));
  }
  renderInShell(<Rows />, norwegian ? { shell: stubShell({ t: NB, locale: "nb" }) } : {});
  return { chosen, offer: (codes: string[] | null) => act(() => offer(codes)) };
}
afterEach(cleanup);

describe("the row", () => {
  it("is a named group of buttons with full names that say whether they are pressed, and Other… last", () => {
    const { chosen } = mount({ value: "en" });
    expect(langButtons("They speak")).toEqual(["Norwegian", "English", "German"]);
    expect(pressed("They speak")).toEqual(["English"]);
    expect(other("They speak").textContent).toBe("Other…");
    expect(other("They speak").getAttribute("aria-expanded")).toBe("false");
    expect(other("They speak").hasAttribute("aria-pressed")).toBe(false);
    expect(langField()).toBeNull();
    pressLang("They speak", "German");
    expect(chosen).toEqual(["de"]);
    expect(pressed("They speak")).toEqual(["German"]);
  });

  it("has nothing pressed when nothing is known", () => {
    mount();
    expect(pressed("They speak")).toEqual([]);
  });

  it("is in Norwegian in a Norwegian window", () => {
    mount({ norwegian: true });
    expect(langButtons("They speak")).toEqual(["Norsk", "Engelsk", "Tysk"]);
    expect(other("They speak").textContent).toBe("Andre…");
    typeLang("They speak", "klingon");
    expect(status()).toBe("Arvid har ikke det språket.");
    typeLang("They speak", nb[NEW.key]!);
    expect(hits()).toEqual([nb[NEW.key]]);
    expect(status()).toBe("1 språk funnet");
  });

  it("has its words in both tables", () => {
    const WORDS = { other: ["Other…", "Andre…"], field: ["Type a language", "Skriv et språk"], none: ["Arvid doesn't have that language.", "Arvid har ikke det språket."], one: ["1 language found", "1 språk funnet"], found: ["{n} languages found", "{n} språk funnet"] };
    for (const [key, words] of Object.entries(WORDS)) expect([en, nb].map((t) => (t as Record<string, string>)[`capture.langPick.${key}`]), key).toEqual(words);
  });
});

describe("Other…", () => {
  it("opens a field inside the row with the cursor in it, and lists nothing until a letter is typed", () => {
    mount();
    fireEvent.click(other("They speak"));
    expect(other("They speak").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(langField());
    expect(screen.getByRole("group", { name: "They speak" }).contains(langField())).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect([hits(), status()]).toEqual([[], ""]);
    fireEvent.click(other("They speak"));
    expect(langField(), "pressed again it closes").toBeNull();
  });

  it("says how many it found, and says plainly when there is none", () => {
    mount();
    typeLang("They speak", "d");
    expect(hits()).toEqual(expect.arrayContaining(["Danish", "German"]));
    expect(hits().length).toBeLessThanOrEqual(5);
    expect(status()).toBe(`${hits().length} languages found`);
    typeLang("They speak", "dan");
    expect([hits(), status()]).toEqual([["Danish"], "1 language found"]);
    typeLang("They speak", "klingon");
    expect([hits(), status()]).toEqual([[], "Arvid doesn't have that language."]);
    typeLang("They speak", " ");
    expect(status()).toBe("");
  });

  it("a hit that is pressed is chosen once; the field closes and the cursor is on its button", () => {
    const { chosen } = mount();
    findLang("They speak", NEW.name);
    expect(chosen).toEqual([NEW.code]);
    expect(langField()).toBeNull();
    expect(pressed("They speak")).toEqual([NEW.name]);
    expect(cursor()).toBe(NEW.name);
    fireEvent.click(other("They speak"));
    expect(langField()!.value, "opened again it is empty").toBe("");
  });

  it("a language that has a button already is found and pressed, and no button changes", () => {
    const { chosen } = mount();
    findLang("They speak", "German");
    expect(chosen).toEqual(["de"]);
    expect(langButtons("They speak")).toEqual(["Norwegian", "English", "German"]);
    expect(cursor()).toBe("German");
  });

  it("one field at a time: another row's Other…, a press or a Tab outside closes it, and nothing is chosen", () => {
    const { chosen } = mount({ rows: ["You speak", "They speak"] });
    typeLang("You speak", "dan");
    fireEvent.click(other("They speak"));
    expect(other("You speak").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("group", { name: "They speak" }).contains(langField())).toBe(true);
    fireEvent.click(document.body);
    expect(langField()).toBeNull();
    typeLang("They speak", "dan");
    fireEvent.focusIn(other("You speak"));
    expect(langField()).toBeNull();
    expect(chosen).toEqual([]);
  });

  it("follows what the service takes while it is open", () => {
    const { chosen, offer } = mount();
    typeLang("They speak", NEW.name);
    expect(hits()).toEqual([NEW.name]);
    offer(SIX);
    expect([hits(), status()]).toEqual([[], "Arvid doesn't have that language."]);
    pressKey("Enter");
    expect(chosen).toEqual([]);
    offer(null);
    expect([hits(), langField()!.value], "what was typed is still there").toEqual([[NEW.name], NEW.name]);
  });
});

describe("the keyboard", () => {
  const selected = () => within(screen.getByRole("listbox")).getAllByRole("option").filter((o) => o.getAttribute("aria-selected") === "true");

  it("Enter takes the first hit when none is marked", () => {
    const { chosen } = mount();
    typeLang("They speak", "dan");
    expect(selected()).toEqual([]);
    pressKey("Enter");
    expect(chosen).toEqual(["da"]);
    expect(cursor()).toBe("Danish");
  });

  it("Down and Up move the mark, which the field names, and stop at the ends; Enter takes the marked one", () => {
    const { chosen } = mount();
    typeLang("They speak", "d");
    const found = hits();
    expect(found.length).toBeGreaterThan(1);
    const marked = () => document.getElementById(langField()!.getAttribute("aria-activedescendant") ?? "")?.textContent ?? null;
    expect(marked()).toBeNull();
    pressKey("ArrowDown");
    expect(marked()).toBe(found[0]);
    for (const _ of found) pressKey("ArrowDown");
    expect(marked()).toBe(found.at(-1));
    expect(selected().map((o) => o.textContent)).toEqual([found.at(-1)]);
    for (const _ of found) pressKey("ArrowUp");
    expect(marked()).toBe(found[0]);
    pressKey("ArrowDown");
    expect(document.activeElement, "the cursor stays in the field").toBe(langField());
    pressKey("Enter");
    expect(chosen).toEqual([APP_LANGUAGES.find((l) => l.name === found[1])!.code]);
  });

  it("typing on takes the mark away", () => {
    mount();
    typeLang("They speak", "d");
    pressKey("ArrowDown");
    expect(selected()).toHaveLength(1);
    typeLang("They speak", "da");
    expect(selected()).toEqual([]);
  });

  it("Enter with nothing typed or nothing found does nothing, and the field stays", () => {
    const { chosen } = mount();
    for (const text of ["", "klingon"]) {
      typeLang("They speak", text);
      pressKey("Enter", { held: 2 });
      expect(langField(), text).not.toBeNull();
    }
    expect(chosen).toEqual([]);
  });

  it("Escape closes the field only, with the cursor back on Other…, and nothing is chosen", () => {
    const { chosen } = mount({ value: "no" });
    typeLang("They speak", "dan");
    pressKey("Escape");
    expect(langField()).toBeNull();
    expect(document.activeElement).toBe(other("They speak"));
    expect([chosen, pressed("They speak")]).toEqual([[], ["Norwegian"]]);
  });

  it.each([["while a word is being composed", { isComposing: true }], ["that ends the composing, as the Mac's window sends it", { keyCode: 229 }]])(
    "an Enter %s belongs to the input method", (_what, how) => {
      const { chosen } = mount();
      typeLang("They speak", "dan");
      pressKey("Enter", how);
      pressKey("Escape", how);
      pressKey("ArrowDown", how);
      expect(chosen).toEqual([]);
      expect(langField()!.value).toBe("dan");
      expect(selected()).toEqual([]);
      pressKey("Enter");
      expect(chosen).toEqual(["da"]);
    });

  it.each([{ metaKey: true }, { ctrlKey: true }])("Enter with %o picks nothing and leaves the field open", (how) => {
    const { chosen } = mount();
    typeLang("They speak", "dan");
    pressKey("Enter", how);
    expect(chosen).toEqual([]);
    expect(langField()!.value).toBe("dan");
  });
});

describe("the mouse", () => {
  /** A press as a browser does it: the cursor moves when the button goes down, the click comes when it is let go. */
  const down = (on: Element, cursor: HTMLElement) => { fireEvent.pointerDown(on); fireEvent.mouseDown(on); act(() => cursor.focus()); };
  const up = (on: Element) => { fireEvent.pointerUp(on); fireEvent.mouseUp(on); fireEvent.click(on); };

  it("a press outside the row leaves the field until the click, so what stands below is still under the mouse", () => {
    const { chosen } = mount({ rows: ["You speak", "They speak"] });
    typeLang("You speak", "dan");
    const german = within(screen.getByRole("group", { name: "They speak" })).getByRole("button", { name: "German" });
    down(german, german);
    expect(langField()?.value).toBe("dan");
    up(german);
    expect([langField(), chosen]).toEqual([null, ["de"]]);
    typeLang("You speak", "dan");
    act(() => german.focus());
    expect(langField(), "a Tab after a press closes it as before").toBeNull();
  });

  it("Other… pressed again closes the field, also where a pressed button gives the cursor to what is around the row", () => {
    mount();
    const around = screen.getByRole("group", { name: "They speak" }).parentElement!;
    around.tabIndex = -1;
    typeLang("They speak", "dan");
    down(other("They speak"), around);
    up(other("They speak"));
    expect(langField()).toBeNull();
  });
});
