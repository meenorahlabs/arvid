// @vitest-environment jsdom
// A meeting made from an added sound file, in the Meetings screen over the fake index and a fake of what Capture puts on
// the meeting bus: the box and its words in both languages, finishing by itself, no player, the list, and that a meeting
// without any of it is shown as it always was.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MeetingPage } from "@/modules/meetings/views/MeetingPage";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { createMeetingBus } from "@/shell/meeting";
import { NB, REC, fakeAdded } from "../../../helpers/addFakes";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { fakeIndex, linesOf, meetingPage, row, scanned } from "./fakeIndex";

const ID = "new-roof_2026-12-03_100200";
const START = new Date(2026, 11, 3, 10, 2, 0);
const SUMMARY = "The roof is to be replaced.";
const LINES: Record<string, string[]> = {
  "transcript.txt": ["# Meeting: New roof", "# Participants: Ola Brekke", "-".repeat(40), "[10:02:04] Right, let's start.", "[10:29:35] Can we keep the old slates?"],
  "summary_en.txt": [SUMMARY],
  "notes.txt": ["[10:02:00] Tomas sends the price.", "", "The east side is worse."],
  "visual.txt": ["[10:11:00] photo_01.jpg: A red boathouse.", "[10:15:00] photo_02.jpg: (description pending)"],
};
const source: Record<string, string> = { "transcript.txt": "transcript", "summary_en.txt": "summary", "notes.txt": "notes", "visual.txt": "visual" };
const meeting = (names: string[], over = {}) => meetingPage({
  meeting: row({ id: ID, title: "New roof", date: +START, length_s: 2861, kind: "upload", people: ["Ola Brekke"], photos: 2, screenshots: 0, ...over }),
  files: names.map((name) => ({ name, source: source[name], lang: name.startsWith("summary") ? "en" : null, fp: "1-1" })),
});
const working = (over = {}) => ({ at: "working", step: "writing", sent: 100, photos: { done: 1, of: 2 }, ...over });

let f: ReturnType<typeof fakeIndex>;
let added: ReturnType<typeof fakeAdded>;
const flush = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
const text = () => document.body.textContent ?? "";
const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await flush(); };

async function mount({ lang = "en", request = { id: ID } as { id: string } | null, service = true } = {}) {
  const bus = createMeetingBus();
  if (service) bus.registerAddedFiles(added as never);
  const shell = stubShell({ meeting: bus, ...(lang === "nb" ? { t: NB, locale: "nb" as const } : {}) });
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} request={request} />, { shell });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  Element.prototype.scrollIntoView = () => {};
  f = fakeIndex();
  f.answers.meeting = () => meeting(["notes.txt", "visual.txt"]);
  f.answers.lines = (p: { file: string }) => linesOf(p.file, { lines: LINES[p.file], to: LINES[p.file].length, total: LINES[p.file].length, fp: "1-1" });
  f.answers.list = () => ({ meetings: [meeting([]).meeting], total: 1 });
  added = fakeAdded();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the box on the meeting's page", () => {
  const SAVED = ["The notes and photos are saved on this computer.", "Notatene og bildene er lagret på denne datamaskinen."];
  const KEEP = ["Keep Arvid open. You can use it for other things meanwhile.", "La Arvid stå åpen. Du kan bruke den til andre ting imens."];
  const NO_YET = ["No transcript yet", "Ingen transkripsjon ennå"];
  const NONE = ["No transcript", "Ingen transkripsjon"];
  const AGAIN = ["Try again", "Prøv igjen"];
  const TOP_UP = ["Top up", "Fyll på"];
  const ACCOUNT = ["Open my account", "Åpne kontoen min"];
  const OWN = ["Use my own credits for this meeting", "Bruk mine egne kreditter til dette møtet"];
  const PAYER = ["Kari's credits can't be used right now. Ask Kari.", "Kredittene til Kari kan ikke brukes akkurat nå. Spør Kari."];
  const UNREAD = ["This file could not be read. Try m4a, mp3 or wav. You have not paid for it.", "Denne filen kunne ikke leses. Prøv m4a, mp3 eller wav. Du har ikke betalt for den."];
  const FAILED = ["The transcript could not be made. You have not paid for the recording.", "Transkripsjonen kunne ikke lages. Du har ikke betalt for opptaket."];
  const stopped = (why: string, over = {}) => ({ at: "stopped", why, again: true, ...over });
  const final = (why: string) => ({ at: "stopped", why, again: false });
  const ROWS: Array<[string, object, string[], string[], string[][]]> = [
    ["sending", working({ step: "sending", sent: 40 }), ["Sending the recording, 40 %", "Sender opptaket, 40 %"], KEEP, []],
    ["writing", working(), ["Writing the transcript", "Skriver transkripsjonen"], KEEP, []],
    ["credits", stopped("credits", { needs: 1396, has: 120 }), NO_YET, ["This needs 1,396 credits, and you have 120.", "Dette trenger 1 396 kreditter, og du har 120."], [TOP_UP, AGAIN]],
    ["credits of somebody else", stopped("credits", { needs: 396, payer: "Kari" }), NO_YET, PAYER, [OWN, AGAIN]],
    ["payer", stopped("payer", { payer: "Kari" }), NO_YET, PAYER, [OWN, AGAIN]],
    ["payment_due", stopped("payment_due"), NO_YET, ["Your Arvid account has a payment waiting.", "Arvid-kontoen din har en betaling som venter."], [ACCOUNT, AGAIN]],
    ["offline", stopped("offline"), NO_YET, ["There is no internet right now.", "Det er ikke noe internett akkurat nå."], [AGAIN]],
    ["unreachable", stopped("unreachable"), NO_YET, ["Arvid can't be reached right now. Try again in a little while.", "Arvid kan ikke nås akkurat nå. Prøv igjen om litt."], [AGAIN]],
    ["none_yet", stopped("none_yet"), NO_YET, ["Arvid was closed before the transcript was finished.", "Arvid ble lukket før transkripsjonen var ferdig."], [AGAIN]],
    ["busy", stopped("busy"), NO_YET, ["Another recording on your account is being written. Try again when it is finished.", "Et annet opptak på kontoen din skrives nå. Prøv igjen når det er ferdig."], [AGAIN]],
    ["failed", stopped("failed"), NO_YET, FAILED, [AGAIN]],
    ["not_offered", stopped("not_offered"), NO_YET, FAILED, [AGAIN]],
    ["unsure", stopped("unsure"), NO_YET, ["Arvid could not finish the transcript.", "Arvid klarte ikke å gjøre transkripsjonen ferdig."], [AGAIN]],
    ["not_connected", stopped("not_connected"), NO_YET, ["This computer is not connected to your Arvid account yet.", "Denne datamaskinen er ikke koblet til Arvid-kontoen din ennå."], [AGAIN]],
    ["paused", stopped("paused"), NO_YET, ["The Arvid account is paused.", "Arvid-kontoen er satt på pause."], [ACCOUNT, AGAIN]],
    ["unreadable", final("unreadable"), NONE, UNREAD, []],
    ["kind", final("kind"), NONE, UNREAD, []],
    ["too_large", final("too_large"), NONE, ["This recording is too large. Split it and add each part. You have not paid for it.", "Opptaket er for stort. Del det opp og legg til hver del. Du har ikke betalt for det."], []],
    ["no_speech", final("no_speech"), NONE, ["No speech was found in this recording. You have not paid for it.", "Det ble ikke funnet tale i dette opptaket. Du har ikke betalt for det."], []],
    ["too_long", final("too_long"), NONE, ["This recording is longer than Arvid takes. Split it and add each part. You have not paid for it.", "Opptaket er lengre enn Arvid tar. Del det opp og legg til hver del. Du har ikke betalt for det."], []],
    ["language", final("language"), NONE, ["This language can't be used on your account. Add the recording again and choose another language. You have not paid for it.", "Dette språket kan ikke brukes på kontoen din. Legg til opptaket på nytt og velg et annet språk. Du har ikke betalt for det."], []],
  ];
  const ALL = [AGAIN, TOP_UP, ACCOUNT, OWN];

  it("says each state in both languages, with the ways on that can help and no others", async () => {
    for (const [i, lang] of (["en", "nb"] as const).entries()) {
      for (const [name, state, title, words, ways] of ROWS) {
        added = fakeAdded();
        added.items = [{ folder: ID, name: "New roof", state }];
        await mount({ lang });
        const box = screen.getByRole("status", { name: title[i] }).textContent!.replace(/[  ]/g, " ");
        expect(box, `${name} ${lang}`).toContain(words[i]);
        expect(box.includes(SAVED[i]), `${name} ${lang}`).toBe((state as { again?: boolean }).again === true);
        expect(buttons().filter((b) => ALL.some((w) => w[i] === b)), `${name} ${lang}`).toEqual(ways.map((w) => w[i]));
        expect(box, `${name} ${lang}`).not.toMatch(/missing |undefined|NaN/);
        cleanup();
      }
    }
  });

  it("not connected: Connect sits first in the box where there is an account website, and starts the shell's connect", async () => {
    added.items = [{ folder: ID, name: "New roof", state: stopped("not_connected") }];
    const connect = vi.fn();
    const bus = createMeetingBus();
    bus.registerAddedFiles(added as never);
    renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} request={{ id: ID }} />, { shell: stubShell({ meeting: bus, account: { state: "notConnected", connect } }) });
    await flush();
    expect(buttons().filter((b) => b === "Connect" || b === "Try again")).toEqual(["Connect", "Try again"]);
    await press("Connect");
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("not connected while connecting: the button says Connecting… and waits; no Connect for another state or without a website", async () => {
    const at = async (state: object, account: "none" | "notConnected" | "connecting" | "connected") => {
      added = fakeAdded();
      added.items = [{ folder: ID, name: "New roof", state }];
      const bus = createMeetingBus();
      bus.registerAddedFiles(added as never);
      renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} request={{ id: ID }} />, { shell: stubShell({ meeting: bus, account: { state: account, connect: vi.fn() } }) });
      await flush();
      const b = screen.queryAllByRole("button").find((x) => /^Connect/.test(x.textContent ?? ""));
      cleanup();
      return b ? [b.textContent, (b as HTMLButtonElement).disabled] : null;
    };
    expect(await at(stopped("not_connected"), "connecting")).toEqual(["Connecting…", true]);
    expect(await at(stopped("not_connected"), "connected")).toEqual(["Connect", false]); // a key the account no longer takes
    expect(await at(stopped("not_connected"), "none")).toBeNull();
    expect(await at(stopped("offline"), "notConnected")).toBeNull();
  });

  it("names the one before while it waits", async () => {
    added.items = [{ folder: "first", name: "Budget call", state: working() }, { folder: ID, name: "New roof", state: { at: "waiting" } }];
    await mount();
    expect(text()).toContain("Waiting for the one before");
    expect(text()).toContain("“Budget call” is written first. Then this one starts by itself. Keep Arvid open.");
  });

  it("a payment waiting or a paused account is met by Open my account, which opens the same page as Top up", async () => {
    for (const why of ["payment_due", "paused"]) {
      added = fakeAdded();
      added.items = [{ folder: ID, name: "New roof", state: stopped(why) }];
      await mount();
      expect(buttons().filter((b) => b === "Top up")).toEqual([]);
      await press("Open my account");
      expect(added.topUp.mock.calls.length, why).toBe(1);
      cleanup();
    }
  });

  it("its buttons do what they say", async () => {
    added.items = [{ folder: ID, name: "New roof", state: stopped("credits", { needs: 396, has: 120 }) }];
    await mount();
    await press("Top up");
    await press("Try again");
    expect([added.topUp.mock.calls.length, added.tryAgain.mock.calls]).toEqual([1, [[ID]]]);
    added.tell([{ folder: ID, name: "New roof", state: stopped("payer", { payer: "Kari" }) }]);
    await flush();
    await press("Use my own credits for this meeting");
    expect(added.tryAgain.mock.calls.at(-1)).toEqual([ID, { ownCredits: true }]);
  });
});

describe("from Add to finished", () => {
  it("the meeting is opened after a scan has found it, and finishes by itself", async () => {
    const scan = f.hold("scan");
    added.items = [{ folder: ID, name: "New roof", state: working({ photos: { done: 1, of: 2 } }) }];
    await mount();
    expect(f.client.meeting).not.toHaveBeenCalled();
    await act(async () => { scan.resolve(scanned({ added: 1 })); });
    await flush();
    expect(screen.getByRole("article", { name: "New roof" })).toBeTruthy();
    expect(text()).toContain("A red boathouse.");
    expect(text()).toContain("Describing…");
    expect(text()).not.toContain("(description pending)");
    f.answers.meeting = () => meeting(["notes.txt", "visual.txt", "summary_en.txt", "transcript.txt"]);
    added.tell([{ folder: ID, name: "New roof", state: { at: "done", summary: true } }]);
    await flush();
    expect(text()).toContain(SUMMARY);
    expect(text()).toContain("Right, let's start.");
    expect(screen.queryByRole("status", { name: /transcript/i })).toBeNull();
  });

  it("a photo without a description is just the photo when the file stopped", async () => {
    added.items = [{ folder: ID, name: "New roof", state: { at: "stopped", why: "failed", again: true } }];
    await mount();
    expect(text()).toContain("Photo 2");
    expect(text()).not.toContain("photo_02.jpg");
    expect(text()).not.toMatch(/describing…|description pending/i);
  });

  it("with the index off Meetings is as it always was, also when a meeting is asked for", async () => {
    f.off();
    added.items = [{ folder: ID, name: "New roof", state: working() }];
    await mount();
    expect(text()).toContain("Indexing is off");
    expect(buttons()).toContain("Open Settings");
    expect(text()).not.toMatch(/New roof|Writing the transcript/);
  });
});

describe("the page of an added recording has no player", () => {
  beforeEach(() => { f.answers.meeting = () => meeting(["summary_en.txt", "transcript.txt", "notes.txt"]); });
  const noPlayer = (what: string) => {
    expect(document.querySelector("audio"), what).toBeNull();
    expect(screen.queryByRole("slider"), what).toBeNull();
    expect(screen.queryByRole("button", { name: /play|pause|listen/i }), what).toBeNull();
  };

  it("has the transcript as plain times and words, and the file's name last in the facts", async () => {
    await mount();
    const time = screen.getByText("10:29:35");
    expect([time.closest("button"), time.getAttribute("tabindex"), time.tagName]).toEqual([null, null, "SPAN"]);
    expect(text()).toContain("Can we keep the old slates?");
    expect(text()).not.toMatch(/# Meeting|# Participants|-{10}|\[10:02:00\]/);
    const facts = screen.getByText(/Ola Brekke · /);
    expect(facts.textContent).toMatch(/ · Ola Brekke · Strandveien 12\.m4a$/);
    expect(facts.className).toContain("break-words");
    expect(text().split(REC).length - 1, "the name is said once").toBe(1);
    fireEvent.keyDown(document.body, { key: "p", metaKey: true });
    noPlayer("a page");
  });

  it("marks a hit in a timed line", async () => {
    const bus = createMeetingBus();
    bus.registerAddedFiles(added as never);
    f.answers.lines = ({ file }: { file: string }) => linesOf(file, { lines: ["[10:02:04] One.", "[10:02:09] Two."], to: 2, total: 2, fp: "1-1" });
    renderInShell(<MeetingPage client={f.client} id={ID} target={{ file: "transcript.txt", line_start: 2, line_end: 2, fp: "1-1" }} onBack={() => {}} openFolder={() => {}} />, { shell: stubShell({ meeting: bus }) });
    await flush();
    expect([...document.querySelectorAll('[data-file="transcript.txt"] mark')].map((m) => m.textContent)).toEqual(["Two."]);
  });

  it("has none while it waits, works, stopped, is done, and after a restart", async () => {
    const states: Array<[string, unknown]> = [
      ["waiting", { at: "waiting" }], ["working", working()], ["stopped", { at: "stopped", why: "failed", again: true }], ["done", { at: "done", summary: true }],
    ];
    for (const [name, state] of states) {
      added = fakeAdded();
      added.items = [{ folder: ID, name: "New roof", state }];
      await mount();
      noPlayer(name);
      expect(text(), name).toContain(REC);
      cleanup();
    }
    added = fakeAdded();
    added.look = async () => ({ at: "stopped", why: "none_yet", again: true });
    await mount();
    noPlayer("after a restart");
    expect(text()).toContain(REC);
  });

  it("knows an added meeting by its name when the sound is gone, and says nothing for a live meeting", async () => {
    added.items = [{ folder: ID, name: "New roof", state: { at: "done", summary: true } }];
    added.look = async () => null;
    await mount();
    expect(text()).toContain(`Ola Brekke · ${REC}`);
    cleanup();
    added.sound = (async () => null) as never;
    f.answers.meeting = () => meeting(["transcript.txt", "notes.txt"], { kind: "live" });
    await mount();
    expect(text()).not.toContain(REC);
  });
});

describe("the list of meetings", () => {
  it("says Added recording and the short state, also for a file an earlier Arvid did not finish", async () => {
    added.items = [{ folder: ID, name: "New roof", state: working({ step: "sending", sent: 7 }) }];
    await mount({ request: null });
    expect(screen.getByRole("button", { name: /New roof/ }).textContent).toMatch(/2 photos · Added recording · Sending the recording, 7 %$/);
    added.tell([{ folder: ID, name: "New roof", state: { at: "done", summary: true } }]);
    await flush();
    expect(screen.getByRole("button", { name: /New roof/ }).textContent).toMatch(/Added recording$/);
    cleanup();
    added = fakeAdded();
    added.look = async () => ({ at: "stopped", why: "none_yet", again: true });
    await mount({ request: null });
    expect(screen.getByRole("button", { name: /New roof/ }).textContent).toMatch(/Added recording · No transcript yet$/);
    expect(screen.getByRole("option", { name: "Added recording" })).toBeTruthy();
  });
});

describe("without added files (the team build), and for any other meeting", () => {
  const same = () => {
    expect(document.querySelector("audio")).toBeNull();
    expect(text()).toContain("# Meeting: New roof");
    expect(text()).toContain("[10:02:04] Right, let's start.");
    expect(text()).toContain("[10:02:00] Tomas sends the price.");
    expect(screen.queryByRole("button", { name: /^Listen from|^Play/ })).toBeNull();
  };
  it("a meeting's page and the list are as they were", async () => {
    f.answers.meeting = () => meeting(["transcript.txt", "notes.txt"]);
    await mount({ service: false });
    same();
    cleanup();
    await mount({ service: false, request: null });
    expect(screen.getByRole("button", { name: /New roof/ }).textContent).toMatch(/2 photos · Uploaded recording$/);
    cleanup();
    added.sound = (async () => null) as never;
    f.answers.meeting = () => meeting(["transcript.txt", "notes.txt"], { kind: "live" });
    await mount();
    same();
  });
});
