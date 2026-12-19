// @vitest-environment jsdom
// A colleague's meeting page is read-only: through the real MeetingsScreen over the fake index, with the real sharing
// and rename calls over a fake `invoke`, a colleague's page has no ⋯ (no Rename, no Open folder), no Make private /
// Share line (Rust is not even asked) and no assistant notes, and has their team mark first on its date line; its pictures
// show their descriptions only and nothing is read for them; a file cut short says so without pointing to a folder.
// An id that is not one plain folder name is a colleague's whatever its row says, so it never reaches a command that
// writes or opens. The person's own page keeps all of it. Nothing of a colleague's meeting reaches the console.
// English and Norwegian; made-up people only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import type { PictureDeps } from "@/modules/meetings/views/ImageBlocks";
import { createSharing } from "@/modules/meetings/lib/sharing";
import { createRenamer } from "@/modules/meetings/lib/rename";
import { makeShrinkQueue } from "@/modules/meetings/lib/shrink";
import { formatDate } from "@/modules/meetings/lib/format";
import { makeT } from "@/shell/services";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { FJORDLYS_ID, KARI_ID, KARI_ROW, OWN_ROW, fakeIndex, linesOf, meetingPage } from "./fakeIndex";

const FILES = [...meetingPage().files, { name: "assistant-notes.txt", source: "assistant", lang: null, fp: "60-1731400000000000006" }];
const NOTE = ["2026-12-18 15:10 · Claude", "Ask for the signed copy."];

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const click = async (el: Element) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};

let f: ReturnType<typeof fakeIndex>;
let invoke: ReturnType<typeof vi.fn>;
let openFolder: ReturnType<typeof vi.fn>;
let links: ReturnType<typeof vi.fn>;
const realScroll = Element.prototype.scrollIntoView;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  links = vi.fn(async () => ["claude", "cowork", "codex"]);
  f = fakeIndex();
  f.answers.list = () => ({ meetings: [OWN_ROW, KARI_ROW], total: 2 });
  f.answers.meeting = (id: string) => meetingPage({ meeting: id === KARI_ID ? KARI_ROW : OWN_ROW, files: FILES });
  f.answers.lines = (p: { file: string }) => (p.file === "assistant-notes.txt" ? linesOf(p.file, { lines: NOTE, to: 2, total: 2 }) : linesOf(p.file));
  invoke = vi.fn(async (cmd: string) => (cmd === "team_meeting_get" ? { line: "shared", action: "makePrivate" } : undefined));
  openFolder = vi.fn();
  Element.prototype.scrollIntoView = (() => {}) as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = realScroll;
});

async function openRow(n: number, o: { pictures?: PictureDeps; lang?: "en" | "nb" } = {}) {
  const t = makeT(o.lang ?? "en");
  const shell = o.lang === "nb" ? stubShell({ t, locale: "nb" }) : stubShell();
  renderInShell(
    <MeetingsScreen
      client={f.client} openFolder={openFolder} openPluginPage={() => {}} teamRows fetchTeam={() => {}}
      team={createSharing({ invoke, syncFolder: () => {} })} rename={createRenamer({ invoke })} pictures={o.pictures}
      openIn={{ links, open: vi.fn() }}
    />,
    { shell },
  );
  await flush();
  await click(within(screen.getByRole("list", { name: t("meetings.list.label") })).getAllByRole("button")[n]);
}
const page = (name: string) => screen.getByRole("article", { name });
const mark = (el: Element) => el.querySelector<HTMLElement>('[data-slot="team-mark"]');
/** The page's date line: the paragraph whose words hold the meeting's date as the page writes it. */
const dateLine = (el: Element, date: number, locale: "en" | "nb" = "en") =>
  Array.from(el.querySelectorAll("p")).find((p) => (p.textContent ?? "").includes(formatDate(date, locale))) ?? null;
const shownWords = (m: Element) => Array.from(m.querySelectorAll('[aria-hidden="true"]')).map((e) => e.textContent).join("");

describe("a colleague's meeting page", () => {
  it("has no ⋯ (no Rename, no Open folder), no Make private or Share line and no assistant notes, and has the colleague's team mark first on its date line", async () => {
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k));
    await openRow(1);
    const p = page("Budget review");
    expect(within(p).queryByRole("button", { name: "More" })).toBeNull();
    expect(within(p).queryByRole("menuitem")).toBeNull();
    expect(p.querySelector('[data-slot="team-line"]')).toBeNull();
    expect(within(p).queryByRole("region", { name: "Assistant notes" })).toBeNull();
    expect(p.textContent).not.toContain("Ask for the signed copy.");
    const line = dateLine(p, KARI_ROW.date);
    expect(line, "the date line is there").not.toBeNull();
    expect(line!.firstElementChild, "the pill first on the date line").toBe(mark(p));
    expect(shownWords(mark(p)!)).toBe("Kari Nordmann");
    expect(mark(p)!.title).toBe("Shared by Kari Nordmann · kari@example.com");
    expect(p.textContent).not.toMatch(/Recorded by|Tatt opp av/);
    expect(within(p).getByRole("button", { name: "Copy summary" })).toBeTruthy();
    expect(within(p).getByRole("region", { name: "Transcript" })).toBeTruthy();
    expect(invoke, "nothing is asked of Rust from a colleague's page").not.toHaveBeenCalled();
    expect(links, "no assistant is looked up from a colleague's page").not.toHaveBeenCalled();
    expect(within(p).queryByRole("button", { name: /^Open in/ })).toBeNull();
    expect(openFolder).not.toHaveBeenCalled();
    const said = consoles.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(" ")));
    expect(said.filter((l) => /kari|budget review|example\.com/i.test(l))).toEqual([]);
  });

  it("the person's own page keeps Rename, Open folder, its line and its assistant notes, and has no team mark by its date", async () => {
    await openRow(0);
    const p = page("Customer call Fjordlys");
    await click(within(p).getByRole("button", { name: "More" }));
    expect(within(p).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Rename", "Open folder"]);
    expect(invoke.mock.calls).toEqual([["team_meeting_get", { id: FJORDLYS_ID }]]);
    expect(p.querySelector('[data-slot="team-line"]')?.textContent).toContain("Shared with the team");
    expect(within(p).getByRole("region", { name: "Assistant notes" })).toBeTruthy();
    expect(dateLine(p, OWN_ROW.date), "the date line is there").not.toBeNull();
    expect(mark(p), "no pill by the date on the person's own page").toBeNull();
    expect(p.textContent).not.toMatch(/Recorded by|Tatt opp av/);
    expect(links, "the person's own page still offers Open in…").toHaveBeenCalledTimes(1);
  });

  it("an id that is not one plain folder name never reaches a command that writes or opens, even when its row says it is the person's own", async () => {
    const liar = { ...KARI_ROW, mine: true, recorded_by: null, recorded_by_name: null };
    f.answers.list = () => ({ meetings: [liar], total: 1 });
    f.answers.meeting = () => meetingPage({ meeting: liar, files: FILES });
    await openRow(0);
    const p = page("Budget review");
    expect(within(p).queryByRole("button", { name: "More" })).toBeNull();
    expect(p.querySelector('[data-slot="team-line"]')).toBeNull();
    expect(within(p).queryByRole("region", { name: "Assistant notes" })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    expect(links).not.toHaveBeenCalled();
    expect(openFolder).not.toHaveBeenCalled();
  });

  it("a colleague's pictures show their descriptions only and nothing is read for them; the person's own are watched as before", async () => {
    const watch = vi.fn(() => () => {});
    const pictures: PictureDeps = { read: vi.fn(async () => null), readPreview: vi.fn(async () => null), watch, shrink: makeShrinkQueue() };
    await openRow(1, { pictures });
    let p = page("Budget review");
    expect(within(p).getByText("A whiteboard with three boxes.")).toBeTruthy();
    expect(p.querySelectorAll("[data-preview]")).toHaveLength(0);
    expect(watch).not.toHaveBeenCalled();
    cleanup();
    await openRow(0, { pictures });
    p = page("Customer call Fjordlys");
    expect(p.querySelectorAll("[data-preview]")).toHaveLength(2);
    expect(watch).toHaveBeenCalledTimes(2);
    expect(pictures.read).not.toHaveBeenCalled();
    expect(pictures.readPreview).not.toHaveBeenCalled();
  });

  it("a colleague's file cut short says so without pointing to a folder; in Norwegian too, with the team mark", async () => {
    f.answers.lines = (q: { file: string }) => linesOf(q.file, { truncated: true });
    await openRow(1);
    let p = page("Budget review");
    expect(within(p).getAllByText("This file is too long to show in full here.").length).toBeGreaterThan(0);
    expect(p.textContent).not.toContain("Open folder");
    cleanup();
    await openRow(1, { lang: "nb" });
    p = page("Budget review");
    expect(dateLine(p, KARI_ROW.date, "nb")!.firstElementChild).toBe(mark(p));
    expect(mark(p)!.title).toBe("Delt av Kari Nordmann · kari@example.com");
    expect(p.textContent).not.toMatch(/Recorded by|Tatt opp av/);
    expect(within(p).getAllByText("Denne filen er for lang til å vises i sin helhet her.").length).toBeGreaterThan(0);
    cleanup();
    await openRow(0);
    expect(within(page("Customer call Fjordlys")).getAllByText("This file is too long to show in full here. Open folder shows all of it.").length).toBeGreaterThan(0);
  });
});
