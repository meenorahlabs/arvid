// @vitest-environment jsdom
// The page for adding a sound file, as the person uses it: what is filled in, what a new or a refused file does, the
// price, leaving and coming back, Discard and Undo, the keys, and what Add hands on.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MADE, NOW, OFFER, REC, button, choose, field, file, mountAddPage, page, playable, press, settle, sized, type, when } from "../../../../helpers/addPage";
import { langButtons, pressed } from "../../../../helpers/languages";

beforeEach(() => { playable(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const LANG = "Language in the recording";
const SECOND = "Budget call.mp3";

describe("the empty page", () => {
  it("says what Arvid makes, which files it takes and the longest one, and has no Add", () => {
    mountAddPage();
    for (const words of ["Drop a recording of a meeting here", "For example from your phone. Arvid writes the transcript and the summary. You can add photos from the meeting too.", "m4a, mp3, wav and other sound files"]) expect(page()).toContain(words);
    expect(page()).toContain("m4a, mp3, wav and other sound files · Up to 5 hours");
    expect(button("Choose files")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    expect(page()).not.toMatch(/just your notes/i);
    expect(screen.getByTestId("waiting").textContent).toBe("nothing");
  });

  it("says the longest recording from the platform's offer, in its words, and nothing when there is no offer", () => {
    const { added } = mountAddPage();
    expect(page()).toContain("Up to 5 hours");
    added.offered = { ...OFFER, maxMinutes: 120 };
    added.tell();
    expect(page()).toContain("Up to 2 hours");
    expect(page()).not.toContain("Up to 5 hours");
    added.offered = { ...OFFER, maxMinutes: 90 };
    added.tell();
    expect(page()).toContain("Up to 1.5 hours");
    added.offered = { offered: false };
    added.tell();
    expect(page()).not.toContain("Up to");
  });

  it("says the longest recording in Norwegian too", async () => {
    const { added } = mountAddPage({ lang: "nb" });
    added.offered = { ...OFFER, maxMinutes: 120 };
    added.tell();
    await settle();
    expect(page()).toContain("Opptil 2 timer");
    added.offered = { ...OFFER, maxMinutes: 90 };
    added.tell();
    expect(page()).toContain("Opptil 1,5 timer");
  });

  it("lists the files Arvid works on, and opens one", async () => {
    const { added, opened } = mountAddPage();
    added.tell([
      { folder: "a", name: "New roof", state: { at: "working", step: "sending", sent: 40, photos: { done: 0, of: 0 } } },
      { folder: "b", name: "Budget", state: { at: "waiting" } },
      { folder: "c", name: "Old", state: { at: "done", summary: true } },
      { folder: "d", name: "Stopped", state: { at: "stopped", why: "failed", again: true } },
      { folder: "e", name: "Silent", state: { at: "stopped", why: "no_speech", again: false } },
    ]);
    for (const words of ["Sending the recording, 40 %", "Waiting for the one before", "No transcript yet"]) expect(page()).toContain(words);
    expect(page()).not.toContain("Old");
    expect(button(/Silent/).textContent).toMatch(/No transcript$/);
    await press(/New roof/);
    expect(opened).toEqual(["a"]);
  });
});

describe("a sound file", () => {
  it("fills in its name, date and the usual language, marks the name and says the price", async () => {
    mountAddPage({ usual: "da" });
    await choose([file(REC)]);
    expect(field("Name").value).toBe("Strandveien 12");
    expect(document.activeElement).toBe(field("Name"));
    expect([field("Name").selectionStart, field("Name").selectionEnd]).toEqual([0, "Strandveien 12".length]);
    expect(when()).toBe("Date and time: 3 Dec 2026, 10:02");
    expect([pressed(LANG), langButtons(LANG)]).toEqual([["Danish"], ["Danish", "English"]]);
    for (const words of [REC, "0:00 / 47:41", "About 336 credits", "48 min at 7 credits", "Notes and photos can't be changed after you press Add.",
      "The sound is stored with Arvid only until the transcript is ready. Make sure the people in it know.",
      "Names and topic are sent along. The transcript does not show who is speaking."]) expect(page()).toContain(words);
    expect(page()).toContain("So Arvid spells the names right");
    expect(document.getElementById(field("People").getAttribute("aria-describedby")!)?.textContent).toBe("So Arvid spells the names right");
    expect(page().match(/spelled right|spells the names right/g)).toHaveLength(1);
    expect(screen.getByTestId("waiting").textContent).toBe("Strandveien 12");
  });

  it("Add hands on exactly what the page shows, opens the meeting and leaves an empty page", async () => {
    const { added, opened } = mountAddPage({ usual: "no" });
    const sound = file(REC);
    await choose([sound]);
    type("Name", "New roof");
    type("People", "Ola Brekke, Ingrid");
    type("Topic", "slate");
    type("Notes", "Line one\n\nLine two");
    await press("English");
    await press("Add");
    expect(added.inputs).toHaveLength(1);
    expect(added.inputs[0]).toMatchObject({
      name: "New roof", startedAt: MADE, seconds: 2861, participants: "Ola Brekke, Ingrid", topic: "slate", references: "", language: "en", notes: "Line one\n\nLine two", photos: [],
    });
    expect(added.inputs[0].sound).toBe(sound);
    expect(opened).toEqual(["strandveien-12_2026-12-03_100200"]);
    expect(page()).toContain("Drop a recording of a meeting here");
    await choose([file(SECOND)]);
    expect(pressed(LANG), "another language was for that file only").toEqual(["Norwegian"]);
    expect(field("Notes").value).toBe("");
  });

  it("a length Arvid can't see is a price a minute", async () => {
    const { added } = mountAddPage({ facts: { "a.ogg": { seconds: "unreadable" }, "b.m4a": { seconds: null } } });
    await choose([file("a.ogg")]);
    for (const words of ["7 credits a minute", "Arvid can't see how long this recording is.", "0:00 / length not known"]) expect(page()).toContain(words);
    await press("Add");
    expect(added.inputs[0].seconds).toBeNull();
    await choose([file("b.m4a")]);
    expect(page()).toContain("7 credits a minute");
  });

  it("the price is the platform's, not the page's", async () => {
    const { added } = mountAddPage();
    added.offered = { offered: true, minute: 9, photo: 0, maxMinutes: 90, kinds: ["m4a"], maxBytes: 1e9 };
    added.tell();
    await choose([file(REC)]);
    expect(page()).toContain("About 432 credits");
    expect(page()).toContain("48 min at 9 credits");
  });
});

describe("another file", () => {
  it("takes the old one's place and keeps what was typed; an untouched name and date follow it, and Undo goes back", async () => {
    const { released } = mountAddPage({ facts: { [SECOND]: { seconds: 1330, date: { date: new Date(2026, 11, 4, 13, 30), how: "inside" } } } });
    await choose([file(REC)]);
    type("Notes", "Kept");
    await choose([file(SECOND)], "sound");
    expect(page()).toContain(`“${SECOND}” took the place of “${REC}”.`);
    expect([field("Name").value, when(), field("Notes").value]).toEqual(["Budget call", "Date and time: 4 Dec 2026, 13:30", "Kept"]);
    expect(page()).toContain("About 161 credits");
    type("Notes", "Kept and more");
    await press("Undo");
    expect([field("Name").value, when(), field("Notes").value]).toEqual(["Strandveien 12", "Date and time: 3 Dec 2026, 10:02", "Kept and more"]);
    expect(page()).toContain("0:00 / 47:41");
    expect(released, "the file that can come back is still there").not.toContain("blob:1");
  });

  it("a name and a date the person chose stay, also through Undo", async () => {
    mountAddPage();
    await choose([file(REC)]);
    type("Name", "Mine");
    await press(/^Date and time/);
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "18:30" } });
    fireEvent.keyDown(screen.getByLabelText("Time"), { key: "Enter" });
    await choose([file(SECOND)], "sound");
    expect([field("Name").value, when()]).toEqual(["Mine", "Date and time: 1 Dec 2026, 18:30"]);
    type("Name", "Mine again");
    await press("Undo");
    expect([field("Name").value, when()]).toEqual(["Mine again", "Date and time: 1 Dec 2026, 18:30"]);
  });

  it("a refused file says why and changes nothing", async () => {
    const rows: Array<[string, object, string]> = [
      ["broken.mp3", { seconds: "unreadable" }, "“broken.mp3” could not be read. Try m4a, mp3 or wav."],
      ["old.wma", {}, "“old.wma” could not be read. Try m4a, mp3 or wav."],
      ["call.mp4", {}, "“call.mp4” is a video. Save just the sound as m4a or mp3, and add that."],
      ["Whole day.m4a", { seconds: 320 * 60 }, "“Whole day.m4a” is 5 h 20 min long. Arvid takes up to 5 hours. Split it and add each part."],
      ["Two hours.wav", {}, "“Two hours.wav” is too large. Save it as m4a or mp3, and add that."],
      ["list.txt", {}, "“list.txt” is not a sound file or a photo."],
    ];
    const given = (name: string) => (name === "Two hours.wav" ? sized(name, OFFER.maxBytes + 1) : file(name));
    mountAddPage({ facts: Object.fromEntries(rows.map(([name, facts]) => [name, facts])) });
    for (const [name, , words] of rows) {
      await choose([given(name)]);
      expect(page(), name).toContain(words);
      expect(page(), name).toContain("Drop a recording of a meeting here");
    }
    await choose([file(REC)]);
    type("Notes", "Kept");
    const before = [field("Name").value, when(), field("Notes").value];
    for (const [name, , words] of rows) {
      await choose([given(name)]);
      expect(page(), name).toContain(words);
      expect([field("Name").value, when(), field("Notes").value], name).toEqual(before);
      expect(page(), name).toContain("0:00 / 47:41");
    }
    await press("Close");
    expect(page()).not.toContain("is not a sound file");
  });

  it("a too large m4a, mp3, ogg, opus or 3gp is told to be split; any other kind to be saved as one that is smaller", async () => {
    const names = ["Big.m4a", "Big.MP3", "Big.ogg", "Big.opus", "Big.3gp"];
    mountAddPage();
    for (const name of names) {
      await choose([sized(name, OFFER.maxBytes + 1)]);
      expect(page(), name).toContain(`“${name}” is too large. Split it and add each part.`);
    }
  });

  it("of two sound files the first is taken, and the page says so", async () => {
    mountAddPage();
    await choose([file(REC), file(SECOND)]);
    expect(page()).toContain(`One recording at a time. Add “${SECOND}” afterwards.`);
    expect(field("Name").value).toBe("Strandveien 12");
  });
});

describe("the date", () => {
  it("says when it is only a guess, until the person sets it", async () => {
    const SAVED = "This is when the file was saved. Change it if the meeting was at another time.";
    const NONE = "The file has no date, so today is filled in.";
    mountAddPage({ facts: { "a.mp3": { date: { date: new Date(2026, 11, 5, 16, 40), how: "saved" } }, "b.mp3": { date: { date: NOW, how: "none" } }, "c.mp3": { date: { date: MADE, how: "name" } } } });
    await choose([file("a.mp3")]);
    expect(page()).toContain(SAVED);
    await choose([file("b.mp3")]);
    expect(page()).toContain(NONE);
    await choose([file("c.mp3")]);
    expect(page()).not.toContain(SAVED);
    await choose([file("a.mp3")]);
    await press(/^Date and time/);
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-01" } });
    fireEvent.keyDown(screen.getByLabelText("Date"), { key: "Escape" });
    expect(page()).not.toContain(SAVED);
    expect(when()).toBe("Date and time: 1 Dec 2026, 16:40");
  });
});

describe("leaving and changing your mind", () => {
  it("going away and back loses nothing, and the sound stops", async () => {
    const { away } = mountAddPage();
    await choose([file(REC)]);
    type("People", "Ola");
    type("Notes", "Half a thought");
    await press("Play");
    expect(button("Pause")).toBeTruthy();
    const paused = vi.mocked(HTMLMediaElement.prototype.pause).mock.calls.length;
    await press("Back to Capture");
    expect(page()).toContain("elsewhere");
    expect(vi.mocked(HTMLMediaElement.prototype.pause).mock.calls.length).toBeGreaterThan(paused);
    expect(screen.getByTestId("waiting").textContent).toBe("Strandveien 12");
    away(false);
    expect([field("Name").value, field("People").value, field("Notes").value]).toEqual(["Strandveien 12", "Ola", "Half a thought"]);
    expect(button("Play")).toBeTruthy();
  });

  it("Discard empties the page, and Undo brings everything back", async () => {
    mountAddPage();
    await choose([file(REC)]);
    type("Notes", "Kept");
    type("Topic", "slate");
    await press("Discard");
    expect(page()).toContain("“Strandveien 12” is discarded.");
    expect(page()).toContain("Drop a recording of a meeting here");
    expect(screen.getByTestId("waiting").textContent).toBe("nothing");
    await press("Undo");
    expect([field("Name").value, field("Topic").value, field("Notes").value]).toEqual(["Strandveien 12", "slate", "Kept"]);
  });
});

describe("saving", () => {
  it("says so while it saves, and a second press adds nothing", async () => {
    const { added, opened } = mountAddPage();
    let done: (v: unknown) => void = () => {};
    added.answer = () => new Promise((r) => { done = r; });
    await choose([file(REC)]);
    await press("Add");
    expect(button("Saving…").disabled).toBe(true);
    expect([field("Name").disabled, field("Notes").disabled, button("Discard").disabled, button("Replace").disabled]).toEqual([true, true, true, true]);
    fireEvent.keyDown(field("Notes"), { key: "Enter", metaKey: true });
    await settle();
    expect(added.inputs).toHaveLength(1);
    await act(async () => { done({ ok: true, folder: "f" }); });
    await settle();
    expect(opened).toEqual(["f"]);
  });

  it("a save that fails keeps everything and says what to do", async () => {
    const { added, opened } = mountAddPage();
    added.answer = async () => ({ ok: false, why: "not_saved" });
    await choose([file(REC)]);
    type("Notes", "Kept");
    await press("Add");
    expect(page()).toContain("Arvid could not save this. Check that the disk has room and press Add again.");
    expect([field("Notes").value, opened.length, button("Add").disabled]).toEqual(["Kept", 0, false]);
    added.answer = async () => ({ ok: false, why: "sound_unreadable" });
    await press("Add");
    expect(page()).toContain(`“${REC}” could not be read. Try m4a, mp3 or wav.`);
  });
});

describe("the keys", () => {
  it("⌘↩ and Ctrl+Enter add, from anywhere on the page", async () => {
    for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
      const { added } = mountAddPage();
      fireEvent.keyDown(document.body, { key: "Enter", ...mod });
      expect(added.inputs).toHaveLength(0);
      await choose([file(REC)]);
      fireEvent.keyDown(field("Notes"), { key: "Enter", ...mod });
      await settle();
      expect(added.inputs).toHaveLength(1);
      cleanup();
    }
  });

  it("⌘P plays and pauses from the notes and never prints; Enter in a short field goes to the notes", async () => {
    mountAddPage();
    await choose([file(REC)]);
    const key = new KeyboardEvent("keydown", { key: "p", metaKey: true, bubbles: true, cancelable: true });
    act(() => { field("Notes").dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(true);
    expect(button("Pause")).toBeTruthy();
    fireEvent.keyDown(field("Notes"), { key: "p", ctrlKey: true });
    expect(button("Play")).toBeTruthy();
    for (const name of ["Name", "People", "Topic"]) {
      field(name).focus();
      fireEvent.keyDown(field(name), { key: "Enter", isComposing: true });
      expect(document.activeElement, name).toBe(field(name));
      fireEvent.keyDown(field(name), { key: "Enter" });
      expect(document.activeElement, name).toBe(field("Notes"));
    }
  });
});
