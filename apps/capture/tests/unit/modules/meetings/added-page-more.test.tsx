// @vitest-environment jsdom
// More about the page of an added recording: the sentences for a price without a balance and for a payer without a name,
// the rule above the first section, the summary's plain heading, and that a page which reads the
// meeting again keeps what it has: an older answer never replaces a newer one, and a file that did not change is not read.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { createMeetingBus } from "@/shell/meeting";
import { fakeAdded } from "../../../helpers/addFakes";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { ERR, fakeIndex, linesOf, meetingPage, row, scanned } from "./fakeIndex";

const ID = "new-roof_2026-12-03_100200";
const SUMMARY = "The roof is to be replaced.";
const LINES: Record<string, string[]> = {
  "transcript.txt": ["[10:02:04] Right, let's start."],
  "summary_en.txt": [SUMMARY],
  "notes.txt": ["[10:02:00] Tomas sends the price."],
};
const source: Record<string, string> = { "transcript.txt": "transcript", "summary_en.txt": "summary", "notes.txt": "notes" };
const meeting = (names: string[]) => meetingPage({
  meeting: row({ id: ID, title: "New roof", date: +new Date(2026, 11, 3, 10, 2, 0), length_s: 2861, kind: "upload", people: [], photos: 0, screenshots: 0 }),
  files: names.map((name) => ({ name, source: source[name], lang: name.startsWith("summary") ? "nb" : null, fp: "1-1" })),
});
const working = { at: "working", step: "writing", sent: 100, photos: { done: 0, of: 0 } };

let f: ReturnType<typeof fakeIndex>;
let added: ReturnType<typeof fakeAdded>;
const flush = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
const text = () => (document.body.textContent ?? "").replace(/[  ]/g, " ");

async function mount(service = true) {
  const bus = createMeetingBus();
  if (service) bus.registerAddedFiles(added as never);
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} request={{ id: ID }} />, { shell: stubShell({ meeting: bus }) });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  Element.prototype.scrollIntoView = () => {};
  f = fakeIndex();
  f.answers.meeting = () => meeting(["notes.txt", "summary_en.txt", "transcript.txt"]);
  f.answers.lines = (p: { file: string }) => linesOf(p.file, { lines: LINES[p.file], to: LINES[p.file].length, total: LINES[p.file].length, fp: "1-1" });
  f.answers.list = () => ({ meetings: [meeting([]).meeting], total: 1 });
  added = fakeAdded();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("sentences with something missing", () => {
  it("a price without a balance says only the price, and a payer without a name still says whose credits", async () => {
    added.items = [{ folder: ID, name: "New roof", state: { at: "stopped", why: "credits", again: true, needs: 1396 } }];
    await mount();
    expect(text()).toContain("This needs 1,396 credits.");
    expect(text()).not.toContain("you have");
    cleanup();
    added.items = [{ folder: ID, name: "New roof", state: { at: "stopped", why: "payer", again: true } }];
    await mount();
    expect(text()).toContain("The credits of the account that pays can't be used right now.");
    expect(text()).not.toMatch(/undefined|Ask /);
  });
});

describe("the page of a finished added recording", () => {
  const rule = () => screen.getByRole("region", { name: "Summary" }).className;
  it("has the rule above its first section as any page has, and the summary is just Summary", async () => {
    added.items = [{ folder: ID, name: "New roof", state: { at: "done", summary: true } }];
    await mount();
    expect(rule()).toContain("border-t");
    cleanup();
    added.items = [{ folder: ID, name: "New roof", state: { at: "stopped", why: "failed", again: true } }];
    await mount();
    expect(rule()).toContain("border-t");
  });

  it("every other meeting keeps its summary's language in the heading and its own rule", async () => {
    await mount(false);
    expect(text()).toContain("Summary · ");
    expect(screen.getByRole("region", { name: /^Summary · / }).className).toContain("border-t");
  });
});

describe("a page that reads the meeting again", () => {
  it("never lets an older answer replace a newer one", async () => {
    added.items = [{ folder: ID, name: "New roof", state: working }];
    f.answers.meeting = () => meeting(["notes.txt"]);
    await mount();
    expect(text()).not.toContain(SUMMARY);
    const old = f.hold("meeting");
    added.tell([{ folder: ID, name: "New roof", state: { at: "stopped", why: "failed", again: true } }]);
    await flush();
    f.answers.meeting = () => meeting(["notes.txt", "summary_en.txt", "transcript.txt"]);
    added.tell([{ folder: ID, name: "New roof", state: { at: "done", summary: true } }]);
    await flush();
    expect(text()).toContain(SUMMARY);
    await act(async () => { old.resolve(meeting(["notes.txt"])); });
    await flush();
    expect(text()).toContain(SUMMARY);
  });

  it("reads again only the files that changed", async () => {
    added.items = [{ folder: ID, name: "New roof", state: working }];
    await mount();
    const asked = () => f.client.lines.mock.calls.length;
    const before = asked();
    f.answers.meeting = () => ({ ...meeting(["notes.txt", "summary_en.txt", "transcript.txt"]), files: meeting(["notes.txt", "summary_en.txt", "transcript.txt"]).files.map((x) => (x.name === "summary_en.txt" ? { ...x, fp: "2-2" } : x)) });
    added.tell([{ folder: ID, name: "New roof", state: { at: "done", summary: true } }]);
    await flush();
    expect(asked() - before).toBe(1);
  });
});

describe("a request to open a meeting", () => {
  const list = () => screen.queryByRole("heading", { name: "Meetings" }) !== null;
  const page = () => screen.queryByRole("article") !== null;

  it("with an index that does not answer, the list stays as today and the request is used up", async () => {
    for (const refusal of [ERR.unavailable, ERR.restarting, ERR.notFound, ERR.timeout]) {
      f = fakeIndex();
      f.answers.list = () => ({ meetings: [meeting([]).meeting], total: 1 });
      f.fail("meeting", refusal);
      await mount();
      expect([list(), page()], refusal.message).toEqual([true, false]);
      expect(text()).not.toContain("could not read");
      f.restore("meeting");
      await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
      await flush();
      await act(async () => { f.switched(false); });
      await flush();
      await act(async () => { f.switched(true); });
      await flush();
      expect([list(), page()], `${refusal.message} later`).toEqual([true, false]);
      cleanup();
    }
  });

  it("does not pull a person away who has started a search while the scan ran", async () => {
    const scan = f.hold("scan");
    await mount();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "roof" } });
    await act(async () => { scan.resolve(scanned({ added: 1 })); });
    await flush();
    expect([list(), page()]).toEqual([true, false]);
  });

  it("does not pull a person away who has opened another meeting while the scan ran", async () => {
    f.answers.list = () => ({ meetings: [meeting([]).meeting, row({ id: "other", title: "Other call", kind: "live" })], total: 2 });
    f.answers.meeting = (id: string) => (id === "other" ? meetingPage({ meeting: row({ id: "other", title: "Other call", kind: "live" }), files: [] }) : meeting(["notes.txt"]));
    const scan = f.hold("scan");
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /Other call/ }));
    await flush();
    await act(async () => { scan.resolve(scanned({ added: 1 })); });
    await flush();
    expect(screen.getByRole("article", { name: "Other call" })).toBeTruthy();
  });
});
