// @vitest-environment jsdom
// The language of an added recording: the same buttons as in the box of a meeting, what is pressed for a new recording, Add
// that waits for a language, what counts as used, and the Enter that picks and never adds.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { REC, button, choose, field, file, mountAddPage, page, playable, press, settle } from "../../../../helpers/addPage";
import { pressKey } from "../../../../helpers/keys";
import { computerSpeaks, findLang, hits, langButtons, langField, other, pressLang, pressed, typeLang } from "../../../../helpers/languages";

const LANG = "Language in the recording";
const NEW = APP_LANGUAGES[6];
const HINT = "Pick the language";
const saved = (key: string) => localStorage.getItem(`arvid-capture.${key}`);
const langs = () => JSON.parse(saved("langs") ?? "null");

beforeEach(() => { playable(); computerSpeaks("nb-NO", "en-US"); });
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

describe("what is pressed", () => {
  it("the first time nothing: Add and ⌘↩ wait, and the foot says what to pick", async () => {
    const { added } = mountAddPage({ usual: null });
    await choose([file(REC)]);
    expect([langButtons(LANG), pressed(LANG)]).toEqual([["Norwegian", "English"], []]);
    expect(button("Add").disabled).toBe(true);
    expect(document.getElementById(button("Add").getAttribute("aria-describedby")!)?.textContent).toBe(HINT);
    for (const mod of [{ metaKey: true }, { ctrlKey: true }]) fireEvent.keyDown(field("Notes"), { key: "Enter", ...mod });
    await settle();
    expect([added.inputs, saved("langs"), saved("yourLang")]).toEqual([[], null, null]);
    pressLang(LANG, "Norwegian");
    expect([button("Add").disabled, page().includes(HINT)]).toEqual([false, false]);
    await press("Add");
    expect(added.inputs[0].language).toBe("no");
  });

  it("while nobody has said what they speak it is the language of the last recording, also after a restart", async () => {
    mountAddPage({ usual: null });
    await choose([file(REC)]);
    findLang(LANG, NEW.name);
    await press("Add");
    await choose([file("Second.m4a")]);
    expect(pressed(LANG)).toEqual([NEW.name]);
    cleanup();
    mountAddPage({ again: true });
    await choose([file(REC)]);
    expect([langButtons(LANG), pressed(LANG), button("Add").disabled]).toEqual([["Norwegian", "English", NEW.name], [NEW.name], false]);
    expect(saved("yourLang"), "what they speak is still not known").toBeNull();
  });

  it("what they speak, and a press on this page never changes that", async () => {
    const { added } = mountAddPage({ usual: "nb" });
    await choose([file(REC)]);
    expect(pressed(LANG)).toEqual(["Norwegian"]);
    pressLang(LANG, "English");
    expect([pressed(LANG), saved("yourLang"), saved("theirLang")]).toEqual([["English"], "nb", null]);
    await press("Add");
    expect(added.inputs[0].language).toBe("en");
    await choose([file("Second.m4a")]);
    expect(pressed(LANG)).toEqual(["Norwegian"]);
  });

  it("nothing for a saved language that is not on the list, never a guess", async () => {
    mountAddPage({ usual: "xx" });
    await choose([file(REC)]);
    expect([pressed(LANG), button("Add").disabled]).toEqual([[], true]);
  });
});

describe("Other…", () => {
  it("finds every language of the list, and the one found is added and is a button from then on", async () => {
    const { added } = mountAddPage({ usual: "no" });
    await choose([file(REC)]);
    for (const l of APP_LANGUAGES) { typeLang(LANG, l.name); expect(hits(), l.name).toEqual([l.name]); }
    findLang(LANG, NEW.name);
    expect([langButtons(LANG), pressed(LANG)]).toEqual([["Norwegian", "English", NEW.name], [NEW.name]]);
    expect(langs().used, "a press is not a use").toEqual([]);
    await press("Add");
    expect(added.inputs[0].language).toBe(NEW.code);
    expect(langs()).toEqual({ buttons: ["no", "en", NEW.code], used: [NEW.code] });
  });

  it("a save that fails counts nothing", async () => {
    const { added } = mountAddPage({ usual: "no" });
    added.answer = async () => ({ ok: false, why: "not_saved" });
    await choose([file(REC)]);
    await press("Add");
    expect(added.inputs).toHaveLength(1);
    expect(langs()?.used ?? []).toEqual([]);
    added.answer = async () => ({ ok: true, folder: "f" });
    await press("Add");
    expect(langs().used).toEqual(["no"]);
  });

  it("is off while the page saves", async () => {
    const { added } = mountAddPage({ usual: "no" });
    added.answer = () => new Promise(() => {});
    await choose([file(REC)]);
    await press("Add");
    expect([other(LANG).matches(":disabled"), button("English").matches(":disabled")]).toEqual([true, true]);
  });
});

describe("the Enter that picks never adds the recording", () => {
  it("alone or held down; the cursor is on the new button, and ⌘↩ adds from then on", async () => {
    const { added } = mountAddPage({ usual: "no" });
    await choose([file(REC)]);
    typeLang(LANG, NEW.name);
    pressKey("Enter", { held: 20 });
    await settle();
    expect([pressed(LANG), document.activeElement?.textContent, added.inputs.length]).toEqual([[NEW.name], NEW.name, 0]);
    pressKey("Enter", { metaKey: true });
    await waitFor(() => expect(added.inputs).toHaveLength(1));
    expect(added.inputs[0].language).toBe(NEW.code);
  });

  it.each([{ metaKey: true }, { ctrlKey: true }])("with %o it does nothing while the field is open, wherever the cursor is", async (how) => {
    const { added } = mountAddPage({ usual: "no" });
    await choose([file(REC)]);
    typeLang(LANG, NEW.name);
    pressKey("Enter", { ...how, held: 3 });
    fireEvent.keyDown(document.body, { key: "Enter", ...how });
    await settle();
    expect([added.inputs.length, pressed(LANG), langField()?.value]).toEqual([0, ["Norwegian"], NEW.name]);
    pressKey("Escape");
    pressKey("Enter", how);
    await waitFor(() => expect(added.inputs).toHaveLength(1));
    expect(added.inputs[0].language).toBe("no");
  });

  it("nor does a held Enter that gets Cmd or Ctrl on the way", async () => {
    const { added } = mountAddPage({ usual: "no" });
    await choose([file(REC)]);
    typeLang(LANG, NEW.name);
    pressKey("Enter");
    fireEvent.keyDown(document.activeElement!, { key: "Enter", metaKey: true, repeat: true });
    await settle();
    expect(added.inputs).toHaveLength(0);
  });
});

it("the page's new words are in both tables, and the page reads in Norwegian", async () => {
  expect([en["capture.add.pickLanguage"], nb["capture.add.pickLanguage"]]).toEqual(["Pick the language", "Velg språket"]);
  mountAddPage({ usual: null, lang: "nb" });
  await choose([file(REC)]);
  expect(langButtons("Språk i opptaket")).toEqual(["Norsk", "Engelsk"]);
  expect(page()).toContain("Velg språket");
  expect(screen.queryByRole("combobox")).toBeNull();
});
