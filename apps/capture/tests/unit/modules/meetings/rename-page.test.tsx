// @vitest-environment jsdom
// Renaming a meeting on its page, through the real MeetingsScreen over the fake index and a fake `invoke` under the
// real renamer: the Rename button, the question to Rust, the labelled field (own name, placeholder, focus, keys), what
// shows at once and what shows after the scan and the re-read (heading, article, list, search), "capture" with a topic,
// each refusal's sentence in English and Norwegian, a busy helper asked again, a page closed meanwhile.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { createRenamer } from "@/modules/meetings/lib/rename";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import type { Translate } from "@/shell/services";
import { hold, release } from "@/lib/meetingFile";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { ERR, FJORDLYS, FJORDLYS_ID, fakeIndex, found, hit, meetingPage, row, scanned } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await flush();
};

let f: ReturnType<typeof fakeIndex>;
let invoke: ReturnType<typeof vi.fn>;
let own: unknown;
let setAnswer: () => unknown;
const realScroll = Element.prototype.scrollIntoView;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  own = null;
  setAnswer = () => undefined;
  invoke = vi.fn(async (cmd: string) => {
    if (cmd === "meeting_name_get") {
      if (own instanceof Error || typeof own === "string" && own.startsWith("!")) throw own instanceof Error ? own : own.slice(1);
      return own;
    }
    return setAnswer();
  });
  Element.prototype.scrollIntoView = (() => {}) as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Element.prototype.scrollIntoView = realScroll;
});

const NB_T = ((key: string, params: Record<string, unknown> = {}) =>
  Object.entries(params).reduce((s, [k, v]) => s.split(`{${k}}`).join(String(v)), (nb as Record<string, string>)[key] ?? key)) as Translate;

async function mount(lang: "en" | "nb" = "en") {
  const shell = lang === "nb" ? stubShell({ t: NB_T, locale: "nb" }) : stubShell();
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} rename={createRenamer({ invoke })} />, { shell });
  await flush();
}
const click = async (el: HTMLElement) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};
const openFirst = async (lang: "en" | "nb" = "en") => {
  await mount(lang);
  await click(within(screen.getByRole("list", { name: lang === "nb" ? NB_T("meetings.list.label") : "Meeting list" })).getAllByRole("button")[0]);
};
// Rename lives under the page's ⋯ (More); the helper opens it when it is closed. The focus comes back to ⋯.
const more = () => screen.getByRole("button", { name: "More" });
const renameButton = () => {
  if (!screen.queryByRole("menuitem", { name: "Rename this meeting" })) fireEvent.click(more());
  return screen.getByRole("menuitem", { name: "Rename this meeting" });
};
const field = () => screen.getByRole("textbox") as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Save" });
const type = async (value: string) => { await act(async () => { fireEvent.change(field(), { target: { value } }); }); };
const heading = () => screen.getByRole("heading", { level: 2 });
const sets = () => invoke.mock.calls.filter((c) => c[0] === "meeting_name_set");
const renamedPage = (title: string, topic: string | null = "Price for next year") => meetingPage({ meeting: row({ title, topic }), topic });

describe("the Rename button and its field", () => {
  it("is not there without a renamer", async () => {
    renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />);
    await flush();
    await click(within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("button")[0]);
    fireEvent.click(more());
    expect(screen.queryByRole("menuitem", { name: "Rename this meeting" })).toBeNull();
    expect(heading().textContent).toBe(FJORDLYS.title);
  });

  it("asks Rust for the file's own name, then shows a labelled field with it, selected and focused", async () => {
    own = "Own name";
    await openFirst();
    expect(heading().textContent).toBe(FJORDLYS.title);
    await click(renameButton());
    expect(invoke.mock.calls).toEqual([["meeting_name_get", { id: FJORDLYS_ID }]]);
    expect(screen.getByRole("textbox", { name: "Meeting name" })).toBe(field());
    expect(field().value).toBe("Own name");
    expect(field().getAttribute("placeholder")).toBe(FJORDLYS.title);
    expect(field().maxLength).toBe(300);
    expect(document.activeElement).toBe(field());
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, "Own name".length]);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(save()).toBeTruthy();
  });

  it("the field is empty when the meeting has no name of its own, or exactly capture, with the shown name as placeholder", async () => {
    f.answers.meeting = () => renamedPage("capture");
    for (const o of [null, "capture"]) {
      own = o;
      await openFirst();
      await click(renameButton());
      expect(field().value).toBe("");
      expect(field().getAttribute("placeholder")).toBe("Price for next year");
      cleanup();
    }
  });
});

describe("saving", () => {
  it("shows the name at once, then scans, reads the meeting again and asks the list again", async () => {
    own = "Own";
    await openFirst();
    await click(renameButton());
    const scan = f.hold("scan");
    const reread = f.client.meeting.mock.calls.length;
    const listed = f.client.list.mock.calls.length;
    await type("  Kickoff Åse ");
    await click(save());
    expect(sets()).toEqual([["meeting_name_set", { id: FJORDLYS_ID, name: "  Kickoff Åse " }]]);
    expect(heading().textContent).toBe("Kickoff Åse");
    expect(screen.getByRole("article", { name: "Kickoff Åse" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("The name is saved.");
    expect(f.client.meeting.mock.calls.length).toBe(reread);   // waits for the scan
    f.answers.meeting = () => meetingPage({ meeting: row({ title: "Kickoff Åse" }) });
    f.answers.list = () => ({ meetings: [row({ title: "Kickoff Åse" })], total: 1 });
    scan.resolve(scanned({ changed: 1 }));
    await flush();
    expect(f.client.meeting.mock.calls.length).toBe(reread + 1);
    expect(f.client.list.mock.calls.length).toBeGreaterThan(listed);
    expect(heading().textContent).toBe("Kickoff Åse");
    await click(screen.getByRole("button", { name: "Back" }));
    expect(within(screen.getByRole("list", { name: "Meeting list" })).getByText("Kickoff Åse")).toBeTruthy();
  });

  it("the search asks again too, and its hit shows the new name after Back", async () => {
    await mount();
    f.answers.search = () => found({ hits: [{ meeting: FJORDLYS, passages: [hit()], more: 0 }], hit_count: 1, meeting_count: 1 });
    await act(async () => { fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "pricing" } }); });
    await wait(250);
    await click(within(screen.getByRole("list", { name: "Hits" })).getAllByRole("button")[0]);
    await click(renameButton());
    const asked = f.client.search.mock.calls.length;
    f.answers.meeting = () => meetingPage({ meeting: row({ title: "Renamed" }) });
    f.answers.search = () => found({ hits: [{ meeting: row({ title: "Renamed" }), passages: [hit()], more: 0 }], hit_count: 1, meeting_count: 1 });
    f.answers.scan = () => scanned({ changed: 1 });
    await type("Renamed");
    await click(save());
    await wait(0);
    expect(f.client.search.mock.calls.length).toBeGreaterThan(asked);
    await click(screen.getByRole("button", { name: "Back" }));
    expect(within(screen.getByRole("list", { name: "Hits" })).getByText("Renamed")).toBeTruthy();
  });

  it("a given name wins over the topic of a capture meeting, and a cleared name brings the topic back", async () => {
    f.answers.meeting = () => renamedPage("capture");
    own = null;
    await openFirst();
    expect(heading().textContent).toBe("Price for next year");
    await click(renameButton());
    await type("Given");
    f.answers.meeting = () => renamedPage("Given");
    await click(save());
    await wait(0);
    expect(heading().textContent).toBe("Given");
    own = "Given";
    await click(renameButton());
    await type("");
    f.answers.meeting = () => renamedPage("capture");
    await click(save());
    await wait(0);
    expect(sets().map((c) => (c[1] as { name: string }).name)).toEqual(["Given", ""]);
    expect(heading().textContent).toBe("Price for next year");
  });

  it("a name typed as exactly capture shows what the helper then answers: the topic", async () => {
    own = "Own";
    await openFirst();
    await click(renameButton());
    const scan = f.hold("scan");
    await type("capture");
    await click(save());
    expect(heading().textContent).toBe("capture");           // until the meeting is read again
    f.answers.meeting = () => renamedPage("capture");
    scan.resolve(scanned({ changed: 1 }));
    await flush();
    expect(heading().textContent).toBe("Price for next year");
  });

  it("while the re-read still has the old title, the typed name stays shown", async () => {
    own = "Own";
    await openFirst();
    await click(renameButton());
    const scan = f.hold("scan");
    await type("Typed");
    await click(save());
    scan.resolve(scanned());                                 // the re-read answers the old title
    await flush();
    expect(heading().textContent).toBe("Typed");
  });

  it("an unchanged text closes the field without a call", async () => {
    own = "Same";
    await openFirst();
    await click(renameButton());
    await type("  Same ");
    await click(save());
    expect(sets()).toEqual([]);
    expect(screen.queryByRole("textbox")).toBeNull();
    own = null;
    await click(renameButton());
    await click(save());
    expect(sets()).toEqual([]);
  });

  it("the buttons are disabled while it saves", async () => {
    own = "A";
    await openFirst();
    await click(renameButton());
    let done!: () => void;
    setAnswer = () => new Promise<void>((r) => { done = r; });
    await type("B");
    await click(save());
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { done(); });
    await flush();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("the keyboard and the focus", () => {
  it("Enter saves and gives the focus back to Rename", async () => {
    own = "A";
    await openFirst();
    await click(renameButton());
    await type("B");
    await act(async () => { fireEvent.submit(field().closest("form")!); });
    await flush();
    expect(sets()).toHaveLength(1);
    expect(document.activeElement).toBe(more());
  });

  it("Escape cancels without a call and gives the focus back, but not while composing", async () => {
    own = "A";
    await openFirst();
    await click(renameButton());
    await type("B");
    await act(async () => { fireEvent.keyDown(field(), { key: "Escape", isComposing: true }); });
    expect(screen.queryByRole("textbox")).not.toBeNull();
    await act(async () => { fireEvent.keyDown(field(), { key: "Escape" }); });
    await flush();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(sets()).toEqual([]);
    expect(document.activeElement).toBe(more());
  });

  it("a refusal at the press gives the focus back to Rename, one after Save puts it in the field", async () => {
    own = "!damaged";
    await openFirst();
    await click(renameButton());
    expect(document.activeElement).toBe(more());
    own = "A";
    await click(renameButton());
    setAnswer = () => { throw "failed"; };
    await type("B");
    act(() => { save().focus(); });
    expect(document.activeElement).toBe(save());
    await click(save());
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(document.activeElement).toBe(field());
  });

  it("Cancel closes the field and gives the focus back", async () => {
    own = "A";
    await openFirst();
    await click(renameButton());
    await click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(more());
  });
});

describe("a refusal says so in plain words, in both languages", () => {
  const WORDS: Array<[string, string]> = [
    ["no_details", "meetings.rename.noDetails"], ["damaged", "meetings.rename.damaged"], ["newer", "meetings.rename.newer"],
    ["failed", "meetings.rename.failed"],
  ];

  it("on Rename: the sentence at once as an alert, no field", async () => {
    for (const lang of ["en", "nb"] as const) {
      for (const [word, key] of WORDS) {
        own = `!${word}`;
        await openFirst(lang);
        fireEvent.click(screen.getByRole("button", { name: lang === "nb" ? NB_T("meetings.page.more") : "More" }));
        await click(screen.getByRole("menuitem", { name: lang === "nb" ? NB_T("meetings.rename.buttonLabel") : "Rename this meeting" }));
        const table = (lang === "nb" ? nb : en) as Record<string, string>;
        expect(screen.getByRole("alert").textContent, `${lang} ${word}`).toBe(table[key]);
        expect(screen.queryByRole("textbox")).toBeNull();
        cleanup();
      }
    }
  });

  it("on Rename of a running meeting: running, with no call", async () => {
    hold(FJORDLYS_ID);
    await openFirst();
    await click(renameButton());
    expect(screen.getByRole("alert").textContent).toBe("This meeting is still running. Change its name on the Meeting page.");
    expect(invoke).not.toHaveBeenCalled();
    release(FJORDLYS_ID);
  });

  it("on Save: the field and the typed text stay, with the sentence", async () => {
    for (const lang of ["en", "nb"] as const) {
      own = "A";
      await openFirst(lang);
      fireEvent.click(screen.getByRole("button", { name: lang === "nb" ? NB_T("meetings.page.more") : "More" }));
        await click(screen.getByRole("menuitem", { name: lang === "nb" ? NB_T("meetings.rename.buttonLabel") : "Rename this meeting" }));
      setAnswer = () => { throw "bad_name"; };
      await type("A name Rust refuses");
      await click(screen.getByRole("button", { name: lang === "nb" ? NB_T("meetings.rename.save") : "Save" }));
      const table = (lang === "nb" ? nb : en) as Record<string, string>;
      expect(screen.getByRole("alert").textContent).toBe(table["meetings.rename.badName"]);
      expect(field().value).toBe("A name Rust refuses");
      expect(heading().textContent).toBe(FJORDLYS.title);
      cleanup();
    }
  });
});

describe("the scan after a save", () => {
  it("is asked again while the helper is busy, every 500 ms", async () => {
    own = "A";
    await openFirst();
    await click(renameButton());
    await type("B");
    let busy = 2;
    f.client.scan.mockImplementation(async () => {
      if (busy > 0) { busy -= 1; throw ERR.busy; }
      return scanned({ changed: 1 });
    });
    const before = f.client.scan.mock.calls.length;
    const reread = f.client.meeting.mock.calls.length;
    await click(save());
    expect(f.client.scan.mock.calls.length).toBe(before + 1);
    await wait(500);
    expect(f.client.scan.mock.calls.length).toBe(before + 2);
    expect(f.client.meeting.mock.calls.length).toBe(reread);
    await wait(500);
    expect(f.client.scan.mock.calls.length).toBe(before + 3);
    expect(f.client.meeting.mock.calls.length).toBe(reread + 1);
  });

  it("only the latest rename's re-read counts", async () => {
    own = "Own";
    await openFirst();
    await click(renameButton());
    const scan = f.hold("scan");
    await type("First");
    await click(save());
    own = "First";
    await click(renameButton());
    await type("Second");
    await click(save());
    f.answers.meeting = () => meetingPage({ meeting: row({ title: "First" }) });
    f.hold("scan");
    scan.resolve(scanned({ changed: 1 }));
    await flush();
    expect(heading().textContent).toBe("Second");
  });

  it("the list shows the new name after a busy helper's progress notice", async () => {
    own = "A";
    await openFirst();
    await click(renameButton());
    await type("B");
    let busy = 1;
    f.client.scan.mockImplementation(async () => { if (busy > 0) { busy -= 1; throw ERR.busy; } return scanned(); });
    await click(save());
    f.answers.list = () => ({ meetings: [row({ title: "B" })], total: 1 });
    await act(async () => { f.progress({ done: 1, total: 1 }); });
    await flush();
    await wait(500);
    await click(screen.getByRole("button", { name: "Back" }));
    expect(within(screen.getByRole("list", { name: "Meeting list" })).getByText("B")).toBeTruthy();
  });

  it("a page closed meanwhile reads nothing again", async () => {
    own = "A";
    await openFirst();
    await click(renameButton());
    await type("B");
    const scan = f.hold("scan");
    await click(save());
    const reread = f.client.meeting.mock.calls.length;
    await click(screen.getByRole("button", { name: "Back" }));
    scan.resolve(scanned({ changed: 1 }));
    await flush();
    expect(f.client.meeting.mock.calls.length).toBe(reread);
  });
});
