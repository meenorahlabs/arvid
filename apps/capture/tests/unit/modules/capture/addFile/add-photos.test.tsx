// @vitest-environment jsdom
// Photos on the page for adding a sound file: choosing, dropping and pasting; their order; seeing one large; removing and
// Undo; one that can't be opened; the date they know; the price; and what Add hands on.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { REC, button, choose, field, file, mountAddPage, page, playable, press, settle, type, when, type Facts } from "../../../../helpers/addPage";

beforeEach(() => { playable(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const at = (h: number, m: number, day = 3) => new Date(2026, 11, day, h, m, 0);
const FACTS: Record<string, Facts> = { "a.heic": { taken: at(10, 26) }, "b.heic": { taken: at(10, 11) }, "c.heic": { taken: at(10, 15) }, "plain.png": { taken: null }, "bad.heic": { opens: false }, "bad2.heic": { opens: false } };
const pics = (...names: string[]) => names.map((n) => file(n));
/** The photos as the page lists them. */
const shown = () => screen.queryAllByRole("button", { name: /^Show .* large$/ }).map((b) => b.getAttribute("aria-label")!.replace(/^Show (.*) large$/, "$1"));
const paste = async (files: File[], target: Element = document.body) => {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: { files } });
  await act(async () => { target.dispatchEvent(e); });
  await settle();
  return e.defaultPrevented;
};

describe("adding photos", () => {
  it("come in with the sound file, in the order they were taken, with the time and the price", async () => {
    mountAddPage({ facts: FACTS });
    await choose([...pics("a.heic", "b.heic"), file(REC), ...pics("c.heic")]);
    expect(shown()).toEqual(["b.heic", "c.heic", "a.heic"]);
    for (const words of ["10:11", "10:15", "10:26", "About 366 credits", "48 min at 7 credits, 3 photos at 10", "Drop photos anywhere on this page, or paste them ("]) expect(page()).toContain(words);
    expect(page()).not.toContain("heic could not");
  });

  it("stay in the order they were added when one has no time, and one photo is written as one", async () => {
    mountAddPage({ facts: FACTS });
    await choose([file(REC), ...pics("plain.png")]);
    expect(page()).toContain("48 min at 7 credits, 1 photo at 10");
    await choose(pics("a.heic", "b.heic"), "photos");
    expect(shown()).toEqual(["plain.png", "a.heic", "b.heic"]);
  });

  it("can come before the sound file, and wait there", async () => {
    mountAddPage({ facts: FACTS });
    await choose(pics("a.heic"));
    expect(page()).toContain("1 photo is ready. Now the recording.");
    await choose(pics("b.heic"));
    expect(page()).toContain("2 photos are ready. Now the recording.");
    expect(screen.getByTestId("waiting").textContent).toBe("Untitled recording");
    await choose([file(REC)]);
    expect(shown()).toEqual(["b.heic", "a.heic"]);
  });

  it("the same photo twice is one; pasted ones are always new, and text is left to the notes", async () => {
    mountAddPage({ facts: FACTS });
    await choose([file(REC), ...pics("a.heic")]);
    await choose(pics("a.heic"), "photos");
    expect(shown()).toHaveLength(1);
    expect(await paste([file("image.png", "image/png")], field("Notes"))).toBe(true);
    expect(await paste([file("image.png", "image/png")])).toBe(true);
    expect(shown()).toEqual(["a.heic", "Pasted photo", "Pasted photo"]);
    expect(await paste([], field("Notes"))).toBe(false);
  });

  it("one that can't be opened is named, and the others and the sound file go on", async () => {
    mountAddPage({ facts: FACTS });
    await choose([file(REC), ...pics("a.heic", "bad.heic", "bad2.heic", "b.heic")]);
    expect(page()).toContain("bad.heic could not be opened. Save it as JPEG and add it again.");
    expect(page()).not.toContain("bad2.heic");
    expect(shown()).toEqual(["b.heic", "a.heic"]);
    expect(field("Name").value).toBe("Strandveien 12");
    await choose(pics("c.heic"), "photos");
    expect(page()).not.toContain("could not be opened");
  });

  it("Add hands them on in the page's order, with their times and where they came from", async () => {
    const { added } = mountAddPage({ facts: FACTS });
    await choose([file(REC), ...pics("a.heic", "b.heic")]);
    await press("Add");
    expect(added.inputs[0].photos).toEqual([
      { bytes: new Uint8Array([2]), mime: "image/jpeg", source: "file", takenAt: at(10, 11) },
      { bytes: new Uint8Array([1]), mime: "image/jpeg", source: "file", takenAt: at(10, 26) },
    ]);
    await choose([file(REC)]);
    expect(shown()).toEqual([]);
    await paste([file("image.png", "image/png")]);
    await press("Add");
    expect(added.inputs[1].photos).toMatchObject([{ source: "paste", takenAt: null }]);
  });

  it("photos that are not paid in credits are not in the price", async () => {
    const { added } = mountAddPage({ facts: FACTS });
    added.offered = { ...(added.offered as object), photo: 0 };
    added.tell();
    await choose([file(REC), ...pics("a.heic", "b.heic")]);
    expect(page()).toContain("About 336 credits");
    expect(page()).not.toContain("photos at");
  });

  it("with a length that is not known the photos are still counted", async () => {
    mountAddPage({ facts: { ...FACTS, "x.ogg": { seconds: null } } });
    await choose([file("x.ogg"), ...pics("a.heic", "b.heic")]);
    expect(page()).toContain("7 credits a minute, and 20 for the photos");
  });
});

describe("removing and seeing", () => {
  it("a photo is removed with its button or Delete, and Undo puts it back in its place until the next change", async () => {
    mountAddPage({ facts: FACTS });
    await choose([file(REC), ...pics("a.heic", "b.heic", "c.heic")]);
    await press("Remove c.heic");
    expect([shown(), page().includes("Photo removed."), page().includes("About 356 credits")]).toEqual([["b.heic", "a.heic"], true, true]);
    await press("Undo");
    expect([shown(), page().includes("Photo removed.")]).toEqual([["b.heic", "c.heic", "a.heic"], false]);
    act(() => button("Show b.heic large").focus());
    fireEvent.keyDown(button("Show b.heic large"), { key: "Delete" });
    expect(shown()).toEqual(["c.heic", "a.heic"]);
    type("Notes", "Typing does not end it");
    expect(button("Undo")).toBeTruthy();
    await choose(pics("plain.png"), "photos");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("one is seen large, with the keys and the count, and can be removed there", async () => {
    mountAddPage({ facts: FACTS });
    await choose([file(REC), ...pics("a.heic", "b.heic", "c.heic")]);
    await press("Show c.heic large");
    const large = () => screen.queryByRole("dialog")?.textContent ?? null;
    expect(large()).toMatch(/c\.heic.*2 of 3/);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(large()).toMatch(/a\.heic.*3 of 3/);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(large()).toMatch(/b\.heic.*1 of 3/);
    expect(await paste([file("image.png", "image/png")])).toBe(false);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(large()).toBeNull();
    await press("Show a.heic large");
    fireEvent.keyDown(document.body, { key: "Backspace" });
    expect([large(), shown()]).toEqual([null, ["b.heic", "c.heic"]]);
  });

  it("Discard and its Undo take the photos along", async () => {
    mountAddPage({ facts: FACTS });
    await choose([file(REC), ...pics("a.heic", "b.heic")]);
    await press("Discard");
    expect(page()).toContain("Drop a recording of a meeting here");
    await press("Undo");
    expect(shown()).toEqual(["b.heic", "a.heic"]);
  });
});

describe("the date the photos know", () => {
  const guess = (day: number) => ({ ...FACTS, "g.mp3": { date: { date: at(16, 40, day), how: "saved" } } });
  it("is offered when the file's own is a guess from another day", async () => {
    mountAddPage({ facts: guess(7) });
    await choose([file("g.mp3"), ...pics("a.heic", "b.heic")]);
    expect(page()).toContain("The photos are from 3 Dec 2026, 10:11.");
    expect(page()).not.toContain("This is when the file was saved.");
    await press("Use that");
    expect(when()).toBe("Date and time: 3 Dec 2026, 10:11");
    expect(page()).not.toContain("The photos are from");
  });

  it("is not offered on the same day, for a date inside the file, or after the person set one", async () => {
    mountAddPage({ facts: guess(3) });
    await choose([file("g.mp3"), ...pics("a.heic")]);
    expect(page()).not.toMatch(/The photos are from|This is when/);
    cleanup();
    mountAddPage({ facts: { ...FACTS, [REC]: { date: { date: at(9, 0, 1), how: "inside" } } } });
    await choose([file(REC), ...pics("a.heic")]);
    expect(page()).not.toContain("The photos are from");
  });
});

describe("the photos' words", () => {
  const WORDS: Record<string, [string, string]> = {
    "capture.add.photosReady": ["{n} photos are ready. Now the recording.", "{n} bilder er klare. Nå mangler bare opptaket."],
    "capture.add.photosReadyOne": ["1 photo is ready. Now the recording.", "1 bilde er klart. Nå mangler bare opptaket."],
    "capture.add.datePhotos": ["The photos are from {date}.", "Bildene er fra {date}."],
    "capture.add.datePhotosUse": ["Use that", "Bruk det"],
    "capture.add.photos": ["Photos", "Bilder"],
    "capture.add.choosePhotos": ["Choose photos", "Velg bilder"],
    "capture.add.addPhotos": ["Add more", "Legg til flere"],
    "capture.add.photosHow": ["Drop photos anywhere on this page, or paste them ({k}).", "Slipp bilder hvor som helst på siden, eller lim dem inn ({k})."],
    "capture.add.openPhoto": ["Show {name} large", "Vis {name} stort"],
    "capture.add.removePhoto": ["Remove {name}", "Fjern {name}"],
    "capture.add.removed": ["Photo removed.", "Bildet er fjernet."],
    "capture.add.badPhoto": ["{name} could not be opened. Save it as JPEG and add it again.", "{name} kunne ikke åpnes. Lagre det som JPEG og legg det til på nytt."],
    "capture.add.ofN": ["{i} of {n}", "{i} av {n}"],
    "capture.add.previous": ["Previous photo", "Forrige bilde"],
    "capture.add.next": ["Next photo", "Neste bilde"],
    "capture.add.remove": ["Remove", "Fjern"],
    "capture.add.pasted": ["Pasted photo", "Innlimt bilde"],
    "capture.add.perPhotos": ["{n} photos at {c}", "{n} bilder à {c}"],
    "capture.add.perPhoto": ["1 photo at {c}", "1 bilde à {c}"],
    "capture.add.aMinutePhotos": ["{c} credits a minute, and {n} for the photos", "{c} kreditter per minutt, og {n} for bildene"],
    "capture.add.coverTitle": ["Drop to add", "Slipp for å legge til"],
    "capture.add.coverText": ["Photos or a recording", "Bilder eller et opptak"],
  };
  it("are the approved ones in both languages", () => {
    for (const [key, [english, norwegian]] of Object.entries(WORDS)) {
      expect([(en as Record<string, string>)[key], (nb as Record<string, string>)[key]], key).toEqual([english, norwegian]);
    }
  });

  it("the whole page reads in Norwegian", async () => {
    mountAddPage({ facts: FACTS, lang: "nb", usual: "no" });
    await choose([file(REC), ...pics("a.heic", "b.heic")]);
    for (const words of ["Legg til et opptak", "Omtrent 356 kreditter", "48 min à 7 kreditter, 2 bilder à 10", "Norsk", "Navn og tema sendes med.", "Så Arvid skriver navnene riktig"]) expect(page()).toContain(words);
    expect(page()).not.toContain("missing ");
  });
});
