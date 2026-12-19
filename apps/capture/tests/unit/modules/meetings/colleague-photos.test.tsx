// @vitest-environment jsdom
// A colleague's meeting page with its photos: through the real MeetingsScreen over the fake index, a colleague's page
// reads its photos only through the team reader (Rust's answer) and never through the person's own reader, which never
// sees a colleague's id; a photo that cannot be had says so in its frame, in English and Norwegian, and its description
// stays; the person's own page never asks the team reader. Nothing of a colleague's meeting reaches the console.
// Made-up people only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import type { PictureDeps } from "@/modules/meetings/views/ImageBlocks";
import type { ShrinkQueue } from "@/modules/meetings/lib/shrink";
import { makeT, type MessageKey } from "@/shell/services";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { FJORDLYS_ID, KARI_ID, KARI_ROW, OWN_ROW, fakeIndex, linesOf, meetingPage } from "./fakeIndex";

const TEAM_MISSING = "meetings.teamPictures.unavailable" as MessageKey;

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const click = async (el: Element) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};

let f: ReturnType<typeof fakeIndex>;
const realScroll = Element.prototype.scrollIntoView;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  f.answers.list = () => ({ meetings: [OWN_ROW, KARI_ROW], total: 2 });
  f.answers.meeting = (id: string) => meetingPage({ meeting: id === KARI_ID ? KARI_ROW : OWN_ROW });
  f.answers.lines = (p: { file: string }) => linesOf(p.file);
  Element.prototype.scrollIntoView = (() => {}) as typeof Element.prototype.scrollIntoView;
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:test/${(n += 1)}`) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = realScroll;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

/** A shrink queue that hands each read's bytes on as the preview at once. */
const passThrough: ShrinkQueue = {
  add: (read, type, answer) => {
    void read().then((b) => answer(b ? { blob: new Blob([b], { type }), size: null } : null));
    return () => {};
  },
  pending: () => 0,
};

/** A reader whose blocks are near at once. */
function reader(read: (id: string, name: string) => Promise<Uint8Array | null>, missingKey?: MessageKey): PictureDeps {
  return { read: vi.fn(read), readPreview: vi.fn(read), watch: (_el, on) => { on(true); return () => {}; }, shrink: passThrough, ...(missingKey ? { missingKey } : {}) };
}

async function openRow(n: number, o: { pictures?: PictureDeps; teamPictures?: PictureDeps; lang?: "en" | "nb" } = {}) {
  const t = makeT(o.lang ?? "en");
  const shell = o.lang === "nb" ? stubShell({ t, locale: "nb" }) : stubShell();
  renderInShell(
    <MeetingsScreen
      client={f.client} openFolder={() => {}} openPluginPage={() => {}} teamRows fetchTeam={() => {}}
      pictures={o.pictures} teamPictures={o.teamPictures}
    />,
    { shell },
  );
  await flush();
  await click(within(screen.getByRole("list", { name: t("meetings.list.label") })).getAllByRole("button")[n]);
}
const page = (name: string) => screen.getByRole("article", { name });
const frames = (p: HTMLElement) => Array.from(p.querySelectorAll("[data-preview]")).map((e) => e.getAttribute("data-preview"));

describe("a colleague's photos on their meeting's page", () => {
  it("are read only through the team reader and drawn as the person's own, the description first", async () => {
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k));
    const own = reader(async () => new Uint8Array([1]));
    const team = reader(async () => new Uint8Array([0xff, 0xd8, 0xff]), TEAM_MISSING);
    await openRow(1, { pictures: own, teamPictures: team });
    const p = page("Budget review");
    expect(frames(p)).toEqual(["shown", "shown"]);
    expect(vi.mocked(team.readPreview).mock.calls).toEqual([[KARI_ID, "photo_01.jpg"], [KARI_ID, "photo_02.png"]]);
    expect(own.read).not.toHaveBeenCalled();
    expect(own.readPreview).not.toHaveBeenCalled();
    expect(within(p).getByText("A whiteboard with three boxes.")).toBeTruthy();
    await click(within(p).getAllByRole("button", { name: /at full size/ })[0]);
    expect(vi.mocked(team.read).mock.calls).toEqual([[KARI_ID, "photo_01.jpg"]]);
    const said = consoles.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(" ")));
    expect(said.filter((l) => /kari|budget review|example\.com|photo_0/i.test(l))).toEqual([]);
  });

  it("a photo that cannot be had says so in its frame, in English and Norwegian, and its description stays", async () => {
    await openRow(1, { teamPictures: reader(async () => null, TEAM_MISSING) });
    let p = page("Budget review");
    expect(frames(p)).toEqual(["missing", "missing"]);
    expect(within(p).getAllByText("Can't be shown right now")).toHaveLength(2);
    expect(p.textContent).not.toContain("could not be read from the meeting folder");
    expect(within(p).getByText("A whiteboard with three boxes.")).toBeTruthy();
    cleanup();
    await openRow(1, { teamPictures: reader(async () => null, TEAM_MISSING), lang: "nb" });
    p = page("Budget review");
    expect(within(p).getAllByText("Kan ikke vises akkurat nå")).toHaveLength(2);
  });

  it("the person's own page reads its photos as before and never asks the team reader", async () => {
    const own = reader(async () => new Uint8Array([1]));
    const team = reader(async () => new Uint8Array([2]), TEAM_MISSING);
    await openRow(0, { pictures: own, teamPictures: team });
    const p = page("Customer call Fjordlys");
    expect(frames(p)).toEqual(["shown", "shown"]);
    expect(vi.mocked(own.readPreview).mock.calls.map((c) => c[0])).toEqual([FJORDLYS_ID, FJORDLYS_ID]);
    expect(team.read).not.toHaveBeenCalled();
    expect(team.readPreview).not.toHaveBeenCalled();
  });
});
