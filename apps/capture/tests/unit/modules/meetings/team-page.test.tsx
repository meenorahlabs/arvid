// @vitest-environment jsdom
// Who sees a meeting, on its page: the line under the facts and its one action, from Rust's answer, through the real
// MeetingsScreen over the fake index and a fake `invoke` under the real sharing calls. Nothing shows without the
// sharing calls or when Rust answers no line. Make private asks first in plain words; Share with the team needs no
// question and sends the meeting's folder. English and Norwegian.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { createSharing } from "@/modules/meetings/lib/sharing";
import { visibilityTo } from "@/lib/meetingFile";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import type { Translate } from "@/shell/services";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { FJORDLYS_ID, fakeIndex } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

let f: ReturnType<typeof fakeIndex>;
let invoke: ReturnType<typeof vi.fn>;
let syncFolder: ReturnType<typeof vi.fn>;
let line: unknown;
let after: unknown;
let back: unknown;
let passEnded: Array<() => void> = [];
const subscribePassEnded = (handler: () => void) => {
  passEnded.push(handler);
  return () => { passEnded = passEnded.filter((h) => h !== handler); };
};
const realScroll = Element.prototype.scrollIntoView;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  line = { line: null, action: null };
  after = null;
  back = "done";
  passEnded = [];
  invoke = vi.fn(async (cmd: string) => {
    if (cmd === "team_meeting_get") return line;
    if (cmd === "team_take_back" || cmd === "meeting_visibility_set") {
      if (after !== null) line = after;
      if (back instanceof Error) throw back;
      return cmd === "team_take_back" ? back : undefined;
    }
    return undefined;
  });
  syncFolder = vi.fn();
  Element.prototype.scrollIntoView = (() => {}) as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Element.prototype.scrollIntoView = realScroll;
});

const NB_T = ((key: string, params: Record<string, unknown> = {}) =>
  Object.entries(params).reduce((s, [k, v]) => s.split(`{${k}}`).join(String(v)), (nb as Record<string, string>)[key] ?? key)) as Translate;
const TEAM_WORDS = Object.entries(en).filter(([k]) => k.startsWith("meetings.team.")).map(([, v]) => v);

async function openPage(o: { lang?: "en" | "nb"; sharing?: boolean } = {}) {
  const shell = o.lang === "nb" ? stubShell({ t: NB_T, locale: "nb" }) : stubShell();
  const team = o.sharing === false ? undefined : createSharing({ invoke, syncFolder, subscribePassEnded });
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} team={team} />, { shell });
  await flush();
  const list = screen.getByRole("list", { name: o.lang === "nb" ? NB_T("meetings.list.label") : "Meeting list" });
  await act(async () => { fireEvent.click(within(list).getAllByRole("button")[0]); });
  await flush();
}
const click = async (el: HTMLElement) => {
  await act(async () => { fireEvent.click(el); });
  await flush();
};
const teamLine = () => document.querySelector('[data-slot="team-line"]');
const asked = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd);

describe("who sees the meeting, on its page", () => {
  it("shows nothing about it without the sharing calls, or when Rust answers no line", async () => {
    await openPage({ sharing: false });
    expect(teamLine()).toBeNull();
    expect(asked("team_meeting_get")).toEqual([]);
    cleanup();
    line = { line: null, action: null };
    await openPage();
    expect(asked("team_meeting_get")).toEqual([["team_meeting_get", { id: FJORDLYS_ID }]]);
    expect(teamLine()).toBeNull();
    for (const words of TEAM_WORDS) expect(document.body.textContent, words).not.toContain(words);
  });

  it("a shared meeting says so with Make private; the question is in plain words, and Cancel changes nothing", async () => {
    line = { line: "shared", action: "makePrivate" };
    await openPage();
    expect(teamLine()?.textContent).toContain("Shared with the team");
    await click(within(teamLine() as HTMLElement).getByRole("button", { name: "Make private" }));
    const dialog = screen.getByRole("dialog", { name: "Make this meeting private?" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(within(dialog).getByText("Your colleagues will no longer see this meeting. What they already read stays with them.")).toBeTruthy();
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["Make private", "Cancel"]);
    await click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asked("team_take_back")).toEqual([]);
    expect(teamLine()?.textContent).toContain("Shared with the team");
  });

  it("Make private takes the meeting back; the page then reads Private with Share with the team", async () => {
    line = { line: "shared", action: "makePrivate" };
    after = { line: "private", action: "share" };
    await openPage();
    await click(within(teamLine() as HTMLElement).getByRole("button", { name: "Make private" }));
    await click(within(screen.getByRole("dialog")).getByRole("button", { name: "Make private" }));
    expect(asked("team_take_back")).toEqual([["team_take_back", { id: FJORDLYS_ID }]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(teamLine()?.textContent).toContain("Private");
    expect(teamLine()?.textContent).not.toContain("Shared with the team");
    expect(within(teamLine() as HTMLElement).getAllByRole("button").map((b) => b.textContent)).toEqual(["Share with the team"]);
    expect(visibilityTo(FJORDLYS_ID)).toBe("private");
  });

  it("when the storage cannot be reached, the page says the colleagues stop seeing it once Arvid reaches it again, with no button", async () => {
    line = { line: "shared", action: "makePrivate" };
    after = { line: "waiting", action: null };
    back = "waiting";
    await openPage();
    await click(within(teamLine() as HTMLElement).getByRole("button", { name: "Make private" }));
    await click(within(screen.getByRole("dialog")).getByRole("button", { name: "Make private" }));
    expect(teamLine()?.textContent).toBe("Private. Your colleagues stop seeing it once Arvid reaches your company's storage again.");
    expect(within(teamLine() as HTMLElement).queryAllByRole("button")).toEqual([]);
  });

  it("a Team meeting not yet in the company's storage says so, with Make private, and one the sweep would not send reads Private with Share with the team", async () => {
    line = { line: "notYet", action: "makePrivate" };
    await openPage();
    expect(teamLine()?.textContent).toContain("Team. Your colleagues can read it once Arvid has copied it to your company's storage.");
    expect(teamLine()?.textContent).not.toContain("Shared with the team");
    expect(within(teamLine() as HTMLElement).getAllByRole("button").map((b) => b.textContent)).toEqual(["Make private"]);
    cleanup();
    line = { line: "private", action: "share" };
    after = { line: "shared", action: "makePrivate" };
    await openPage();
    await click(within(teamLine() as HTMLElement).getByRole("button", { name: "Share with the team" }));
    expect(asked("meeting_visibility_set")).toEqual([["meeting_visibility_set", { id: FJORDLYS_ID, visibility: "team" }]]);
    expect(syncFolder).toHaveBeenCalledWith(FJORDLYS_ID);
    expect(teamLine()?.textContent).toContain("Shared with the team");
  });

  it("a private meeting is shared with one click and its folder is sent; a meeting that cannot be shared, or was shared elsewhere, says so without a button", async () => {
    line = { line: "private", action: "share" };
    after = { line: "shared", action: "makePrivate" };
    await openPage();
    await click(within(teamLine() as HTMLElement).getByRole("button", { name: "Share with the team" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asked("meeting_visibility_set")).toEqual([["meeting_visibility_set", { id: FJORDLYS_ID, visibility: "team" }]]);
    expect(syncFolder).toHaveBeenCalledWith(FJORDLYS_ID);
    expect(teamLine()?.textContent).toContain("Shared with the team");
    for (const [answer, words] of [
      [{ line: "cannotShare", action: null }, "This meeting cannot be shared with the team."],
      [{ line: "elsewhere", action: null }, "This meeting was shared in another company storage. Connect to that one to change who sees it."],
    ] as const) {
      cleanup();
      line = answer;
      await openPage();
      expect(teamLine()?.textContent, answer.line).toBe(words);
      expect(within(teamLine() as HTMLElement).queryAllByRole("button"), answer.line).toEqual([]);
    }
  });

  it("the line that says Shared with the team has the two-person icon in front, hidden from screen readers; no other line has one", async () => {
    const answers: [unknown, string][] = [
      [{ line: "shared", action: "makePrivate" }, "Shared with the team"],
      [{ line: "notYet", action: "makePrivate" }, "Team. Your colleagues can read it once Arvid has copied it to your company's storage."],
      [{ line: "private", action: "share" }, "Private"],
      [{ line: "cannotShare", action: null }, "This meeting cannot be shared with the team."],
      [{ line: "elsewhere", action: null }, "This meeting was shared in another company storage. Connect to that one to change who sees it."],
      [{ line: "waiting", action: null }, "Private. Your colleagues stop seeing it once Arvid reaches your company's storage again."],
    ];
    for (const [answer, words] of answers) {
      cleanup();
      line = answer;
      await openPage();
      const l = teamLine() as HTMLElement;
      expect(l.textContent, words).toContain(words);
      const icons = l.querySelectorAll("svg");
      if (words === "Shared with the team") {
        expect(icons, words).toHaveLength(1);
        expect(l.firstElementChild, "the icon first, before the words").toBe(icons[0]);
        expect(icons[0].classList.contains("lucide-users-round")).toBe(true);
        expect(icons[0].getAttribute("aria-hidden")).toBe("true");
      } else {
        expect(icons, words).toHaveLength(0);
      }
      expect(screen.getByRole("article", { name: "Customer call Fjordlys" }).querySelector('[data-slot="team-mark"]'), "no pill by the date on the person's own page").toBeNull();
    }
  });

  it("an open page asks for its line again when a pass ends, and drops the listener when it is closed", async () => {
    line = { line: "notYet", action: "makePrivate" };
    await openPage();
    expect(teamLine()?.textContent).toContain("Team. Your colleagues can read it once Arvid has copied it to your company's storage.");
    expect(passEnded.length).toBe(1);
    line = { line: "shared", action: "makePrivate" };
    await act(async () => { for (const h of [...passEnded]) h(); });
    await flush();
    expect(asked("team_meeting_get").length).toBe(2);
    expect(teamLine()?.textContent).toContain("Shared with the team");
    cleanup();
    expect(passEnded.length).toBe(0);
  });

  it("reads in Norwegian, and a change Rust refuses says so in one plain line", async () => {
    line = { line: "shared", action: "makePrivate" };
    back = new Error("damaged");
    await openPage({ lang: "nb" });
    expect(teamLine()?.textContent).toContain("Delt med teamet");
    await click(within(teamLine() as HTMLElement).getByRole("button", { name: "Gjør privat" }));
    const dialog = screen.getByRole("dialog", { name: "Vil du gjøre dette møtet privat?" });
    expect(within(dialog).getByText("Kollegene dine ser ikke lenger dette møtet. Det de allerede har lest, beholder de.")).toBeTruthy();
    await click(within(dialog).getByRole("button", { name: "Gjør privat" }));
    expect(screen.getByText("Arvid fikk ikke endret hvem som ser dette møtet. Prøv igjen.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(teamLine()?.textContent).toContain("Delt med teamet");
  });
});
