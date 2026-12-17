// @vitest-environment jsdom
// The notes an assistant saved in a meeting at the person's request (`assistant-notes.txt`, the index's source
// `assistant`) on the meeting's page: a part "Assistant notes" ("Assistentnotater") right after Notes; the file's
// text exactly as written, never read as markup or links, no speaker mark; each entry's first line
// (`HH:MM · <assistant> · <heading>`, or with the day before it, at the file's start or right after an empty line, one
// with no characters at all, as the door writes it) a little stronger; nothing to edit. A search hit in it is labelled "Assistant notes, line 3" and opens the page with its
// lines marked. The jump row stays as it is.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async () => {}) }));
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { hitLabel } from "@/modules/meetings/lib/format";
import type { Hit } from "@/modules/meetings/lib/types";
import { makeT } from "@/shell/services";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { FJORDLYS, fakeIndex, found, hit, linesOf, meetingPage } from "./fakeIndex";

const NOTES = "assistant-notes.txt";
const NOTES_FP = "412-1797500000000000001";
const NOTE_LINES = [
  "11:42 · Claude · Konkurrentenes priser",
  "Tre leverandører: **Fjordkraft** 49 kr, Nordlys 52 kr, [Vestland](https://example.test/vestland) 47 kr.",
  "Kilder: <a href=\"https://example.test/fjordkraft\">https://example.test/fjordkraft</a>, https://example.test/nordlys",
  "12:00 · Codex · inside an entry, so not a first line",
  "",
  "11:58 · Codex · Neste møte",
  "THEM: Kari Nordmann foreslo torsdag.",
  "",
  "Skrevet for hånd, uten tid",
  "",
  "2026-12-16 15:10 · Claude · Fra i går",
  String.fromCharCode(0xfeff),
  "13:05 · Claude · after a line that only looks empty, so not a first line",
];
const HEADS = ["1", "6", "11"];
const ORDERED = ["Summary · English", "Notes", "Assistant notes", "Images", "Transcript", "Translation · Norwegian Bokmål"];

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
let f: ReturnType<typeof fakeIndex>;
let scrolled: string[];
const realScroll = Element.prototype.scrollIntoView;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  // The index lists the new file first, so the page's order is its own.
  f.answers.meeting = () => meetingPage({ files: [{ name: NOTES, source: "assistant", lang: null, fp: NOTES_FP }, ...meetingPage().files] });
  f.answers.lines = (p: { file: string }) =>
    p.file === NOTES ? linesOf(p.file, { lines: NOTE_LINES, to: NOTE_LINES.length, total: NOTE_LINES.length, fp: NOTES_FP }) : linesOf(p.file);
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.getAttribute("data-line") ?? "?");
  } as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Element.prototype.scrollIntoView = realScroll;
});

async function openFromList(shell = stubShell()) {
  renderInShell(<MeetingsScreen client={f.client} openFolder={vi.fn()} />, { shell });
  await flush();
  await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: /^(Meeting list|Møteliste)$/ })).getAllByRole("button")[0]); });
  await flush();
}
const page = () => screen.getByRole("article", { name: FJORDLYS.title });
const part = (name: string) => within(page()).getByRole("region", { name, hidden: true });
const lineEls = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>("[data-line]"));
const noteHit = (over: Partial<Hit> = {}) =>
  hit({ passage: 31, source: "assistant", file: NOTES, lang: null, line_start: 6, line_end: 7, at: null, speaker: null, photo: null, visual_kind: null, fp: NOTES_FP, snippet: "Kari Nordmann foreslo \u0002torsdag\u0003.", ...over }) as unknown as Hit;

describe("assistant notes on the meeting's page", () => {
  it("are the part right after Notes, in the page's order whatever the index's", async () => {
    await openFromList();
    const names = within(page()).getAllByRole("region", { hidden: true }).map((r) => r.getAttribute("aria-label"));
    expect(names).toEqual(ORDERED);
    expect(within(part("Assistant notes")).getByRole("heading", { level: 3, name: "Assistant notes" })).toBeTruthy();
    expect(f.client.lines.mock.calls.map((c: unknown[]) => (c[0] as { file: string }).file)).toContain(NOTES);
    expect(page().textContent).not.toContain(NOTES);
  });

  it("are titled Assistentnotater in Norwegian", async () => {
    await openFromList(stubShell({ locale: "nb", t: makeT("nb") }));
    const names = within(page()).getAllByRole("region", { hidden: true }).map((r) => r.getAttribute("aria-label"));
    expect(names.slice(1, 3)).toEqual(["Notater", "Assistentnotater"]);
  });

  it("show every line exactly as written: no markup, no link, no speaker mark", async () => {
    await openFromList();
    const lines = lineEls(part("Assistant notes"));
    expect(lines.map((p) => p.getAttribute("data-line"))).toEqual(NOTE_LINES.map((_, i) => String(i + 1)));
    expect(lines.map((p) => p.textContent)).toEqual(NOTE_LINES);
    expect(part("Assistant notes").querySelectorAll("a, b, strong, em, img, [data-slot='speaker-mark']")).toHaveLength(0);
  });

  it("make each entry's first line a little stronger, and no other line", async () => {
    await openFromList();
    const strong = lineEls(part("Assistant notes")).filter((p) => p.classList.contains("font-medium")).map((p) => p.getAttribute("data-line"));
    expect(strong).toEqual(HEADS);
    expect(lineEls(part("Notes")).some((p) => p.classList.contains("font-medium"))).toBe(false);
  });

  it("offer nothing to edit, and the jump row stays as it is", async () => {
    await openFromList();
    const notes = part("Assistant notes");
    expect(notes.querySelectorAll("input, textarea, button, [contenteditable]")).toHaveLength(0);
    const row = within(page()).getByRole("navigation", { name: "Parts of the meeting" });
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Summary", "Notes", expect.stringMatching(/^Images \d+$/), "Transcript"]);
  });

  it("a hit is labelled by the part and its lines, in English and Norwegian", () => {
    const en = makeT("en");
    const nb = makeT("nb");
    expect(hitLabel(noteHit({ line_start: 1, line_end: 4 }), en, "en")).toBe("Assistant notes, lines 1–4");
    expect(hitLabel(noteHit({ line_start: 3, line_end: 3 }), en, "en")).toBe("Assistant notes, line 3");
    expect(hitLabel(noteHit({ line_start: 1, line_end: 4 }), nb, "nb")).toBe("Assistentnotater, linje 1–4");
    expect(hitLabel(noteHit({ line_start: 3, line_end: 3 }), nb, "nb")).toBe("Assistentnotater, linje 3");
  });

  it("a hit opens the page with its lines marked and the first scrolled into view", async () => {
    renderInShell(<MeetingsScreen client={f.client} openFolder={vi.fn()} />);
    await flush();
    f.answers.search = () => found({ hits: [{ meeting: FJORDLYS, passages: [noteHit()], more: 0 }], hit_count: 1, meeting_count: 1 });
    await act(async () => { fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "torsdag" } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    await flush();
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Hits" })).getByRole("button", { name: /^Assistant notes, lines 6–7/ })); });
    await flush();
    const marked = lineEls(part("Assistant notes")).filter((p) => p.querySelector("mark")).map((p) => p.getAttribute("data-line"));
    expect(marked).toEqual(["6", "7"]);
    expect(scrolled).toEqual(["6"]);
    expect(lineEls(part("Assistant notes"))[6].textContent).toBe(NOTE_LINES[6]);
  });
});
